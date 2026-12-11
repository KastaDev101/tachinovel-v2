//
//  BackgroundRefresh.swift — library update checks while the app is closed (v1 could only check while
//  open). BGAppRefreshTask gives ~30 s at times iOS chooses; the core runs v1's update check (Web Novels) with a
//  22 s budget, and the Manhwa and Anime checks next to it, each when it is on and due (src/core/updates/
//  section-updates.ts: round robin across runs, Wi-Fi only when asked). Then one local notification per section
//  that found something; tapping it opens that section's Library, New Chapters on (UpdateNotices → LaunchActions "updates.<section>").
//  When to ask iOS for the next run comes from the core (`refreshHours`: the soonest a section that is on is due,
//  a day when all are off), after each run and each time the app goes to the background (updates.refreshPlan).
//

@preconcurrency import BackgroundTasks
import Capacitor
import Foundation
import Network
@preconcurrency import UserNotifications

enum BackgroundRefresh {
    static let taskId = "app.tachinovel.refresh"

    /// Call from application(_:didFinishLaunchingWithOptions:) — before launch finishes.
    static func register() {
        RefreshNetwork.shared.start()
        BGTaskScheduler.shared.register(forTaskWithIdentifier: taskId, using: nil) { task in
            guard let task = task as? BGAppRefreshTask else { return task.setTaskCompleted(success: false) }
            handle(task)
        }
    }

    /// Ask for the next run, not before `hours` from now (iOS decides when; typically hours apart, more often for apps
    /// used daily). 4 hours = the shortest section interval (UPDATE_INTERVALS_H), used until the core has said.
    static func schedule(hours: Double = 4) {
        let req = BGAppRefreshTaskRequest(identifier: taskId)
        req.earliestBeginDate = Date(timeIntervalSinceNow: min(max(hours, 1), 168) * 60 * 60)
        try? BGTaskScheduler.shared.submit(req)
    }

    /// Schedules from a core answer carrying `refreshHours` (updates.backgroundCheck / updates.refreshPlan); 4 h without one.
    static func schedule(from result: Any?) {
        let hours = ((result as? [String: Any])?["refreshHours"] as? NSNumber)?.doubleValue
        schedule(hours: hours ?? 4)
    }

    /// The app went to the background: ask the core when the next run is due (the settings may have changed).
    static func scheduleFromCore() {
        CoreHost.shared.request("updates.refreshPlan") { ok, result in
            schedule(from: ok ? result : nil)
        }
    }

    private static func handle(_ task: BGAppRefreshTask) {
        schedule()
        let done = RefreshCompletion(task)
        task.expirationHandler = { done.finish(false) }
        CoreHost.shared.start(launchReason: "background-refresh")
        let args: [String: Any] = ["budgetMs": 22_000, "network": RefreshNetwork.shared.current]
        CoreHost.shared.request("updates.backgroundCheck", args: args) { ok, result in
            if ok { schedule(from: result) }
            UpdateNotices.post(UpdateNotices.from(ok: ok, result: result)) { done.finish(ok) }
        }
    }

    /// Provisional authorization: notifications arrive quietly in Notification Center without a prompt;
    /// the user can promote them. (A full prompt belongs behind a Settings toggle in the UI.)
    static func requestProvisionalNotifications() {
        UNUserNotificationCenter.current().requestAuthorization(options: [.provisional, .alert, .badge]) { _, _ in }
    }
}

/// Ends the background task once: the check's answer or iOS's expiry, whichever comes first.
private final class RefreshCompletion: @unchecked Sendable { // `done` is lock-protected
    private let lock = NSLock()
    private var done = false
    private let task: BGAppRefreshTask

    init(_ task: BGAppRefreshTask) {
        self.task = task
    }

    func finish(_ ok: Bool) {
        lock.lock()
        let first = !done
        done = true
        lock.unlock()
        if first { task.setTaskCompleted(success: ok) }
    }
}

/// The network right now, for the sections' "Only on Wi-Fi" ("wifi", "cellular", "none"; "unknown" until the first
/// path update). One monitor from launch, read synchronously by the background run.
final class RefreshNetwork: @unchecked Sendable { // `kind` is lock-protected
    static let shared = RefreshNetwork()
    private let lock = NSLock()
    private var kind = "unknown"
    private var started = false
    private let monitor = NWPathMonitor()

