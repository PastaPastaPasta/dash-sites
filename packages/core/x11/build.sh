#!/usr/bin/env bash
# Builds x11.wasm: X11 as Dash Core hashes block headers, from sphlib as Dash Core v20.0.0 ships it
# (commit df79078a2e069faf8e99d3a837fb6115f95fb9f1, src/crypto/*.c and sph_*.h, here in crypto/;
# MIT, Projet RNRT SAPHIR), with no libc. Needs clang with the wasm32 target and wasm-ld.
# Built with Ubuntu clang 21.1.8: sha256 1c72b108f34bb8bbeaeba009cef4a21269930eb155d8972dfc24ec6b30b95727.
# The result is committed, so `npm run build` does not need clang; a test checks it against
# @dashevo/x11-hash-js and the chain fixtures.
#   packages/core/x11/build.sh
set -euo pipefail
cd "$(dirname "$0")"
clang --target=wasm32 -mcpu=mvp -Os -nostdlib -ffreestanding -I. -Ishim \
  -Wl,--no-entry -Wl,--export=x11 -Wl,--export=x11_input -Wl,--export=x11_output -Wl,--strip-all \
  -o x11.wasm x11.c crypto/{blake,bmw,groestl,skein,jh,keccak,luffa,cubehash,shavite,simd,echo}.c
sha256sum x11.wasm
