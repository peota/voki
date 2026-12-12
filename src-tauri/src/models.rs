//! The Whisper models held in memory.
//!
//! Loaded on demand, reused while loaded, and bounded: at most `MAX_MODELS`,
//! and at most `BUDGET_PERCENT` of physical RAM in total (by file size, which
//! is close to what a model takes in RAM or VRAM). The least recently used
//! model makes room. VRAM isn't visible from here, so a failed load is the
//! signal of memory pressure: every idle model is dropped and the load is tried
//! once more. Callers fall back to the main model if it still fails.
//!
//! Loading happens outside the lock and only once per model: a second caller
//! waits for the load already in progress. Evicting a model that is being used
//! is safe: its `Arc` lives until that inference ends.

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

pub(crate) const MAX_MODELS: usize = 2;
const BUDGET_PERCENT: u64 = 40;
/// Used when physical memory can't be read.
const FALLBACK_RAM: u64 = 8 * 1024 * 1024 * 1024;

/// How long a failed load is remembered: the same model isn't tried again on
/// every dictation (each try costs seconds, and may unload others).
const FAILED_LOAD_MEMORY: Duration = Duration::from_secs(10 * 60);

/// A loaded model, as `plan_evictions` sees it.
#[derive(Clone, Debug)]
pub(crate) struct LoadedInfo {
    pub id: String,
    pub bytes: u64,
    pub last_used: Instant,
}

/// Which loaded models to drop (least recently used first) so that one more of
/// `incoming` bytes fits within `budget` and `max` models. `reserved` is what
/// loads already in progress will take (count, bytes): it counts, but can't be
/// evicted. A model larger than the whole budget gets the memory to itself.
pub(crate) fn plan_evictions(loaded: &[LoadedInfo], reserved: (usize, u64), incoming: u64, budget: u64, max: usize) -> Vec<String> {
    let mut order: Vec<&LoadedInfo> = loaded.iter().collect();
    order.sort_by_key(|m| m.last_used);
    let mut count = loaded.len() + reserved.0;
    let mut total: u64 = loaded.iter().map(|m| m.bytes).sum::<u64>() + reserved.1;
    let mut evict = Vec::new();
    for m in order {
        if count < max && total + incoming <= budget {
            break;
        }
        evict.push(m.id.clone());
        count -= 1;
        total -= m.bytes;
    }
    evict
}

struct Slot<M> {
    id: String,
    model: Arc<M>,
    bytes: u64,
    last_used: Instant,
}

struct State<M> {
    slots: Vec<Slot<M>>,
    /// Models being loaded right now, and their size.
    loading: Vec<(String, u64)>,
    /// Loads that failed (id, size, when): not retried for a while.
    failed: Vec<(String, u64, Instant)>,
    /// Bumped by `clear()`: a load that started before it isn't kept.
    generation: u64,
}

pub(crate) struct Pool<M> {
    state: Mutex<State<M>>,
    loaded: Condvar,
}

/// Takes the model off the loading list when the load ends, however it ends
/// (a panicking load must not leave its waiters waiting forever).
struct Loading<'a, M> {
    pool: &'a Pool<M>,
    id: String,
}

impl<M> Drop for Loading<'_, M> {
    fn drop(&mut self) {
        self.pool.lock().loading.retain(|(l, _)| *l != self.id);
        self.pool.loaded.notify_all();
    }
}

