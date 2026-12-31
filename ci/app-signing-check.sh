#!/usr/bin/env bash
# Builds the app's signing-profile reader (AppSigning.swift) with swiftc and runs its checks (tests/swift/app-signing):
# a sample profile plist wrapped in signed bytes gives its expiry and creation dates; no profile gives nil.
# macOS runner only; no simulator.
set -euo pipefail
mkdir -p build
swiftc -O -o build/app-signing-check tests/swift/app-signing/main.swift ios/App/App/Native/Core/AppSigning.swift
build/app-signing-check
