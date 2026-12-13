//
//  VoiceSettings.swift — persisted voice choices + the Apple voice that stands in for Kokoro.
//
//  Settings › Voices (src/ui/native/voices-screen.ts) and the Listen player read and change these through
//  the Narration plugin (voiceSettings / setVoiceSettings). Main thread only.
//

import AVFoundation
import Foundation
import HDVoiceCore

/// Main-thread confined: read and changed on main (the plugin and the engines hop there first).
final class VoiceSettings: @unchecked Sendable {
    static let shared = VoiceSettings()
    static let changed = Notification.Name("tachinovel.voiceSettingsChanged")

    private static let key = "tachinovel.voicePreferences"
    private(set) var prefs: VoicePreferences

    private init() {
        if let data = UserDefaults.standard.data(forKey: Self.key),
           let p = try? JSONDecoder().decode(VoicePreferences.self, from: data) {
            prefs = p
        } else {
            prefs = VoicePreferences()
        }
    }

    func update(_ change: (inout VoicePreferences) -> Void) {
        var p = prefs
        change(&p)
        guard p != prefs else { return }
        prefs = p
        if let data = try? JSONEncoder().encode(p) { UserDefaults.standard.set(data, forKey: Self.key) }
        NotificationCenter.default.post(name: Self.changed, object: nil)
    }

    static func novelKey(pluginId: String, novelPath: String) -> String { "\(pluginId):\(novelPath)" }

    // MARK: - Apple voices

    /// Installed English voices as ranking candidates: the list AppleVoiceList has read so far (never waits; empty
    /// until its first read lands, a moment after launch).
    static func appleCandidates() -> [AppleVoiceCandidate] {
        english(AppleVoiceList.shared.current() ?? [])
    }

    static func english(_ voices: [AppleVoiceCandidate]) -> [AppleVoiceCandidate] {
        voices.filter { $0.language.lowercased().hasPrefix("en") }
    }

    /// One installed voice as a ranking candidate (AppleVoiceList's read).
    static func candidate(_ v: AVSpeechSynthesisVoice) -> AppleVoiceCandidate {
        let quality: AppleVoiceCandidate.Quality
        switch v.quality {
        case .premium: quality = .premium
        case .enhanced: quality = .enhanced
        default: quality = .standard
        }
        let gender: AppleVoiceCandidate.Gender
        switch v.gender {
        case .female: gender = .female
        case .male: gender = .male
        default: gender = .unspecified
        }
        return AppleVoiceCandidate(identifier: v.identifier, name: v.name, language: v.language, quality: quality, gender: gender,
                                   isNovelty: v.voiceTraits.contains(.isNoveltyVoice), isPersonal: v.voiceTraits.contains(.isPersonalVoice))
    }

    /// The voice used when Kokoro can't deliver: the user's explicit system voice (Narration.setOptions
    /// voiceId), else the best installed English voice matching the Kokoro voice's gender and accent.
    /// Only AppleVoiceList's read (never a call to the system's voice service: this runs on the main thread, also for
    /// every Listen state update); nil = the system's default voice (also while the service hasn't answered yet).
    static func appleVoice(explicit identifier: String?, kokoroVoice: String) -> AVSpeechSynthesisVoice? {
        let list = AppleVoiceList.shared
        guard let voices = list.current() else { return nil }
        if let identifier, let v = list.voice(identifier) { return v }
        if let pick = AppleVoiceRanking.pick(english(voices), for: VoiceCatalog.baseVoice(kokoroVoice)), let v = list.voice(pick.voice.identifier) {
            return v
        }
        return list.englishDefault()
    }

    /// Map the Listen speed 0.5…2.5 onto AVSpeech's 0…1 scale around the default rate.
    static func avRate(_ r: Float) -> Float {
        let base = AVSpeechUtteranceDefaultSpeechRate
        let span = Float(SpeechSpeed.range.upperBound - 1)
        let rate = r >= 1 ? base + (AVSpeechUtteranceMaximumSpeechRate - base) * min(1, (r - 1) / span) : base * max(0.5, r)
        return max(AVSpeechUtteranceMinimumSpeechRate, min(AVSpeechUtteranceMaximumSpeechRate, rate))
    }

    /// For the UI: the fallback voice and whether to show the "download a Premium voice" hint.
    /// `voices`: AppleVoiceList's read (nil: the system hasn't answered yet; no Premium hint then).
    static func appleSummary(kokoroVoice: String, voices: [AppleVoiceCandidate]?) -> [String: Any] {
        guard let voices else { return ["name": "System voice", "quality": "default", "onlyDefault": false] }
        guard let pick = AppleVoiceRanking.pick(english(voices), for: VoiceCatalog.baseVoice(kokoroVoice)) else {
            return ["name": "System voice", "quality": "default", "onlyDefault": true]
        }
        return ["id": pick.voice.identifier, "name": pick.voice.name, "language": pick.voice.language,
                "quality": pick.voice.quality.label, "onlyDefault": pick.onlyStandardInstalled]
    }
}

