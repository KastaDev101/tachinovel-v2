//
//  AnimePlayerViewController+Menus.swift — the anime player's menus (subtitles; quality, speed, picture, version),
//  picture in picture, the audio session, Now Playing on the lock screen, and the remote commands (lock screen,
//  Control Center, headphones, the car). Narration's remote-command handler is put back on close.
//

import AVFoundation
import AVKit
import HDVoiceCore
import MediaPlayer
import UIKit

typealias RemoteHandler = (RemoteCommand) -> MPRemoteCommandHandlerStatus

extension AnimePlayerViewController {
    static let speeds: [Float] = [0.5, 0.75, 1, 1.25, 1.5, 2]
    static let heights: [Int] = [1080, 720, 480, 360]

    // MARK: - Menus

    func refreshMenus() {
        controls.captionsButton.menu = captionsMenu()
        controls.captionsButton.showsMenuAsPrimaryAction = true
        controls.captionsButton.isHidden = config.tracks.isEmpty && cues.isEmpty
        controls.settingsButton.menu = settingsMenu()
        controls.settingsButton.showsMenuAsPrimaryAction = true
    }

    private func captionsMenu() -> UIMenu {
        var items: [UIMenuElement] = [
            UIAction(title: "Off", state: selectedTrack == nil ? .on : .off) { [weak self] _ in self?.chooseTrack(nil) },
        ]
        for track in config.tracks {
            items.append(UIAction(title: track.label, state: selectedTrack == track.id ? .on : .off) { [weak self] _ in self?.chooseTrack(track.id) })
        }
        return UIMenu(title: "Subtitles", children: items)
    }

    private func chooseTrack(_ id: String?) {
        selectedTrack = id
        if id == nil { subtitles.show([]) }
        refreshMenus()
        if let id { emit("subtitleTrack", ["id": id]) } else { emit("subtitleTrack", ["id": NSNull()]) }
    }

    private func settingsMenu() -> UIMenu {
        let auto = UIAction(title: "Auto", state: maxHeight == nil ? .on : .off) { [weak self] _ in self?.setMaxHeight(nil) }
        // A saved episode has one quality: the one it was downloaded in.
        let saved = config.savedQuality
        var qualities: [UIAction] = [auto] + Self.heights.map { h in
            UIAction(title: "\(h)p", state: maxHeight == h ? .on : .off) { [weak self] _ in self?.setMaxHeight(h) }
        }
        if let saved {
            qualities = [UIAction(title: saved, attributes: .disabled, state: .on) { _ in }]
        }
        let speeds = Self.speeds.map { s in
            UIAction(title: s == 1 ? "Normal" : String(format: "%gx", s), state: rate == s ? .on : .off) { [weak self] _ in self?.setRate(s) }
        }
        let fill = VideoFit.fill
        var pictures: [UIMenuElement] = [
            UIAction(title: "Fill Screen", state: fill ? .on : .off) { [weak self] _ in self?.setFill(true, report: true) },
            UIAction(title: "Fit Whole Picture", state: fill ? .off : .on) { [weak self] _ in self?.setFill(false, report: true) },
        ]
        // Smooth Motion (60 fps): the same setting as Settings › ERO (VideoSmooth), where this phone can do it.
        if VideoSmooth.isAvailable {
            let on = VideoSmooth.isOn
            let smooth = UIAction(title: "Smooth Motion (60 fps)", state: on ? .on : .off) { [weak self] _ in self?.setSmoothMotion(!on) }
            pictures.append(UIMenu(title: "", options: .displayInline, children: [smooth]))
        }
        var children: [UIMenuElement] = [
            UIMenu(title: "Quality", subtitle: saved ?? maxHeight.map { "\($0)p" } ?? "Auto", children: qualities),
            UIMenu(title: "Speed", subtitle: rate == 1 ? "Normal" : String(format: "%gx", rate), children: speeds),
            UIMenu(title: "Picture", subtitle: fill ? "Fill Screen" : "Fit Whole Picture", children: pictures),
        ]
        // Other versions with the same audio (another server or release); Sub | Dub has its own switch.
        let audio = config.variant?.audio ?? "sub"
        let versions = config.variants.filter { $0.audio == audio }
        if versions.count > 1 {
            let current = config.variant?.id
            children.append(UIMenu(title: "Version", children: versions.map { v in
                UIAction(title: v.label.isEmpty ? "Version \(v.id)" : v.label, state: v.id == current ? .on : .off) { [weak self] _ in
                    guard let self, v.id != current else { return }
                    self.emit("variant", ["id": v.id, "position": self.currentTime])
                }
            }))
        }
        return UIMenu(title: "", children: children)
    }

    private func setMaxHeight(_ h: Int?) {
        maxHeight = h
        applyQuality(to: player.currentItem)
        refreshMenus()
    }

    /// Fill the screen or show the whole frame (VideoFit, app-wide; the layer animates the change). `report`: the
    /// user picked it here (a pinch or the Picture menu), so the page remembers it too.
    func setFill(_ fill: Bool, report: Bool) {
        VideoFit.fill = fill
        playerLayer.videoGravity = VideoFit.gravity
        smoother?.followGravity()
        refreshMenus()
        if report { emit("fit", ["fill": fill]) }
    }

