//
//  GalleryPower.swift — the phone's charging, heat and Low Power Mode for ERO › Downloads › Enhance: the page's
//  enhance queue runs by default only while the phone charges and stays cool (src/ui/media/enhance-queue.ts). Read
//  once with powerState, then pushed as "galleryPowerState" { charging, thermal, lowPower, cellular } whenever one
//  changes (battery state, ProcessInfo thermal state and power state notifications, NWPathMonitor), so the page never
//  polls. `cellular` (online through cellular only, no Wi-Fi or wire) lets the download queue hold new downloads
//  ("Wi-Fi only") and run fewer at once; `thermal` serious drops it to 2 at once (src/ui/media/download-queue.ts).
//

import Foundation
import Network
import UIKit

@MainActor
final class GalleryPower {
    static let shared = GalleryPower()

    private var events: PluginEvents?
    private var watching = false
    private var monitor: NWPathMonitor?
    private var cellular = false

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
            "cellular": cellular,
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
        let monitor = NWPathMonitor()
        // @Sendable: runs on the monitor's own queue, never the main actor (so it isn't main-actor isolated).
        monitor.pathUpdateHandler = { @Sendable path in
            let onCellular = path.status == .satisfied && path.usesInterfaceType(.cellular)
                && !path.usesInterfaceType(.wifi) && !path.usesInterfaceType(.wiredEthernet)
            Task { @MainActor in GalleryPower.shared.setCellular(onCellular) }
        }
        monitor.start(queue: DispatchQueue(label: "app.tachinovel.gallery-network", qos: .utility))
        self.monitor = monitor
    }

    private func setCellular(_ on: Bool) {
        guard cellular != on else { return }
        cellular = on
        send()
    }

    private func send() {
        events?.send("galleryPowerState", snapshot())
    }
}