impl<M> Pool<M> {
    pub const fn new() -> Self {
        Pool {
            state: Mutex::new(State { slots: Vec::new(), loading: Vec::new(), failed: Vec::new(), generation: 0 }),
            loaded: Condvar::new(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, State<M>> {
        self.state.lock().unwrap_or_else(|p| p.into_inner())
    }

    pub fn is_loaded(&self, id: &str) -> bool {
        self.lock().slots.iter().any(|s| s.id == id)
    }

    /// The model `id`, loading it with `load` if it isn't in memory yet.
    /// `protect` (the main model) is never unloaded to retry a failed load of
    /// another model: it is what the caller falls back to.
    pub fn acquire(
        &self,
        id: &str,
        bytes: u64,
        budget: u64,
        max: usize,
        protect: Option<&str>,
        load: impl Fn() -> Result<M, String>,
    ) -> Result<Arc<M>, String> {
        let mut st = self.lock();
        loop {
            if let Some(slot) = st.slots.iter_mut().find(|s| s.id == id) {
                slot.last_used = Instant::now();
                return Ok(slot.model.clone());
            }
            if !st.loading.iter().any(|(l, _)| l == id) {
                break;
            }
            // Someone is loading it: wait for that instead of loading it twice
            st = self.loaded.wait(st).unwrap_or_else(|p| p.into_inner());
        }
        st.failed.retain(|(_, _, at)| at.elapsed() < FAILED_LOAD_MEMORY);
        if st.failed.iter().any(|(f, b, _)| f == id && *b == bytes) {
            return Err(format!("Model '{}' failed to load recently", id));
        }
        // Make room first (counting loads in progress), so memory never holds
        // more than the budget allows, even while loading
        let infos: Vec<LoadedInfo> =
            st.slots.iter().map(|s| LoadedInfo { id: s.id.clone(), bytes: s.bytes, last_used: s.last_used }).collect();
        let reserved = (st.loading.len(), st.loading.iter().map(|(_, b)| b).sum());
        let evict = plan_evictions(&infos, reserved, bytes, budget, max);
        let dropped: Vec<Slot<M>> = drain_where(&mut st.slots, |s| evict.contains(&s.id));
        st.loading.push((id.to_string(), bytes));
        let generation = st.generation;
        drop(st);
        drop(dropped);
        let _loading = Loading { pool: self, id: id.to_string() };

        let mut result = load();
        if let Err(e) = &result {
            // Maybe out of (V)RAM: free the idle models (not the protected one) and try once more
            eprintln!("[models] Loading '{}' failed ({}); retrying with idle models unloaded", id, e);
            let idle: Vec<Slot<M>> = drain_where(&mut self.lock().slots, |s| {
                Arc::strong_count(&s.model) == 1 && (Some(s.id.as_str()) != protect || protect == Some(id))
            });
            if !idle.is_empty() {
                drop(idle);
                result = load();
            }
        }

        let mut st = self.lock();
        match result {
            Ok(m) => {
                let model = Arc::new(m);
                // Unloaded meanwhile (switched to the cloud engine): the caller
                // gets it for this once, but it isn't kept
                if st.generation == generation {
                    st.slots.push(Slot { id: id.to_string(), model: model.clone(), bytes, last_used: Instant::now() });
                }
                Ok(model)
            }
            Err(e) => {
                st.failed.push((id.to_string(), bytes, Instant::now()));
                Err(e)
            }
        }
        // `_loading` drops here: off the loading list, waiters notified
    }

    /// Drop models unused for `idle`; returns how many.
    pub fn evict_idle(&self, idle: Duration) -> usize {
        let now = Instant::now();
        let dropped = drain_where(&mut self.lock().slots, |s| now.duration_since(s.last_used) >= idle);
        dropped.len()
    }

    /// Drop every model, including any still loading, and forget failures.
    pub fn clear(&self) {
        let dropped = {
            let mut st = self.lock();
            st.generation += 1;
            st.failed.clear();
            std::mem::take(&mut st.slots)
        };
        drop(dropped);
    }
}

fn drain_where<T>(v: &mut Vec<T>, pred: impl Fn(&T) -> bool) -> Vec<T> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < v.len() {
        if pred(&v[i]) {
            out.push(v.remove(i));
        } else {
            i += 1;
        }
    }
    out
}

/// The memory models may use in total.
pub(crate) fn memory_budget() -> u64 {
    physical_memory_bytes().unwrap_or(FALLBACK_RAM) / 100 * BUDGET_PERCENT
}

#[cfg(windows)]
fn physical_memory_bytes() -> Option<u64> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
    status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
    (unsafe { GlobalMemoryStatusEx(&mut status) } != 0).then_some(status.ullTotalPhys)
}

#[cfg(target_os = "macos")]
fn physical_memory_bytes() -> Option<u64> {
    use std::ffi::{c_char, c_int, c_void};
    extern "C" {
        fn sysctlbyname(name: *const c_char, oldp: *mut c_void, oldlenp: *mut usize, newp: *mut c_void, newlen: usize) -> c_int;
    }
    let mut value: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    let ok = unsafe {
        sysctlbyname(c"hw.memsize".as_ptr(), &mut value as *mut u64 as *mut c_void, &mut len, std::ptr::null_mut(), 0)
    } == 0;
    ok.then_some(value)
}

#[cfg(not(any(windows, target_os = "macos")))]
fn physical_memory_bytes() -> Option<u64> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const GB: u64 = 1024 * 1024 * 1024;