    func start() {
        lock.lock()
        let first = !started
        started = true
        lock.unlock()
        guard first else { return }
        monitor.pathUpdateHandler = { [weak self] path in
            let kind: String
            if path.status != .satisfied {
                kind = "none"
            } else if path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet) {
                kind = "wifi"
            } else {
                kind = "cellular"
            }
            self?.set(kind)
        }
        monitor.start(queue: DispatchQueue(label: "app.tachinovel.refresh-network"))
    }

    private func set(_ value: String) {
        lock.lock()
        kind = value
        lock.unlock()
    }

    var current: String {
        lock.lock()
        defer { lock.unlock() }
        return kind
    }
}

/// One update notification: Web Novels' ("N new chapters in your library"), or a section's running total from the
/// core ("3 new chapters in 2 series"), which replaces that section's earlier one (same identifier).
struct UpdateNotice: Sendable {
    let section: String
    let title: String
    let body: String
    let id: String
}

/// Posting the update notifications, and taps on them (Capacitor's notification router hands local notifications
/// to this handler: MainViewController; a cold start from a tap also comes through the scene's connection options).
final class UpdateNotices: NSObject, NotificationHandlerProtocol, @unchecked Sendable { // `lastOpened` is lock-protected
    static let handler = UpdateNotices()
    static let sectionKey = "tachinovel.updatesSection"
    private static let sections: Set<String> = ["novels", "manga", "anime"]
    private let lock = NSLock()
    private var lastOpened: String?

    /// The notifications to post for the core's answer to updates.backgroundCheck.
    static func from(ok: Bool, result: Any?) -> [UpdateNotice] {
        guard ok, let obj = result as? [String: Any] else { return [] }
        var out: [UpdateNotice] = []
        let found = (obj["newChapters"] as? NSNumber)?.intValue ?? 0
        if found > 0 {
            let body = found == 1 ? "1 new chapter in your library" : "\(found) new chapters in your library"
            out.append(UpdateNotice(section: "novels", title: "New chapters", body: body, id: "updates-\(Int(Date().timeIntervalSince1970))"))
        }
        for notice in obj["notices"] as? [[String: Any]] ?? [] {
            guard let section = notice["section"] as? String, sections.contains(section),
                  let title = notice["title"] as? String, let body = notice["body"] as? String else { continue }
            out.append(UpdateNotice(section: section, title: title, body: body, id: "updates-\(section)"))
        }
        return out
    }

    static func post(_ notices: [UpdateNotice], completion: @escaping @Sendable () -> Void) {
        guard !notices.isEmpty else { return completion() }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return completion() }
            let group = DispatchGroup()
            for notice in notices {
                let content = UNMutableNotificationContent()
                content.title = notice.title
                content.body = notice.body
                content.threadIdentifier = notice.section == "novels" ? "updates" : "updates-\(notice.section)"
                content.userInfo = [UpdateNotices.sectionKey: notice.section]
                group.enter()
                center.add(UNNotificationRequest(identifier: notice.id, content: content, trigger: nil)) { _ in group.leave() }
            }
            group.notify(queue: .global()) { completion() }
        }
    }

    /// A tap on one of ours: the page opens that section's Library with New Chapters on (once per notification, whichever path told us).
    static func open(_ response: UNNotificationResponse) {
        let request = response.notification.request
        guard let section = request.content.userInfo[sectionKey] as? String, sections.contains(section),
              handler.firstTime(request.identifier + "|" + String(response.notification.date.timeIntervalSince1970)) else { return }
        let action = "updates.\(section)"
        Task { @MainActor in LaunchActions.queue(action) }
    }

    private func firstTime(_ key: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard lastOpened != key else { return false }
        lastOpened = key
        return true
    }

    // MARK: NotificationHandlerProtocol (Capacitor's router; every local notification of the app comes here)

    /// With the app in front nothing is shown, as before (the audio download's toast says it in the page).
    func willPresent(notification: UNNotification) -> UNNotificationPresentationOptions {
        []
    }

    func didReceive(response: UNNotificationResponse) {
        Self.open(response)
    }
}
