#!/usr/bin/env bash
# Builds the downloader's speed rules (GalleryDownloadPlan.swift: chunks, resume, Content-Range, HLS window, gap) with
# swiftc and runs their checks (tests/swift/download-plan). macOS runner only; no simulator.
set -euo pipefail
mkdir -p build
swiftc -O -o build/download-plan-check tests/swift/download-plan/main.swift ios/App/App/Native/Shell/GalleryDownloadPlan.swift
build/download-plan-check
