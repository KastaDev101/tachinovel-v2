//
//  AppSigning.swift — when this install's signing runs out (a free AltStore signing lasts 7 days; after that iOS won't
//  open the app). The profile iOS checks ships inside the app as embedded.mobileprovision: a CMS-signed file whose
//  payload is an XML plist. We take the bytes from `<?xml` to `</plist>` and read ExpirationDate (and CreationDate).
//  No profile (simulator, unsigned CI builds, App Store installs): nil, and the app shows nothing about signing.
//
//  Foundation only, so ci/app-signing-check.sh compiles it on its own with its checks (tests/swift/app-signing).
//  The `__native.appSigning()` bridge member is in NativeHostAPI+Signing.swift (contract: src/core/native-api.ts).
//

import Foundation

enum AppSigning {
    /// The plist inside a provisioning profile, or nil when the bytes carry none that parses as a dictionary.
    static func plist(in data: Data) -> [String: Any]? {
        guard let start = data.range(of: Data("<?xml".utf8)),
              let end = data.range(of: Data("</plist>".utf8), in: start.lowerBound..<data.endIndex) else { return nil }
        let xml = data.subdata(in: start.lowerBound..<end.upperBound)
        return (try? PropertyListSerialization.propertyList(from: xml, options: [], format: nil)) as? [String: Any]
    }

    /// JSON {"expiresAt": epoch ms, "createdAt"?: epoch ms}, or nil without an ExpirationDate.
    static func json(profile data: Data) -> String? {
        guard let p = plist(in: data), let expires = p["ExpirationDate"] as? Date else { return nil }
        var out: [String: Any] = ["expiresAt": (expires.timeIntervalSince1970 * 1000).rounded()]
        if let created = p["CreationDate"] as? Date { out["createdAt"] = (created.timeIntervalSince1970 * 1000).rounded() }
        guard let bytes = try? JSONSerialization.data(withJSONObject: out) else { return nil }
        return String(data: bytes, encoding: .utf8)
    }

    /// The running app's profile (it sits at the top of the .app folder); nil when there is none.
    static func current(appFolder: URL = Bundle.main.bundleURL) -> String? {
        let url = appFolder.appendingPathComponent("embedded.mobileprovision")
        guard let data = try? Data(contentsOf: url) else { return nil }
        return json(profile: data)
    }
}
