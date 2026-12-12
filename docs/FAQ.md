# Voki FAQ

### Is it really free?

Yes: no account, no subscription, no limits. Optional cloud services (Deepgram, OpenAI) use your own keys and bill you directly.

### Why does Windows or macOS warn me when I install it?

The installers aren't code-signed yet, so the system doesn't know the publisher. Updates are verified with Voki's own signature before they install.

- **Windows:** SmartScreen may warn about an unknown publisher. Click **More info → Run anyway**.
- **macOS:** right-click Voki and choose **Open**. On macOS 15 and later, open it once, then go to **System Settings → Privacy & Security** and click **Open Anyway**. Or run:

  ```sh
  xattr -dr com.apple.quarantine /Applications/Voki.app
  ```

### Does it need a graphics card?

No. A GPU makes it much faster (Vulkan on Windows, Metal on a Mac); without one Voki uses the CPU. On CPU, pick the Base or Small model in **Settings → Speech**.

### Which apps does it work in?

Any app with a text field. Apps running as administrator only accept the paste if Voki runs as administrator too; otherwise the text stays on your clipboard and you paste it with <kbd>Ctrl</kbd>+<kbd>V</kbd>.

### Something doesn't work. Where do I start?

Open **Settings → About → Test dictation**. It checks your hotkey, microphone, speech engine and pasting one by one, and shows a fix for the part that fails.

### Where are my files, and how do I remove Voki?

Settings, history and models are in `%LOCALAPPDATA%\com.sahar.voki` and `%APPDATA%\com.sahar.voki` on Windows, and `~/Library/Application Support/com.sahar.voki` on a Mac. Uninstall from **Windows Settings → Apps**, and delete those folders to remove everything.

### Can I install it with winget?

Not yet. Once it's listed: `winget install Peota.Voki`.

---

Not answered here? [Open an issue](https://github.com/peota/voki/issues/new).
