#!/usr/bin/env bash
# Builds the HLS key code (GalleryHLSPlaylist.swift + GalleryHLSKey.swift) with swiftc and runs its checks
# (tests/swift/hls-crypto). macOS runner only; no simulator.
set -euo pipefail
mkdir -p build
swiftc -O -o build/hls-crypto-check \
  tests/swift/hls-crypto/Stubs.swift tests/swift/hls-crypto/main.swift \
  ios/App/App/Native/Shell/GalleryHLSPlaylist.swift ios/App/App/Native/Shell/GalleryHLSKey.swift
build/hls-crypto-check
