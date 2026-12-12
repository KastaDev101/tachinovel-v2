//
//  SceneReader.swift — natural delivery's AI director ("rules+ai"): Apple's on-device model (iOS 26, Apple
//  Intelligence on) reads the upcoming sentences in context and says how each should be read (calm or one of
//  Nephis's eleven moods: wry, playful, tense, dread, intense, sad, tender, awe, hushed, triumph, cold). Keyword rules can't hear suspense without suspense words ("She stopped breathing."
//  could be either); the model reads the scene. Everything stays on the phone.
//
//  It never holds playback up: HybridSpeechEngine asks for windows of sentences ahead of the render cursor and uses
//  an answer only if it is there when a sentence renders; otherwise the script's own read stands (rules). The answer's
//  moods become reads with the script's rules (HDVoiceCore SceneMood).
//

import Foundation
import HDVoiceCore
import os
#if canImport(FoundationModels)
import FoundationModels
#endif

/// A value behind a lock (SceneReader's availability and rest: asked from main, written from its queue and model tasks).
private final class Locked<Value>: @unchecked Sendable {
    private var value: Value
    private let lock = NSLock()

    init(_ value: Value) {
        self.value = value
    }

    func withLock<R>(_ body: (inout Value) -> R) -> R {
        lock.lock()
        defer { lock.unlock() }
        return body(&value)
    }
}

final class SceneReader {
    static let shared = SceneReader()

    /// One sentence for the model: its text and what it is.
    struct Sentence {
        enum Kind: String { case narration, spoken, system }
        let text: String
        let kind: Kind
    }

    private let log = Logger(subsystem: "app.tachinovel", category: "voice-scene")
    private(set) var windowsRead = 0
    private(set) var failures = 0
    private(set) var lastMs: Double = 0

    /// The model can run here (iOS 26 with Apple Intelligence on and its model ready) and isn't resting after a failure.
    /// Never asks the framework on the calling thread: `SystemLanguageModel.default.availability` loads the model's
    /// bundle and can block for most of a minute on a cold start (CI simulator 2026-12-11: the main thread stopped
    /// 48 s in this call and the UI froze). The answer is kept and refreshed on a background queue (`prime()`, at
    /// launch, then at most every 60 s when asked); until the first answer is in, the model counts as not ready and the
    /// script's own read stands, as for any other unavailable moment.
    var available: Bool {
        refreshIfStale()
        return state.withLock { s in
            guard case .available = s.availability else { return false }
            return s.restUntil.map { Date() >= $0 } ?? true
        }
    }

    /// Apple Intelligence's model is on and ready on this iPhone (Settings' "AI Scene Reading" line), whether or not
    /// it is resting after a failure right now. Same cached answer as `available`.
    var modelReady: Bool {
        refreshIfStale()
        return state.withLock { s in
            guard case .available = s.availability else { return false }
            return true
        }
    }

    /// Why it can't run, for the Voice Lab (nil when it can).
    var unavailableReason: String? {
        refreshIfStale()
        return state.withLock { s in
            switch s.availability {
            case .unknown: return "checking the on-device model"
            case .unavailable(let why): return why
            case .available:
                guard let until = s.restUntil, Date() < until else { return nil }
                return "resting after the model failed (\(s.lastFailure ?? "error")), until \(until.formatted(date: .omitted, time: .shortened))"
            }
        }
    }

    private enum Availability {
        case unknown
        case available
        case unavailable(String)
    }

    private struct State {
        var availability: Availability = .unknown
        var checkedAt: Date?
        var checking = false
        /// After a failure that isn't about the text (the model's assets, its service, a busy or broken model), the
        /// model rests: every chapter start would otherwise load the 3B model again just to fail (each try ties the
        /// phone up for seconds to a minute). Doubles per failure in a row (1 min up to 30 min); a good answer ends it.
        var restUntil: Date?
        var failuresInRow = 0
        var lastFailure: String?
    }

    private let state = Locked(State())
    private let queue = DispatchQueue(label: "app.tachinovel.scene-reader", qos: .utility)

    /// Ask the framework now, off the calling thread (app launch: the answer is in before the first Listen).
    func prime() {
        refresh(force: true)
    }

    private func refreshIfStale() {
        refresh(force: false)
    }

    private func refresh(force: Bool) {
        let go = state.withLock { s -> Bool in
            if s.checking { return false }
            if !force, let at = s.checkedAt, Date().timeIntervalSince(at) < 60 { return false }
            s.checking = true
            return true
        }
        guard go else { return }
        queue.async { [weak self] in
            let now = SceneReader.askAvailability()
            self?.state.withLock { s in
                s.availability = now
                s.checkedAt = Date()
                s.checking = false
            }
        }
    }

