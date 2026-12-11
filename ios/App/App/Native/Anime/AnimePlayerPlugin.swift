//
//  AnimePlayerPlugin.swift — Capacitor plugin "AnimePlayer" (JS side: src/ui/anime/player.ts).
//  open(options) presents the native anime player (AnimePlayerViewController) over the app; load(options)
//  swaps the episode or variant in the open player; setSubtitles / setThumbnails update the open episode;
//  close() closes it. The player reports back through listeners: progress, next, previous, variant,
//  subtitleTrack, fit (Fill / Fit picked in the player), closed, error. Options are read and checked here
//  (AnimePlayerModels.swift) before anything reaches the main thread; one player at a time.
//

@preconcurrency import Capacitor
import Foundation
import UIKit

/// The open player (main thread only).
@MainActor
enum AnimePlayerHolder {
    static weak var current: AnimePlayerViewController?
}

@objc(AnimePlayerPlugin)
public class AnimePlayerPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "AnimePlayerPlugin"
    public let jsName = "AnimePlayer"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "load", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setSubtitles", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setThumbnails", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "close", returnType: CAPPluginReturnPromise),
    ]

    @objc func open(_ call: CAPPluginCall) {
        guard let config = AnimeEpisodeConfig.parse(call.jsObjectRepresentation) else {
            call.reject("This episode has no stream the player can open", "INVALID")
            return
        }
        let bridge = self.bridge
        let events = PluginEvents(self)
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                if let open = AnimePlayerHolder.current {
                    open.load(config)
                    call.resolve()
                    return
                }
                guard var presenter = bridge?.viewController else {
                    call.reject("There is no screen to show the episode on", "UNAVAILABLE")
                    return
                }
                while let top = presenter.presentedViewController { presenter = top }
                let player = AnimePlayerViewController(config: config)
                player.onEvent = { name, data in events.send(name, data) }
                AnimePlayerHolder.current = player
                presenter.present(player, animated: true) { call.resolve() }
            }
        }
    }

    @objc func load(_ call: CAPPluginCall) {
        guard let config = AnimeEpisodeConfig.parse(call.jsObjectRepresentation) else {
            call.reject("This episode has no stream the player can open", "INVALID")
            return
        }
        onPlayer(call) { $0.load(config) }
    }

    @objc func setSubtitles(_ call: CAPPluginCall) {
        let o = call.jsObjectRepresentation
        let cues = AnimeEpisodeConfig.parseCues(AnimeJS.objects(o, "cues"))
        let selected = AnimeJS.string(o, "selected")
        onPlayer(call) { $0.setSubtitles(cues: cues, selected: selected) }
    }

    @objc func setThumbnails(_ call: CAPPluginCall) {
        let o = call.jsObjectRepresentation
        let thumbs = AnimeEpisodeConfig.parseThumbs(AnimeJS.objects(o, "thumbnails"))
        let headers = AnimeJS.headers(o["headers"])
        onPlayer(call) { $0.setThumbnails(thumbs, headers: headers) }
    }

    @objc func close(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                AnimePlayerHolder.current?.close()
                AnimePlayerHolder.current = nil
                call.resolve()
            }
        }
    }

    /// Runs `body` on the open player (main thread); rejects when none is open.
    private func onPlayer(_ call: CAPPluginCall, _ body: @escaping @MainActor @Sendable (AnimePlayerViewController) -> Void) {
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                guard let player = AnimePlayerHolder.current else {
                    call.reject("The player is not open", "NOT_OPEN")
                    return
                }
                body(player)
                call.resolve()
            }
        }
    }
}