    /// Smooth Motion over the current item (SuperRes.swift: 31 fps-and-below episodes play at 60 live; nothing saved).
    /// A new overlay per item; off or not possible here: normal playback.
    func attachSmoothing() {
        smoother?.stop()
        smoother = SuperRes.attach(to: self, player: player, sharpen: false, smooth: VideoSmooth.isOn)
    }

    /// Picture › Smooth Motion (60 fps): stored for every native player, applied to this episode at once.
    private func setSmoothMotion(_ on: Bool) {
        VideoSmooth.isOn = on
        attachSmoothing()
        refreshMenus()
    }

    private func setRate(_ s: Float) {
        rate = s
        if player.rate != 0 { player.rate = s }
        refreshMenus()
        updateNowPlaying(position: currentTime)
    }

    // MARK: - Picture in picture, audio session

    func setupPictureInPicture() {
        guard AVPictureInPictureController.isPictureInPictureSupported() else {
            controls.pipButton.isHidden = true
            return
        }
        let controller = AVPictureInPictureController(playerLayer: playerLayer)
        controller?.canStartPictureInPictureAutomaticallyFromInline = true
        pip = controller
        controls.pipButton.isHidden = controller == nil
    }

    func togglePictureInPicture() {
        guard let pip else { return }
        if pip.isPictureInPictureActive { pip.stopPictureInPicture() } else { pip.startPictureInPicture() }
    }

    func startAudioSession() {
        // Narration and the video can't both talk: pause her if she is reading (she published Now Playing).
        if NowPlayingCenter.shared.metadata != nil { NarrationController.shared.pause() }
        let session = AVAudioSession.sharedInstance()
        try? session.setCategory(.playback, mode: .moviePlayback)
        try? session.setActive(true)
    }

    // MARK: - Now Playing and remote commands

    func updateNowPlaying(position: Double) {
        var info: [String: Any] = [
            MPMediaItemPropertyTitle: config.title.isEmpty ? "Episode \(config.episode)" : config.title,
            MPMediaItemPropertyArtist: config.seriesTitle,
            MPMediaItemPropertyPlaybackDuration: duration,
            MPNowPlayingInfoPropertyElapsedPlaybackTime: position,
            MPNowPlayingInfoPropertyPlaybackRate: player.rate == 0 ? 0 : Double(rate),
            MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
            MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue,
            MPNowPlayingInfoPropertyIsLiveStream: false,
        ]
        if let shown = artworkFor, shown == config.artwork, let art = MPNowPlayingInfoCenter.default().nowPlayingInfo?[MPMediaItemPropertyArtwork] {
            info[MPMediaItemPropertyArtwork] = art
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = info
        loadArtworkIfNeeded()
    }

    private func loadArtworkIfNeeded() {
        guard let url = config.artwork, artworkFor != url else { return }
        artworkFor = url
        // ArtworkCache completes on the main thread.
        ArtworkCache.shared.image(for: url.absoluteString) { [weak self] image in
            guard let image else { return }
            let artwork = Self.makeArtwork(image)
            MainActor.assumeIsolated {
                guard let self, self.artworkFor == url, var info = MPNowPlayingInfoCenter.default().nowPlayingInfo else { return }
                info[MPMediaItemPropertyArtwork] = artwork
                MPNowPlayingInfoCenter.default().nowPlayingInfo = info
            }
        }
    }

    /// Built outside the main actor: MediaPlayer asks for the picture on its own queue.
    nonisolated private static func makeArtwork(_ image: UIImage) -> MPMediaItemArtwork {
        MPMediaItemArtwork(boundsSize: image.size) { _ in image }
    }

    func installRemoteCommands() {
        let hub = RemoteCommandHub.shared
        remoteBefore = hub.handler
        remoteButtonsBefore = hub.buttons
        hub.handler = Self.remoteHandler(for: self)
        hub.install()
        hub.apply(.chapters)
    }

    func restoreRemoteCommands() {
        let hub = RemoteCommandHub.shared
        hub.handler = remoteBefore
        remoteBefore = nil
        hub.apply(remoteButtonsBefore)
        MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
    }

    /// The hub calls its handler on the main thread; built outside the main actor so the closure isn't tied to it.
    nonisolated private static func remoteHandler(for target: AnimePlayerViewController) -> RemoteHandler {
        { [weak target] command in
            MainActor.assumeIsolated { target?.remote(command) ?? .noActionableNowPlayingItem }
        }
    }

    private func remote(_ command: RemoteCommand) -> MPRemoteCommandHandlerStatus {
        switch command {
        case .play:
            if player.rate == 0 { togglePlay() }
        case .pause:
            if player.rate != 0 { togglePlay() }
        case .togglePlayPause:
            togglePlay()
        case .nextTrack:
            guard config.next != nil else { return .noSuchContent }
            goNext(auto: false)
        case .previousTrack:
            // Where it was: the page saves that (not "watched") before loading the episode before.
            emit("previous", ["position": currentTime, "duration": duration])
        case .skipForward(let s):
            seek(to: currentTime + s)
        case .skipBackward(let s):
            seek(to: currentTime - s)
        case .changePlaybackPosition(let t):
            seek(to: t)
        case .changePlaybackRate(let r):
            setRate(Self.speeds.min { abs($0 - r) < abs($1 - r) } ?? 1)
        }
        updateNowPlaying(position: currentTime)
        return .success
    }
}
