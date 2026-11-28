# Oxipng binaries

bWeb uses Oxipng 10.2.1. The macOS archives and the statically linked Linux
musl archives come from the [upstream release](https://github.com/oxipng/oxipng/releases/tag/v10.2.1).

The Windows x64 binary in `resources/vendor/oxipng/` was built from the
[Oxipng 10.2.1 crate](https://crates.io/crates/oxipng/10.2.1), without source
changes. This build uses the Windows system Universal C Runtime and does not
require the Visual C++ Redistributable installer. To build an equivalent
binary on macOS with Rust 1.99.0 and
[LLVM-MinGW 20261117 (UCRT)](https://github.com/mstorsjo/llvm-mingw/releases/tag/20261117)
on your PATH, use:

```sh
rustup target add --toolchain 1.99.0 x86_64-pc-windows-gnullvm
export CC_x86_64_pc_windows_gnullvm=x86_64-w64-mingw32-clang
export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER=x86_64-w64-mingw32-clang
export CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_RUSTFLAGS="-C target-feature=+crt-static"
cargo +1.99.0 install oxipng --version 10.2.1 --locked \
  --target x86_64-pc-windows-gnullvm --root ./oxipng-build
llvm-objdump -p ./oxipng-build/bin/oxipng.exe
```

The staged Windows executable has SHA-256
`c3712ddc56fc339c44b51d2285c6bed36c1336f4b9947f7069dc395bb322cbce`.
Verify the executable imports only system DLLs before updating the bundled
artifact and the checksum in `scripts/postinstall.js`.
