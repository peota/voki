# Building Voki

Voki is a [Tauri 2](https://tauri.app) app: Rust, with whisper.cpp through whisper-rs, and a React and TypeScript interface.

## What you need

- [Node.js](https://nodejs.org/) 18 or later and the [Rust](https://rustup.rs/) toolchain
- [LLVM/Clang](https://releases.llvm.org/) and [CMake](https://cmake.org/), to build whisper.cpp
- On Windows, the [Vulkan SDK](https://vulkan.lunarg.com/), for the GPU build

On Windows:

```bash
winget install Rustlang.Rustup LLVM.LLVM Kitware.CMake KhronosGroup.VulkanSDK
export LIBCLANG_PATH="C:/Program Files/LLVM/bin"   # add to your shell profile
```

## Run and build

```bash
npm install
npm run tauri dev      # run it
npm run tauri build    # build an installer; it lands in .t/release/bundle/
```

The Cargo target directory is `.t/` at the repo root rather than `src-tauri/target/`: on Windows the Vulkan shader build otherwise runs past the path length limit.

## Work on the interface

While `npm run tauri dev` runs, `http://localhost:1420/preview.html` shows the Settings window in a normal browser with the backend mocked. The query parameters it understands are listed at the top of `src/dev/preview.tsx`.

## Test

```bash
npx tsc --noEmit
npm test                          # Vitest
cd src-tauri && cargo test --lib  # Rust unit tests
```

## Updates

Official releases are signed with Voki's update key, which isn't in this repository. Builds you make yourself run normally but can't be updated through Voki's updater.

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to send a change, and [CLAUDE.md](CLAUDE.md) describes the architecture in detail.