    private static func askAvailability() -> Availability {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *) {
            switch SystemLanguageModel.default.availability {
            case .available: return .available
            case .unavailable(let why): return .unavailable("\(why)")
            }
        }
        return .unavailable("needs iOS 26")
        #else
        return .unavailable("built without the on-device model")
        #endif
    }

    /// A model call's outcome: a good answer ends a rest; a failure that isn't about the text starts or lengthens it.
    fileprivate func noteOutcome(_ error: Error?) {
        state.withLock { s in
            guard let error else {
                s.failuresInRow = 0
                s.restUntil = nil
                return
            }
            guard SceneReader.restsModel(error) else { return }
            s.failuresInRow += 1
            s.lastFailure = error.localizedDescription
            let minutes = min(30.0, pow(2.0, Double(s.failuresInRow - 1)))
            s.restUntil = Date().addingTimeInterval(minutes * 60)
        }
    }

    /// Failures that are about this text (a guardrail on a dark scene, too long a prompt) or a cancelled task don't
    /// rest the model: the next window may well be fine.
    private static func restsModel(_ error: Error) -> Bool {
        if error is CancellationError { return false }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), let g = error as? LanguageModelSession.GenerationError {
            if case .guardrailViolation = g { return false }
            if case .exceededContextWindowSize = g { return false }
        }
        #endif
        return true
    }

    /// Sentences per part of the chapter brief (one model call each; well inside the model's context).
    static let briefPart = 60

    /// The chapter in brief, read once when a chapter starts (Kasta, 2026-10-09: "reading a whole chapter at a time so
    /// it understands the context of the scene"): one line per part of `briefPart` sentences, what happens and how it
    /// feels. Every window's read then knows where the chapter is going (a calm lull before a reveal, the build of a
    /// fight). The whole chapter doesn't fit the on-device model at once; its parts do. nil when unavailable.
    func brief(_ chapter: [Sentence], completion: @escaping (String?) -> Void) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), available, !chapter.isEmpty {
            Task.detached(priority: .utility) {
                var lines: [String] = []
                let parts = stride(from: 0, to: chapter.count, by: Self.briefPart).map { Array(chapter[$0..<min(chapter.count, $0 + Self.briefPart)]) }
                for (k, part) in parts.enumerated() {
                    if let line = await Self.summarize(part) { lines.append("Part \(k + 1) of \(parts.count): \(line)") }
                }
                let brief = lines.isEmpty ? nil : lines.joined(separator: "\n")
                DispatchQueue.main.async { completion(brief) }
            }
            return
        }
        #endif
        DispatchQueue.main.async { completion(nil) }
    }

    /// Moods for `window` (in order), read with `context` (the sentences just before it) for the scene and, when there
    /// is one, the chapter's brief and the part the window is in; nil when the model isn't available or fails. The
    /// completion runs on the main queue.
    func read(context: [Sentence], window: [Sentence], brief: String? = nil, part: Int? = nil, completion: @escaping ([String]?) -> Void) {
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), available, !window.isEmpty {
            let t0 = Date()
            Task.detached(priority: .utility) { [weak self] in
                let moods = await Self.ask(context: context, window: window, brief: brief, part: part)
                DispatchQueue.main.async {
                    guard let self else { return completion(moods) }
                    self.lastMs = Date().timeIntervalSince(t0) * 1000
                    if moods == nil { self.failures += 1 } else { self.windowsRead += 1 }
                    completion(moods)
                }
            }
            return
        }
        #endif
        DispatchQueue.main.async { completion(nil) }
    }

    /// Words spelled the same with two sayings. Nephis's model mostly says each one way whatever the sentence means
    /// (PC test 2026-10-09, r13: the right sense 8 of 16): the model here is asked the question, and the answer picks
    /// a respelling she says right (nil = as written, the way she says it anyway).
    struct Homograph {
        let question: String
        let yes: String?
        let no: String?
    }
    static let homographs: [String: Homograph] = [
        "read": Homograph(question: "is \"read\" present tense or future (to read, they read every night), rhyming with \"reed\"", yes: "reed", no: nil),
        "tear": Homograph(question: "does \"tear\" mean to rip (rhymes with \"air\")", yes: "tair", no: nil),
        "wind": Homograph(question: "does \"wind\" mean to turn, coil or wrap (rhymes with \"kind\")", yes: "wynd", no: nil),
        "bow": Homograph(question: "does \"bow\" mean bending forward or a ship's front (rhymes with \"cow\")", yes: "bau", no: nil),
        "wound": Homograph(question: "is \"wound\" the past of wind: coiled, wrapped, turned (rhymes with \"sound\")", yes: "wownd", no: nil),
        "live": Homograph(question: "is \"live\" an adjective: alive, active, burning or charged (rhymes with \"five\")", yes: "lyve", no: nil),
        "lead": Homograph(question: "is \"lead\" the metal (rhymes with \"bed\")", yes: "led", no: "leed"),
        "close": Homograph(question: "does \"close\" mean near (ends in an s sound, not z)", yes: "klohss", no: "klohz"),
    ]

    /// The homographs of `sentences` (index → text) and how to say them: index → [word: respelling, "" = as written],
    /// read with the sentence and the one before it; empty when none or the model isn't available. Main queue.
    /// HybridSpeechEngine hands them to Heteronyms.pocketText, which uses them where its rules only guessed.
    func senses(_ sentences: [(index: Int, text: String, before: String)], completion: @escaping ([Int: [String: String]]) -> Void) {
        var asks: [(index: Int, word: String, text: String, before: String)] = []
        for s in sentences {
            let words = Set(s.text.lowercased().split(whereSeparator: { !$0.isLetter }).map(String.init))
            for w in words.sorted() where Self.homographs[w] != nil { asks.append((s.index, w, s.text, s.before)) }
        }
        #if canImport(FoundationModels)
        if #available(iOS 26.0, *), available, !asks.isEmpty {
            // Through MainBound (used on main only): Swift 6.3.3 crashed diagnosing the bare capture (CI 2026-10-13).
            let done = MainBound(completion)
            Task.detached(priority: .utility) {
                let out = await Self.askSenses(asks)
                DispatchQueue.main.async { done.value(out) }
            }
            return
        }
        #endif
        DispatchQueue.main.async { completion([:]) }
    }

    /// `text` with the sense respellings applied (whole words; a capitalized word keeps its capital; "" = as written).
    static func respell(_ text: String, _ senses: [String: String]) -> String {
        var out = text
        for (word, said) in senses where !said.isEmpty {
            guard let rx = try? NSRegularExpression(pattern: "\\b\(word)\\b", options: .caseInsensitive) else { continue }
            for m in rx.matches(in: out, range: NSRange(out.startIndex..., in: out)).reversed() {
                guard let r = Range(m.range, in: out) else { continue }
                let capital = out[r].first?.isUppercase == true
                out.replaceSubrange(r, with: capital ? said.prefix(1).uppercased() + said.dropFirst() : said)
            }
        }
        return out
    }

    #if canImport(FoundationModels)
    @available(iOS 26.0, *)
    @Generable
    struct SenseAnswer {
        @Guide(description: "The number of the question, as given")
        var number: Int
        @Guide(description: "The answer to the question")
        var yes: Bool
    }

    @available(iOS 26.0, *)
    @Generable
    struct SenseAnswers {
        @Guide(description: "One answer per numbered question, in order")
        var answers: [SenseAnswer]
    }

    @available(iOS 26.0, *)
    private static func askSenses(_ asks: [(index: Int, word: String, text: String, before: String)]) async -> [Int: [String: String]] {
        var prompt = ""
        for (k, a) in asks.enumerated() {
            prompt += "\(k + 1). " + (a.before.isEmpty ? "" : "(Before it: \(a.before)) ") + "Sentence: \(a.text)\n   Question: in this sentence, \(homographs[a.word]!.question)?\n"
        }
        do {
            let session = LanguageModelSession(instructions: "You help an audiobook narrator say words that are spelled alike but said differently. Answer each question from what the sentence means.")
            let reply = try await session.respond(to: prompt, generating: SenseAnswers.self)
            SceneReader.shared.noteOutcome(nil)
            var out: [Int: [String: String]] = [:]
            for r in reply.content.answers where r.number >= 1 && r.number <= asks.count {
                let a = asks[r.number - 1]; let h = homographs[a.word]!
                // "" = as written: the answer still counts (it overrides a guess of the heteronym rules).
                out[a.index, default: [:]][a.word] = (r.yes ? h.yes : h.no) ?? ""
            }
            return out
        } catch {
            SceneReader.shared.noteOutcome(error)
            Logger(subsystem: "app.tachinovel", category: "voice-scene").error("senses: \(error.localizedDescription, privacy: .public)")
            return [:]
        }
    }

    @available(iOS 26.0, *)
    @Generable
    enum Mood {
        case calm, wry, playful, tense, dread, intense, sad, tender, awe, hushed, triumph, cold
    }

    @available(iOS 26.0, *)
    @Generable
    struct Read {
        @Guide(description: "The number of the sentence, as given")
        var number: Int
        @Guide(description: "How the narrator should read this sentence")
        var mood: Mood
    }

    @available(iOS 26.0, *)
    @Generable
    struct Reads {
        @Guide(description: "One entry per numbered sentence, in order")
        var sentences: [Read]
    }

    static let instructions = """
        You direct an audiobook narrator. For each numbered sentence of a novel passage, choose how it should be read:
        calm: neutral narration, explanation, backstory, reflection, ordinary conversation. The default.
        wry: dry humor said straight: irony, sarcasm, understatement, a deadpan aside, a character grumbling.
        playful: teasing, banter, light fun said to someone.
        tense: suspense, danger close, urgency, alarm, a fight about to start; quick and tight.
        dread: quiet horror or menace, something deeply wrong, an ominous realization; slow and cold.
        intense: battle in full motion, fury, a battle cry, peak action.
        sad: grief, loss, regret, despair.
        tender: comfort, affection, gentle caring words.
        awe: wonder at something vast or beautiful, a great revelation.
        hushed: whispering, sneaking, secrets.
        triumph: victory, relief, hope, joy.
        cold: cold authority, a command, a threat, contempt.
        Judge from the scene and what is happening, not from single words. Most sentences are calm; pick another \
        mood only when a listener would clearly hear it. Description inside a fight is intense or tense when \
        danger is immediate and calm when it explains or reflects. A quiet moment after danger is calm or tender. \
        Lines marked [spoken] are said aloud; lines marked [thought] or in single quotes are a character's thoughts.
        """

    @available(iOS 26.0, *)
    @Generable
    struct PartNote {
        @Guide(description: "What happens in this part, in at most 20 words")
        var summary: String
        @Guide(description: "How this part feels overall")
        var mood: Mood
    }

    @available(iOS 26.0, *)
    private static func summarize(_ part: [Sentence]) async -> String? {
        let text = part.map { $0.text }.joined(separator: " ")
        do {
            let session = LanguageModelSession(instructions: "You summarize a part of a novel chapter for an audiobook narrator: what happens and how it feels.")
            let reply = try await session.respond(to: "Part of the chapter:\n" + text, generating: PartNote.self)
            SceneReader.shared.noteOutcome(nil)
            return "\(reply.content.summary) (\(name(reply.content.mood)))"
        } catch {
            SceneReader.shared.noteOutcome(error)
            Logger(subsystem: "app.tachinovel", category: "voice-scene").error("scene brief: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    @available(iOS 26.0, *)
    private static func ask(context: [Sentence], window: [Sentence], brief: String?, part: Int?) async -> [String]? {
        let label = { (s: Sentence) -> String in s.kind == .narration ? "" : s.kind == .spoken ? "[spoken] " : "[system] " }
        var prompt = ""
        if let brief {
            prompt += "The chapter in brief:\n" + brief + "\n" + (part.map { "These sentences are in part \($0).\n" } ?? "") + "\n"
        }
        if !context.isEmpty {
            prompt += "Earlier in the scene:\n" + context.map { label($0) + $0.text }.joined(separator: "\n") + "\n\n"
        }
        prompt += "Sentences to direct:\n"
        for (k, s) in window.enumerated() { prompt += "\(k + 1). \(label(s))\(s.text)\n" }
        do {
            let session = LanguageModelSession(instructions: instructions)
            let reply = try await session.respond(to: prompt, generating: Reads.self)
            SceneReader.shared.noteOutcome(nil)
            var out = [String](repeating: "", count: window.count)
            for r in reply.content.sentences where r.number >= 1 && r.number <= window.count {
                out[r.number - 1] = name(r.mood)
            }
            // Every sentence answered, or none: a partial answer would mix the model's reads with the rules mid-scene.
            return out.contains("") ? nil : out
        } catch {
            SceneReader.shared.noteOutcome(error)
            Logger(subsystem: "app.tachinovel", category: "voice-scene").error("scene reader: \(error.localizedDescription, privacy: .public)")
            return nil
        }
    }

    @available(iOS 26.0, *)
    private static func name(_ m: Mood) -> String {
        switch m {
        case .calm: return "calm"
        case .wry: return "wry"
        case .playful: return "playful"
        case .tense: return "tense"
        case .dread: return "dread"
        case .intense: return "intense"
        case .sad: return "sad"
        case .tender: return "tender"
        case .awe: return "awe"
        case .hushed: return "hushed"
        case .triumph: return "triumph"
        case .cold: return "cold"
        }
    }
    #endif
}