/// The installed Apple voices, read off the main thread: once at launch (NarrationPlugin.load) and again when iOS adds
/// or removes a voice. AVSpeechSynthesisVoice.speechVoices() asks a system service (com.apple.accessibility.voices) and
/// waits for its answer. On the CI simulator (build 437, 2026-12-13) that service didn't answer for minutes, and the call
/// on the main thread (Narration.voiceSettings, made at launch) froze the whole app on its launch screen: no web view
/// requests, no plugin answers, no fallback hide of the launch screen. So nothing ever waits for it on the main thread or
/// on Capacitor's plugin queue: readers take the list read so far, or wait with a time limit off those threads.
final class AppleVoiceList: @unchecked Sendable { // @unchecked: every field is touched under `lock`
    static let shared = AppleVoiceList()

    private let lock = NSLock()
    private let queue = DispatchQueue(label: "app.tachinovel.apple-voices", qos: .utility)
    private var voices: [AppleVoiceCandidate]?
    private var objects: [String: AVSpeechSynthesisVoice] = [:] // by identifier, from the same read
    private var english: AVSpeechSynthesisVoice? // AVSpeechSynthesisVoice(language: "en-US"), resolved with the read
    private var reading = false
    private var stale = false
    private var waiters: [@Sendable ([AppleVoiceCandidate]) -> Void] = []
    private var observer: NSObjectProtocol?

    private init() {
        let name = AVSpeechSynthesizer.availableVoicesDidChangeNotification
        observer = NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.refresh() }
    }

    /// Starts a read when none has landed (or iOS changed the voices) and none is under way. Any thread; never waits.
    func load() {
        lock.lock()
        let start = !reading && (voices == nil || stale)
        if start {
            reading = true
            stale = false
        }
        lock.unlock()
        guard start else { return }
        queue.async { [self] in
            let read = AVSpeechSynthesisVoice.speechVoices()
            let list = read.map(VoiceSettings.candidate)
            let byId = Dictionary(read.map { ($0.identifier, $0) }, uniquingKeysWith: { first, _ in first })
            let enUS = AVSpeechSynthesisVoice(language: "en-US") // also asks the voice service: here, never on main
            lock.lock()
            voices = list
            objects = byId
            english = enUS
            reading = false
            let ready = waiters
            waiters = []
            lock.unlock()
            for done in ready { done(list) }
            load() // iOS changed the voices during the read: read again
        }
    }

    private func refresh() {
        lock.lock()
        stale = true
        lock.unlock()
        load()
    }

    /// The voices read so far (nil before the first read lands); starts a read when needed. Never waits.
    func current() -> [AppleVoiceCandidate]? {
        load()
        lock.lock()
        defer { lock.unlock() }
        return voices
    }

    /// The voice object for `identifier` from the last read (nil: not installed, or not read yet). Never waits.
    func voice(_ identifier: String) -> AVSpeechSynthesisVoice? {
        lock.lock()
        defer { lock.unlock() }
        return objects[identifier]
    }

    /// The system's US English voice from the last read (what Listen used before a ranked pick existed). Never waits.
    func englishDefault() -> AVSpeechSynthesisVoice? {
        lock.lock()
        defer { lock.unlock() }
        return english
    }

    /// `done` once, on any thread: the voices, or nil when the first read takes longer than `timeout` seconds.
    func get(timeout: TimeInterval, _ done: @escaping @Sendable ([AppleVoiceCandidate]?) -> Void) {
        load()
        lock.lock()
        if let voices {
            lock.unlock()
            done(voices)
            return
        }
        let once = AppleVoiceAnswer(done)
        waiters.append { once.give($0) }
        lock.unlock()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + timeout) { once.give(nil) }
    }
}

/// Calls its closure at most once, from whichever thread gets there first.
private final class AppleVoiceAnswer: @unchecked Sendable { // @unchecked: `done` is touched under `lock`
    private let lock = NSLock()
    private var done: (@Sendable ([AppleVoiceCandidate]?) -> Void)?

    init(_ done: @escaping @Sendable ([AppleVoiceCandidate]?) -> Void) { self.done = done }

    func give(_ voices: [AppleVoiceCandidate]?) {
        lock.lock()
        let fn = done
        done = nil
        lock.unlock()
        fn?(voices)
    }
}