    fn info(id: &str, gb: u64, age_s: u64) -> LoadedInfo {
        LoadedInfo { id: id.into(), bytes: gb * GB, last_used: Instant::now() - Duration::from_secs(age_s) }
    }

    #[test]
    fn evicts_least_recently_used() {
        let loaded = [info("small", 1, 10), info("medium", 1, 100)];
        assert_eq!(plan_evictions(&loaded, (0, 0), GB, 10 * GB, 2), vec!["medium"]);
    }

    #[test]
    fn respects_budget_and_count() {
        // Fits: nothing to drop
        assert!(plan_evictions(&[info("a", 1, 5)], (0, 0), GB, 4 * GB, 2).is_empty());
        // Over the byte budget: the oldest goes
        let loaded = [info("a", 2, 5), info("b", 1, 50)];
        assert_eq!(plan_evictions(&loaded, (0, 0), 2 * GB, 4 * GB, 3), vec!["b"]);
    }

    #[test]
    fn evicts_everything_for_an_oversized_model() {
        let loaded = [info("a", 1, 5), info("b", 1, 50)];
        let mut evicted = plan_evictions(&loaded, (0, 0), 9 * GB, 4 * GB, 2);
        evicted.sort();
        assert_eq!(evicted, vec!["a", "b"]);
    }

    #[test]
    fn pool_reuses_loaded_models() {
        let pool: Pool<String> = Pool::new();
        let loads = AtomicUsize::new(0);
        let load = || {
            loads.fetch_add(1, Ordering::SeqCst);
            Ok("ctx".to_string())
        };
        pool.acquire("small", GB, 4 * GB, 2, None, load).unwrap();
        pool.acquire("small", GB, 4 * GB, 2, None, load).unwrap();
        assert_eq!(loads.load(Ordering::SeqCst), 1);
        assert!(pool.is_loaded("small"));
    }

    #[test]
    fn pool_keeps_within_count() {
        let pool: Pool<String> = Pool::new();
        for id in ["a", "b", "c"] {
            pool.acquire(id, GB, 10 * GB, 2, None, || Ok(id.to_string())).unwrap();
        }
        assert!(!pool.is_loaded("a"));
        assert!(pool.is_loaded("b") && pool.is_loaded("c"));
    }

    #[test]
    fn pool_retries_after_evicting_idle() {
        let pool: Pool<String> = Pool::new();
        pool.acquire("idle", GB, 10 * GB, 2, None, || Ok("idle".into())).unwrap();
        // The first load fails (out of memory), the retry works once "idle" is gone
        let attempts = AtomicUsize::new(0);
        let got = pool.acquire("big", GB, 10 * GB, 2, None, || {
            if attempts.fetch_add(1, Ordering::SeqCst) == 0 { Err("out of memory".into()) } else { Ok("big".into()) }
        });
        assert_eq!(got.unwrap().as_str(), "big");
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert!(!pool.is_loaded("idle"));
    }

