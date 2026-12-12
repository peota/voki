import { useState, useEffect, useRef, useCallback } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { load } from "@tauri-apps/plugin-store";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { listen } from "@tauri-apps/api/event";
import { log } from "../lib/logger";
import { UPDATE_CHECK_EVERY_MS, updateErrorMessage, type JustUpdated, type LastCheck } from "../lib/updates";

export type UpdateStatus =
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  /** Downloaded; installs once the dictation in progress ends. */
  | "waiting"
  | "installing"
  | "error";

interface GateResult {
  blocked: boolean;
  min_version: string;
  current_version: string;
}

interface LastGateCheck {
  timestamp: number;
  blocked: boolean;
  minVersion?: string;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

interface UpdaterState {
  status: UpdateStatus;
  currentVersion: string;
  newVersion: string | null;
  releaseNotes: string | null;
  /** 0–100, or null when the size isn't known (the bar is then indeterminate). */
  downloadProgress: number | null;
  downloadedBytes: number;
  error: string | null;
  blocked: boolean;
  /** The oldest supported version, when blocked. */
  minVersion: string | null;
  /** The last finished check, manual or background. */
  lastCheck: LastCheck | null;
  /** The update is set to install the next time Voki starts. */
  installAtStart: boolean;
  /** Voki restarted into this version after an update: shown once in Settings. */
  justUpdated: JustUpdated | null;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const storeP = () => load("settings.json", { defaults: {} });

/**
 * Update state for the About page and the tray. Finding, downloading and
 * installing go through Tauri's updater plugin, which checks each download's
 * signature and, on Windows, runs the installer in passive mode (Voki reopens
 * on the new version). `autoCheck` (the `autoCheckUpdates` setting; undefined
 * while settings load): look at launch and every few hours, quietly. The
 * version gate (minVersion in the release manifest) is checked with them.
 */
export function useUpdater(autoCheck: boolean | undefined) {
  const [state, setState] = useState<UpdaterState>({
    status: "idle",
    currentVersion: "",
    newVersion: null,
    releaseNotes: null,
    downloadProgress: 0,
    downloadedBytes: 0,
    error: null,
    blocked: false,
    minVersion: null,
    lastCheck: null,
    installAtStart: false,
    justUpdated: null,
  });
  const updateRef = useRef<Update | null>(null);
  const statusRef = useRef<UpdateStatus>("idle");
  statusRef.current = state.status;
  // Bumped by Cancel: a download that finishes after it is not installed
  const downloadRun = useRef(0);

  // Version, the last check, a pending install-at-start, and the notes of an update that just installed
  useEffect(() => {
    (async () => {
      const v = await getVersion();
      setState((s) => ({ ...s, currentVersion: v }));
      try {
        const store = await storeP();
        const lastCheck = (await store.get<LastCheck>("lastUpdateCheck")) ?? null;
        const installAtStart = !!(await store.get<string>("installAtStart"));
        setState((s) => ({ ...s, lastCheck, installAtStart }));
        const pending = await store.get<JustUpdated>("justUpdated");
        if (pending?.version === v) {
          setState((s) => ({ ...s, justUpdated: pending }));
          await store.delete("installAtStart");
          setState((s) => ({ ...s, installAtStart: false }));
        }
        // Another version means the install didn't happen: forget it
        else if (pending) await store.delete("justUpdated");
        // A block found by an earlier check still applies offline for 7 days
        const gate = await store.get<LastGateCheck>("lastGateCheck");
        if (gate?.blocked && Date.now() - gate.timestamp < SEVEN_DAYS_MS) {
          setState((s) => ({ ...s, blocked: true, minVersion: gate.minVersion ?? null }));
        }
      } catch {
        // Nothing remembered, then
      }
    })();
  }, []);

  const checkGate = useCallback(async () => {
    try {
      const result = await invoke<GateResult>("check_version_gate");
      const store = await storeP();
      await store.set("lastGateCheck", { timestamp: Date.now(), blocked: result.blocked, minVersion: result.min_version } satisfies LastGateCheck);
      setState((s) => ({ ...s, blocked: result.blocked, minVersion: result.blocked ? result.min_version : null }));
    } catch (e) {
      // Offline: the remembered result (applied at launch) stands
      log.warn("gate", `Gate check failed: ${e}`);
    }
  }, []);

  const remember = useCallback(async (ok: boolean) => {
    const lastCheck: LastCheck = { at: Date.now(), ok };
    setState((s) => ({ ...s, lastCheck }));
    try {
      await (await storeP()).set("lastUpdateCheck", lastCheck);
    } catch {
      // Shown for this session only
    }
  }, []);

  /** `quiet`: a background check that changes the screen only if an update turns up. */
  const checkForUpdate = useCallback(
    async (quiet = false) => {
      if (!quiet) setState((s) => ({ ...s, status: "checking", error: null }));
      void checkGate();
      try {
        const found = await check();
        await remember(true);
        if (found) {
          log.info("updater", `Update available: ${found.version}`);
          const old = updateRef.current;
          updateRef.current = found;
          void old?.close().catch(() => {});
          setState((s) => ({ ...s, status: "available", error: null, newVersion: found.version, releaseNotes: found.body?.trim() || null }));
          invoke("tray_set_update", { version: found.version }).catch(() => {});
          return found;
        }
        log.info("updater", "No update available");
        setState((s) => (s.status === "checking" || s.status === "error" ? { ...s, status: "idle", error: null } : s));
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        log.warn("updater", `Check failed: ${msg}`);
        await remember(false);
        // A background check that fails says so only in the "last checked" line
        if (!quiet) setState((s) => ({ ...s, status: "error", error: updateErrorMessage(msg, "check") }));
      }
      return null;
    },
    [checkGate, remember],
  );

  const downloadAndInstall = useCallback(async () => {
    const update = updateRef.current;
    if (!update) return;
    const run = ++downloadRun.current;
    setState((s) => ({ ...s, status: "downloading", downloadProgress: 0, downloadedBytes: 0, error: null }));
    try {
      let total = 0;
      let got = 0;
      await update.download((e) => {
        if (run !== downloadRun.current) return;
        if (e.event === "Started") {
          total = e.data.contentLength ?? 0;
          if (!total) setState((s) => ({ ...s, downloadProgress: null }));
        } else if (e.event === "Progress") {
          got += e.data.chunkLength;
          const pct = total > 0 ? Math.min(100, Math.round((got / total) * 100)) : null;
          setState((s) => (s.downloadProgress === pct && Math.abs(s.downloadedBytes - got) < 256 * 1024 ? s : { ...s, downloadProgress: pct, downloadedBytes: got }));
        }
      });
    } catch (e) {
      if (run !== downloadRun.current) return;
      const msg = e instanceof Error ? e.message : String(e);
      log.error("updater", `Download failed: ${msg}`);
      setState((s) => ({ ...s, status: "error", error: updateErrorMessage(msg, "download") }));
      return;
    }
    if (run !== downloadRun.current) return; // cancelled
    try {
      // Never restart in the middle of a dictation
      if (await invoke<boolean>("dictation_is_active").catch(() => false)) {
        setState((s) => ({ ...s, status: "waiting", downloadProgress: 100 }));
        while (await invoke<boolean>("dictation_is_active").catch(() => false)) await sleep(500);
        if (run !== downloadRun.current) return;
      }
      setState((s) => ({ ...s, status: "installing", downloadProgress: 100 }));
      const store = await storeP();
      const from = await getVersion();
      await store.set("justUpdated", { version: update.version, from, notes: update.body?.trim() || null } satisfies JustUpdated);
      // Windows: the installer takes over and quits Voki, then reopens it.
      // macOS: the app bundle is replaced in place, so restart into it.
      await update.install();
      await relaunch();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      log.error("updater", `Install failed: ${msg}`);
      setState((s) => ({ ...s, status: "error", error: updateErrorMessage(msg, "install") }));
    }
  }, []);

  /** Stop a download (it isn't installed); the update stays available. */
  const cancelDownload = useCallback(() => {
    downloadRun.current++;
    setState((s) => (s.status === "downloading" || s.status === "waiting" ? { ...s, status: "available", downloadProgress: 0, downloadedBytes: 0 } : s));
  }, []);

  /** Install the next time Voki starts (at login, usually), instead of now. */
  const setInstallAtStart = useCallback(async (on: boolean) => {
    setState((s) => ({ ...s, installAtStart: on }));
    try {
      const store = await storeP();
      if (on && updateRef.current) await store.set("installAtStart", updateRef.current.version);
      else await store.delete("installAtStart");
    } catch {
      // Not remembered; the update stays available
    }
  }, []);

  // Launch and every few hours, while automatic checks are on. A pending
  // install-at-start checks at launch even with automatic checks off.
  const installRef = useRef(downloadAndInstall);
  installRef.current = downloadAndInstall;
  const launched = useRef(false);
  useEffect(() => {
    if (autoCheck === undefined) return;
    let first: ReturnType<typeof setTimeout> | undefined;
    if (!launched.current) {
      // The version gate right away, so a blocked version doesn't open Settings first
      if (autoCheck) void checkGate();
      first = setTimeout(async () => {
        launched.current = true;
        const wantsInstall = !!(await storeP().then((st) => st.get<string>("installAtStart")).catch(() => null));
        if (!autoCheck && !wantsInstall) return;
        const found = await checkForUpdate(true);
        if (found && wantsInstall) void installRef.current();
      }, 3000);
    }
    const every = autoCheck
      ? setInterval(() => {
          if (statusRef.current === "idle" || statusRef.current === "error") void checkForUpdate(true);
        }, UPDATE_CHECK_EVERY_MS)
      : undefined;
    return () => {
      if (first) clearTimeout(first);
      if (every) clearInterval(every);
    };
  }, [autoCheck, checkForUpdate, checkGate]);

  // The tray's "Update to vX" item
  useEffect(() => {
    const unlisten = listen("tray-install-update", () => {
      if (statusRef.current === "available" || statusRef.current === "error") void installRef.current();
    });
    return () => {
      unlisten.then((fn) => fn());
    };
  }, []);

  const dismissJustUpdated = useCallback(async () => {
    setState((s) => ({ ...s, justUpdated: null }));
    try {
      await (await storeP()).delete("justUpdated");
    } catch {
      // Shown again next launch at worst
    }
  }, []);

  return {
    ...state,
    checkForUpdate,
    downloadAndInstall,
    cancelDownload,
    setInstallAtStart,
    dismissJustUpdated,
  };
}
