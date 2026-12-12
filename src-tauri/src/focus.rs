#[cfg(windows)]
mod platform {
    use std::sync::Mutex;
    use windows::Win32::Media::Audio::{
        eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator,
    };
    use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED,
    };

    static SAVED_VOLUME: Mutex<Option<f32>> = Mutex::new(None);

    /// Lowers the system volume to 20% of its current level, saving the original.
    /// No-op if already ducked.
    pub fn duck_volume() -> Result<(), String> {
        let mut saved = SAVED_VOLUME.lock().map_err(|e| e.to_string())?;
        if saved.is_some() {
            return Ok(());
        }

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("Failed to create device enumerator: {e}"))?;

            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("Failed to get default audio endpoint: {e}"))?;

            let volume: IAudioEndpointVolume = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Failed to activate audio endpoint volume: {e}"))?;

            let current = volume
                .GetMasterVolumeLevelScalar()
                .map_err(|e| format!("Failed to get volume: {e}"))?;

            *saved = Some(current);

            let ducked = current * 0.2;
            volume
                .SetMasterVolumeLevelScalar(ducked, std::ptr::null())
                .map_err(|e| format!("Failed to set volume: {e}"))?;
        }

        Ok(())
    }

    /// Restores the system volume to the level saved by `duck_volume`.
    /// No-op if not currently ducked.
    pub fn restore_volume() -> Result<(), String> {
        let mut saved = SAVED_VOLUME.lock().map_err(|e| e.to_string())?;
        let original = match saved.take() {
            Some(v) => v,
            None => return Ok(()),
        };

        unsafe {
            let _ = CoInitializeEx(None, COINIT_MULTITHREADED);

            let enumerator: IMMDeviceEnumerator =
                CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)
                    .map_err(|e| format!("Failed to create device enumerator: {e}"))?;

            let device = enumerator
                .GetDefaultAudioEndpoint(eRender, eConsole)
                .map_err(|e| format!("Failed to get default audio endpoint: {e}"))?;

            let volume: IAudioEndpointVolume = device
                .Activate(CLSCTX_ALL, None)
                .map_err(|e| format!("Failed to activate audio endpoint volume: {e}"))?;

            volume
                .SetMasterVolumeLevelScalar(original, std::ptr::null())
                .map_err(|e| format!("Failed to set volume: {e}"))?;
        }

        Ok(())
    }
}

#[cfg(not(windows))]
mod platform {
    pub fn duck_volume() -> Result<(), String> {
        Ok(())
    }

    pub fn restore_volume() -> Result<(), String> {
        Ok(())
    }
}

pub use platform::{duck_volume, restore_volume};
