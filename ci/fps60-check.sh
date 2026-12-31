#!/usr/bin/env bash
# Builds the 60 fps converter's timing rules (GalleryFps60Clock.swift: the even 60 fps grid, source pairs and phases,
# reused real frames, the tail, the "already smooth" test, size and bit rate) and its gate and crash guard
# (GalleryFps60Gate.swift) with swiftc and runs their checks
# (tests/swift/fps60). macOS runner only; no simulator.
set -euo pipefail
mkdir -p build
swiftc -O -o build/fps60-check tests/swift/fps60/main.swift ios/App/App/Native/Shell/GalleryFps60Clock.swift \
  ios/App/App/Native/Shell/GalleryFps60Gate.swift
build/fps60-check
