//
//  NativeHostAPI+Signing.swift — the app-signing members of `__native` (contract: src/core/native-api.ts; the core's
//  side is src/core/signing.ts):
//    appSigning()            → AppSigning.current(): JSON {"expiresAt", "createdAt"?} in epoch ms, '' without a profile
//    signingReminder(json)   → JSON {"at": epoch ms, "title", "body"} schedules the one "refresh in AltStore" local
//                              notification (replacing an earlier one); '' cancels it. Only where notifications are
//                              already allowed (BackgroundRefresh asks for quiet provisional ones): never a prompt.
//
//  No `import Capacitor` here (JSValue name clash). JSVal = JavaScriptCore.JSValue.
//

import Foundation
@preconcurrency import JavaScriptCore
@preconcurrency import UserNotifications

extension NativeHostAPI {
    func appSigningFunction() -> AnyObject {
        let read: @convention(block) () -> String = { AppSigning.current() ?? "" }
        return fn(read)
    }

    func signingReminderFunction() -> AnyObject {
        let remind: @convention(block) (String) -> Void = { json in AppSigningReminder.set(json) }
        return fn(remind)
    }
}

enum AppSigningReminder {
    static let id = "app-signing"

    static func set(_ json: String) {
        let center = UNUserNotificationCenter.current()
        center.removePendingNotificationRequests(withIdentifiers: [id])
        guard let o = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any],
              let at = (o["at"] as? NSNumber)?.doubleValue,
              let title = o["title"] as? String, let body = o["body"] as? String else { return }
        let delay = at / 1000 - Date().timeIntervalSince1970
        guard delay > 60 else { return }
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional else { return }
            let content = UNMutableNotificationContent()
            content.title = title
            content.body = body
            let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
            center.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger)) { _ in }
        }
    }
}
