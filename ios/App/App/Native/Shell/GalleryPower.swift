//
//  GalleryPower.swift — the phone's charging, heat and Low Power Mode for ERO › Downloads › Enhance: the page's
//  enhance queue runs by default only while the phone charges and stays cool (src/ui/media/enhance-queue.ts). Read
//  once with powerState, then pushed as "galleryPowerState" { charging, thermal, lowPower } whenever one changes
//  (battery state, ProcessInfo thermal state and power state notifications), so the page never polls.
//

import Foundation
import UIKit

@MainActor
final class GalleryPower {
    static let shared = GalleryPower()

    private var events: PluginEvents?
    private var watching = false

    private init() {}

    static func thermalName(_ state: ProcessInfo.ThermalState) -> String {
        switch state {
        case .nominal: return "nominal"
        case .fair: return "fair"
        case .serious: return "serious"
        case .critical: return "critical"
        @unknown default: return "serious"
        }
    }

    /// { charging, thermal, lowPower } now.
    func snapshot() -> [String: Any] {
        let battery = UIDevice.current.batteryState
        let info = ProcessInfo.processInfo
        return [
            "charging": battery == .charging || battery == .full,
            "thermal": Self.thermalName(info.thermalState),
            "lowPower": info.isLowPowerModeEnabled,
        ]
    }

    /// Starts the change events (once; later calls only swap the plugin that sends them).
    func start(_ events: PluginEvents) {
        self.events = events
        guard !watching else { return }
        watching = true
        UIDevice.current.isBatteryMonitoringEnabled = true
        let nc = NotificationCenter.default
        let names: [Notification.Name] = [
            UIDevice.batteryStateDidChangeNotification,
            ProcessInfo.thermalStateDidChangeNotification,
            .NSProcessInfoPowerStateDidChange,
        ]
        for name in names {
            _ = nc.addObserver(forName: name, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { GalleryPower.shared.send() }
            }
        }
    }

    private func send() {
        events?.send("galleryPowerState", snapshot())
    }
}
