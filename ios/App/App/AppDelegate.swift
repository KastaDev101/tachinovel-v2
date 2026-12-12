import Capacitor
import CarPlay
import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var backgroundTask: UIBackgroundTaskIdentifier = .invalid

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Boot the core first: it loads state while the WebView loads the UI (the UI's app.boot call is
        // queued natively until the core registers its handler).
        // A launch straight into the background is a BGAppRefreshTask (or CarPlay/audio relaunch); the
        // first start() wins, so pass the reason here (logged and reported by v2.info).
        // Encrypted DNS for the app's own connections, before the core's first request (PrivacyShield.swift).
        PrivacyShield.startEncryptedDNS()
        CoreHost.shared.start(launchReason: application.applicationState == .background ? "background-refresh" : "ui")
        // Voice defaults made automatic (once; DeveloperOptions.swift).
        DeveloperOptions.migrateOnce()
        DeviceSnapshot.shared.start()
        // Crash/hang reports from MetricKit, kept on the device (Settings › Diagnostics).
        MetricDiagnostics.shared.start()
        // How this run goes (foreground, playing, clean ends, a heartbeat while a voice works), so the next launch can
        // tell a crash of a voice's model from a swipe-away, an update or iOS closing the app. Before the voices' checks.
        VoiceRun.shared.start(foreground: application.applicationState != .background)
        // Bundled Kokoro voice: crash check from the last run, memory-pressure handling, one-time warm-up.
        KokoroService.shared.start()
        // The on-device model's availability, asked off the main thread (it can block for most of a minute on a cold
        // start): known before the first Listen asks (SceneReader.swift).
        SceneReader.shared.prime()
        // "Prepare for the drive": the background task must be registered before launch finishes; pending
        // requests resume a moment after the first paint.
        DrivePrep.register()
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { DrivePrep.shared.start() }
        // PC voice: chapter audio the PC companion copied in over USB is imported, and PCSync/state.json tells the PC
        // where reading is (PCVoiceSync.swift).
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { PCVoiceSync.shared.start() }
        // A Nephis model pack copied into Documents (file sharing) is installed first (NephisModelPack.swift).
        NephisModelPack.installFromDocuments()
        // Nephis as the reader: her model loads in the background now, so Listen starts with her (no stand-in voice).
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { ExpressiveService.shared.warmNephis() }
        BackgroundRefresh.register()
        BackgroundRefresh.requestProvisionalNotifications()
        // With scenes, UIKit never calls applicationDidEnterBackground(_:); the app-level notification
        // still fires when the app as a whole goes to the background.
        NotificationCenter.default.addObserver(self, selector: #selector(didEnterBackground),
                                               name: UIApplication.didEnterBackgroundNotification, object: nil)
        // A Nephis pack copied into Documents while the app sat in the background installs on return, not only at launch.
        NotificationCenter.default.addObserver(self, selector: #selector(didBecomeActive),
                                               name: UIApplication.didBecomeActiveNotification, object: nil)
        return true
    }

    @objc private func didBecomeActive() {
        NephisModelPack.installFromDocuments()
    }

    @objc private func didEnterBackground() {
        // v1 relied on the UI's visibilitychange; natively we can flush with a background-time assertion.
        endBackgroundTask() // a previous flush that has not answered yet must not leak its assertion
        backgroundTask = UIApplication.shared.beginBackgroundTask(withName: "flush") { [weak self] in self?.endBackgroundTask() }
        let task = backgroundTask
        CoreHost.shared.request("app.background") { [weak self] _, _ in
            DispatchQueue.main.async {
                if self?.backgroundTask == task { self?.endBackgroundTask() }
            }
        }
        BackgroundRefresh.scheduleFromCore()
        // The app icon's "Voice Speed Test" while Developer options are on.
        DeveloperOptions.applyShortcuts()
    }

    /// iOS woke the app for finished gallery downloads (background URLSessions, GalleryDownloader.swift): the session
    /// is made again, delivers its events, then the handler is called.
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String,
                     completionHandler: @escaping () -> Void) {
        if !GalleryBackgroundEvents.take(identifier, completionHandler) { completionHandler() }
    }

    private func endBackgroundTask() {
        guard backgroundTask != .invalid else { return }
        UIApplication.shared.endBackgroundTask(backgroundTask)
        backgroundTask = .invalid
    }

    func application(_ application: UIApplication,
                     configurationForConnecting connectingSceneSession: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        if connectingSceneSession.role == .carTemplateApplication {
            // The templates app needs Apple's CarPlay audio entitlement and the TNCarPlayTemplates flag;
            // without them CarPlay shows narration in its own Now Playing screen only.
            let config = UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
            if CarPlayFeature.templatesEnabled { config.delegateClass = CarPlaySceneDelegate.self }
            return config
        }
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }
}
