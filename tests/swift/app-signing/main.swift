// The app's own signing expiry (AppSigning.swift): a provisioning profile is a CMS-signed file around an XML plist;
// the parser takes the bytes from `<?xml` to `</plist>` and reads ExpirationDate and CreationDate. These checks wrap a
// sample profile plist in binary bytes like the real file and prove the dates come out exactly, and that a file
// without a profile, without a plist or without an ExpirationDate gives nil. Run by ci/app-signing-check.sh.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, line: Int = #line) {
    if !ok { failures += 1; print("FAIL line \(line): \(what)") } else { print("ok   \(what)") }
}

let sample = """
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>AppIDName</key>
    <string>TachiNovel</string>
    <key>CreationDate</key>
    <date>2026-12-30T02:14:00Z</date>
    <key>ExpirationDate</key>
    <date>2027-01-06T02:14:00Z</date>
    <key>TeamName</key>
    <string>Sample Team</string>
    <key>TimeToLive</key>
    <integer>7</integer>
</dict>
</plist>
"""

/// CMS-like wrapping: binary bytes (with NULs and a stray `<`) before and after the plist.
func wrapped(_ xml: String) -> Data {
    var d = Data([0x30, 0x82, 0x0f, 0x1c, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x00, 0x3c, 0xff, 0x00])
    d.append(Data(xml.utf8))
    d.append(Data([0xa0, 0x82, 0x0b, 0x00, 0x3c, 0x2f, 0x00, 0x31]))
    return d
}

func object(_ json: String?) -> [String: Any]? {
    guard let json, let o = try? JSONSerialization.jsonObject(with: Data(json.utf8)) else { return nil }
    return o as? [String: Any]
}

let expires = ISO8601DateFormatter().date(from: "2027-01-06T02:14:00Z")!.timeIntervalSince1970 * 1000
let created = ISO8601DateFormatter().date(from: "2026-12-30T02:14:00Z")!.timeIntervalSince1970 * 1000

let plist = AppSigning.plist(in: wrapped(sample))
check(plist?["AppIDName"] as? String == "TachiNovel", "the plist inside the signed bytes parses")
let o = object(AppSigning.json(profile: wrapped(sample)))
check((o?["expiresAt"] as? NSNumber)?.doubleValue == expires, "expiresAt is ExpirationDate in epoch ms")
check((o?["createdAt"] as? NSNumber)?.doubleValue == created, "createdAt is CreationDate in epoch ms")
check(o?.keys.sorted() == ["createdAt", "expiresAt"], "only the two dates cross the bridge (no team name)")

let noCreation = sample.replacingOccurrences(of: "<key>CreationDate</key>\n    <date>2026-12-30T02:14:00Z</date>\n", with: "")
check(object(AppSigning.json(profile: wrapped(noCreation)))?.keys.sorted() == ["expiresAt"], "no CreationDate: expiresAt only")

let noExpiry = sample.replacingOccurrences(of: "<key>ExpirationDate</key>\n    <date>2027-01-06T02:14:00Z</date>\n", with: "")
check(AppSigning.json(profile: wrapped(noExpiry)) == nil, "no ExpirationDate: nil")
check(AppSigning.json(profile: Data([0x30, 0x82, 0x00, 0x01])) == nil, "no plist in the bytes: nil")
check(AppSigning.json(profile: Data("<?xml version=\"1.0\"?><plist><dict>".utf8)) == nil, "a plist that never ends: nil")
check(AppSigning.json(profile: Data()) == nil, "empty file: nil")

// The app folder: the profile sits at its top (Bundle.main.bundleURL on the phone).
let folder = FileManager.default.temporaryDirectory.appendingPathComponent("app-signing-\(UUID().uuidString)", isDirectory: true)
try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
check(AppSigning.current(appFolder: folder) == nil, "no embedded.mobileprovision (simulator, CI): nil")
try? wrapped(sample).write(to: folder.appendingPathComponent("embedded.mobileprovision"))
check((object(AppSigning.current(appFolder: folder))?["expiresAt"] as? NSNumber)?.doubleValue == expires, "reads the app folder's profile")
try? FileManager.default.removeItem(at: folder)

if failures > 0 {
    print("\(failures) check(s) failed")
    exit(1)
}
print("all app signing checks passed")
