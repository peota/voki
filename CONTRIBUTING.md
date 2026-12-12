# Contributing to Voki

Thanks for helping. Bug reports, ideas and pull requests are all welcome.

## Reporting a problem

Open an [issue](https://github.com/peota/voki/issues). In Voki, **Settings → About → Copy version
info** copies what helps (version, platform, engine and model, no keys and no dictations); paste it
into the issue with the steps that lead to the problem.

## Building

The prerequisites and commands are in the [README](README.md#prerequisites). In short: Rust, Node,
LLVM/clang and CMake for whisper.cpp, and on Windows the Vulkan SDK. Then:

```bash
npm install
npm run tauri dev
```

`http://localhost:1420/preview.html` shows the Settings window in a normal browser with the backend
mocked (query parameters are listed at the top of `src/dev/preview.tsx`), which is the quickest way
to work on the UI.

## Before you open a pull request

```bash
npx tsc --noEmit
npm test                          # Vitest, src/lib
cd src-tauri && cargo test --lib  # Rust unit tests
```

- Keep a change focused on one thing, and describe what it changes for someone using Voki.
- New logic goes in a pure function with a test where it can (`src/lib/*.ts`, the `#[cfg(test)]`
  modules in Rust).
- UI text is plain and specific: say what happens, from the user's side of the screen. Forms go
  label, then what it means, then the control.
- Hebrew and other right-to-left text must pass through unchanged: never insert bidi control
  characters (see "RTL / mixed direction" in `CLAUDE.md`).
- `CLAUDE.md` describes the architecture in detail. Update it when you change how something works.

## License

By contributing, you agree that your contribution is licensed under the
[GNU General Public License v3 or later](LICENSE), like the rest of Voki.
