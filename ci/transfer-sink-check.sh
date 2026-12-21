#!/usr/bin/env bash
# Builds the core's download-event listener (CoreTransferSink.swift) with swiftc and runs its checks
# (tests/swift/transfer-sink): 300,000 events, and the listener still runs (and is replaced) on a 64 KB stack.
# Builds 441-445 overflowed the stack mid-download when the listener sat straight in a generic lock.
# macOS runner only; no simulator.
set -euo pipefail
mkdir -p build
swiftc -O -o build/transfer-sink-check tests/swift/transfer-sink/main.swift ios/App/App/Native/Core/CoreTransferSink.swift
build/transfer-sink-check
