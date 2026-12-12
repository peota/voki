import { useEffect, useState } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { Overlay } from "./components/overlay/Overlay";
import { OverlayDevHarness } from "./components/overlay/OverlayDevHarness";
import { Settings } from "./components/settings/Settings";

const DEV_OVERLAY = import.meta.env.VITE_DEV_OVERLAY === "true";

function App() {
  const [windowLabel, setWindowLabel] = useState<string | null>(null);

  useEffect(() => {
    const win = getCurrentWebviewWindow();
    setWindowLabel(win.label);
  }, []);

  useEffect(() => {
    if (windowLabel === "overlay") {
      document.body.className = "overlay-window";
    } else if (windowLabel === "main") {
      document.body.className = DEV_OVERLAY ? "overlay-window" : "settings-window";
    }
  }, [windowLabel]);

  useEffect(() => {
    const handler = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", handler);
    return () => document.removeEventListener("contextmenu", handler);
  }, []);

  if (!windowLabel) {
    return null;
  }

  if (windowLabel === "overlay") {
    return <Overlay />;
  }

  // Dev mode: show overlay harness in the main window
  if (DEV_OVERLAY) {
    return <OverlayDevHarness />;
  }

  return <Settings />;
}

export default App;