    #[test]
    fn models_in_use_are_not_dropped_for_a_retry_and_failure_is_reported() {
        let pool: Pool<String> = Pool::new();
        let in_use = pool.acquire("main", GB, 10 * GB, 2, None, || Ok("main".into())).unwrap();
        let got = pool.acquire("big", GB, 10 * GB, 2, None, || Err("no".into()));
        assert!(got.is_err());
        assert!(pool.is_loaded("main"), "a model being used stays");
        drop(in_use);
        // A failed load leaves nothing half-registered (a new file is tried again)
        assert!(pool.acquire("big", 2 * GB, 10 * GB, 2, None, || Ok("big".into())).is_ok());
    }

    #[test]
    fn concurrent_acquires_load_once() {
        let pool: Arc<Pool<String>> = Arc::new(Pool::new());
        let loads = Arc::new(AtomicUsize::new(0));
        let threads: Vec<_> = (0..4)
            .map(|_| {
                let (pool, loads) = (pool.clone(), loads.clone());
                std::thread::spawn(move || {
                    pool.acquire("m", GB, 10 * GB, 2, None, || {
                        loads.fetch_add(1, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(50));
                        Ok("m".into())
                    })
                    .unwrap();
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        assert_eq!(loads.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn loads_in_progress_count_toward_the_limits() {
        let loaded = [info("medium", 1, 100)];
        // One model loading (1 GB) + medium + the new one = 3 > 2: medium goes
        assert_eq!(plan_evictions(&loaded, (1, GB), GB, 10 * GB, 2), vec!["medium"]);
    }

    #[test]
    fn a_load_finishing_after_clear_is_not_kept() {
        let pool: Arc<Pool<String>> = Arc::new(Pool::new());
        let p = pool.clone();
        let t = std::thread::spawn(move || {
            p.acquire("m", GB, 10 * GB, 2, None, || {
                std::thread::sleep(Duration::from_millis(100));
                Ok("m".into())
            })
            .unwrap()
        });
        std::thread::sleep(Duration::from_millis(30));
        pool.clear();
        assert_eq!(t.join().unwrap().as_str(), "m", "the caller still gets its model");
        assert!(!pool.is_loaded("m"), "but it isn't kept");
    }

    #[test]
    fn failed_loads_are_remembered_and_spare_the_main_model() {
        let pool: Pool<String> = Pool::new();
        pool.acquire("main", GB, 10 * GB, 2, Some("main"), || Ok("main".into())).unwrap();
        let tries = AtomicUsize::new(0);
        let fail = || {
            tries.fetch_add(1, Ordering::SeqCst);
            Err::<String, String>("corrupt".into())
        };
        assert!(pool.acquire("he", GB, 10 * GB, 2, Some("main"), fail).is_err());
        assert!(pool.is_loaded("main"), "the fallback stays loaded");
        let after_first = tries.load(Ordering::SeqCst);
        assert!(pool.acquire("he", GB, 10 * GB, 2, Some("main"), fail).is_err());
        assert_eq!(tries.load(Ordering::SeqCst), after_first, "not tried again right away");
        // A different file (re-downloaded) is tried again
        assert!(pool.acquire("he", 2 * GB, 10 * GB, 2, Some("main"), || Ok("he".into())).is_ok());
    }

    #[test]
    fn a_panicking_load_does_not_block_the_model() {
        let pool: Arc<Pool<String>> = Arc::new(Pool::new());
        let p = pool.clone();
        let _ = std::thread::spawn(move || p.acquire("m", GB, 10 * GB, 2, None, || -> Result<String, String> { panic!("boom") })).join();
        // Not left "loading": the next acquire loads it instead of waiting forever
        assert!(pool.acquire("m", GB, 10 * GB, 2, None, || Ok("m".into())).is_ok());
    }

    #[test]
    fn idle_models_are_evicted() {
        let pool: Pool<String> = Pool::new();
        pool.acquire("a", GB, 10 * GB, 2, None, || Ok("a".into())).unwrap();
        assert_eq!(pool.evict_idle(Duration::from_secs(3600)), 0);
        assert_eq!(pool.evict_idle(Duration::ZERO), 1);
        assert!(!pool.is_loaded("a"));
    }
}
