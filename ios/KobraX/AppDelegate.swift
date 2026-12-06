import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?
    private var pending: URL?

    private var root: WebViewController? { window?.rootViewController as? WebViewController }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let w = UIWindow(frame: UIScreen.main.bounds)
        w.rootViewController = WebViewController()
        w.overrideUserInterfaceStyle = .dark
        w.makeKeyAndVisible()
        window = w
        if let u = launchOptions?[.url] as? URL { handle(u) }
        return true
    }

    /// File 3MF/STL/G-code aperti da Condividi / Apri con, o link di MakerWorld.
    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        handle(url)
        return true
    }

    private func handle(_ url: URL) {
        guard let r = root else { return }
        if url.isFileURL { r.importFile(url) } else { r.openLink(url) }
    }
}
