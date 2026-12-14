//
//  GalleryPower.swift — the phone's heat, Low Power Mode and network for the ERO download queue and the anime player.
//  Read once with powerState, then pushed as "galleryPowerState" { thermal, lowPower, cellular, networkKnown } whenever
//  one changes (ProcessInfo thermal state and power state notifications, NWPathMonitor), so the page never polls.
//  `cellular` (online through cellular only, no Wi-Fi or wire) lets the download queue hold new downloads ("Wi-Fi
//  only") and run fewer at once; `thermal` serious drops it to 2 at once (src/ui/media/download-queue.ts).
//  `networkKnown` is false until the monitor's first report (the anime player then uses the lower of its Wi-Fi and
//  Cellular quality caps: src/ui/anime/player.ts).
//  `constrained` = Low Data Mode is on for the current network (NWPath.isConstrained): the core's idle prefetch stays
//  off (src/ui/net-policy.ts), like it does in Low Power Mode.
//  (The charging flag went with the offline Enhance feature, removed 2026-12-10: it was its only reader.)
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
    /// Low Data Mode on the current network.
    private var constrained = false
    /// The monitor has reported the network once (until then `cellular` is only a guess).
    private var networkKnown = false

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

    /// { thermal, lowPower, cellular, networkKnown } now.
    func snapshot() -> [String: Any] {
        let info = ProcessInfo.processInfo
        return [
            "thermal": Self.thermalName(info.thermalState),
            "lowPower": info.isLowPowerModeEnabled,
            "cellular": cellular,
            "networkKnown": networkKnown,
            "constrained": constrained,
        ]
    }

    /// Starts the change events (once; later calls only swap the plugin that sends them). Without a plugin (the
    /// core's download queues, NativeHostAPI+Transfers.swift) the page's sender stays as it is.
    func start(_ events: PluginEvents? = nil) {
        if let events { self.events = events }
        guard !watching else { return }
        watching = true
        let nc = NotificationCenter.default
        let names: [Notification.Name] = [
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
            let lowData = path.isConstrained
            Task { @MainActor in GalleryPower.shared.setCellular(onCellular, constrained: lowData) }
        }
        monitor.start(queue: DispatchQueue(label: "app.tachinovel.gallery-network", qos: .utility))
        self.monitor = monitor
    }

    private func setCellular(_ on: Bool, constrained lowData: Bool) {
        let first = !networkKnown
        networkKnown = true
        guard cellular != on || constrained != lowData || first else { return }
        cellular = on
        constrained = lowData
        send()
    }

    private func send() {
        let now = snapshot()
        events?.send("galleryPowerState", now)
        CoreTransferEvents.send("power", now) // the core's download queues (Wi-Fi only, lanes)
    }
}
