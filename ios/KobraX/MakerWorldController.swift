import UIKit
import WebKit

/// Browser interno per MakerWorld: quando un modello viene scaricato, il file passa a Kobra X.
final class MakerWorldController: UIViewController, WKNavigationDelegate, WKUIDelegate {
    let web: WKWebView
    private let onDownload: (URL, String, String) -> Void
    private var pending: URL?

    init(onDownload: @escaping (URL, String, String) -> Void) {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = .default()
        web = WKWebView(frame: .zero, configuration: cfg)
        self.onDownload = onDownload
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError() }

    override var prefersStatusBarHidden: Bool { false }
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    func load(_ url: URL) {
        loadViewIfNeeded()
        web.load(URLRequest(url: url))
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0x0F / 255, green: 0x10 / 255, blue: 0x12 / 255, alpha: 1)
        let bar = UIButton(type: .system)
        bar.setTitle("✕  Torna a Kobra X", for: .normal)
        bar.titleLabel?.font = .systemFont(ofSize: 16, weight: .semibold)
        bar.setTitleColor(UIColor(red: 0x0A / 255, green: 0x84 / 255, blue: 1, alpha: 1), for: .normal)
        bar.contentHorizontalAlignment = .left
        bar.contentEdgeInsets = UIEdgeInsets(top: 0, left: 16, bottom: 0, right: 16)
        bar.addTarget(self, action: #selector(close), for: .touchUpInside)
        bar.translatesAutoresizingMaskIntoConstraints = false
        web.translatesAutoresizingMaskIntoConstraints = false
        web.navigationDelegate = self
        web.uiDelegate = self
        web.allowsBackForwardNavigationGestures = true
        view.addSubview(bar)
        view.addSubview(web)
        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            bar.heightAnchor.constraint(equalToConstant: 48),
            web.topAnchor.constraint(equalTo: bar.bottomAnchor),
            web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            web.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])
    }

    @objc private func close() { dismiss(animated: true) }

    private static let modelExt = ["3mf", "stl", "step", "stp", "obj", "gcode", "zip"]

    private func looksLikeModel(_ u: URL) -> Bool { Self.modelExt.contains(u.pathExtension.lowercased()) }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = action.request.url {
            if let sc = u.scheme?.lowercased(), sc != "http" && sc != "https" && sc != "about" && sc != "blob" && sc != "data" {
                // link "Apri in Bambu Studio" e simili: provo a estrarre l'indirizzo del file
                if let comps = URLComponents(url: u, resolvingAgainstBaseURL: false),
                   let f = comps.queryItems?.first(where: { ($0.value ?? "").hasPrefix("http") })?.value, let fu = URL(string: f) {
                    onDownload(fu, fu.lastPathComponent, webView.url?.absoluteString ?? "")
                }
                decisionHandler(.cancel); return
            }
            if looksLikeModel(u) {
                onDownload(u, u.lastPathComponent, webView.url?.absoluteString ?? ""); decisionHandler(.cancel); return
            }
        }
        if #available(iOS 14.5, *), action.shouldPerformDownload, let u = action.request.url {
            onDownload(u, u.lastPathComponent, webView.url?.absoluteString ?? ""); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let http = response.response as? HTTPURLResponse
        let disp = (http?.value(forHTTPHeaderField: "Content-Disposition") ?? "").lowercased()
        if let u = response.response.url, disp.contains("attachment") || !response.canShowMIMEType || looksLikeModel(u) {
            let name = response.response.suggestedFilename ?? u.lastPathComponent
            onDownload(u, name, webView.url?.absoluteString ?? "")
            decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        // link che aprono una nuova finestra: li apro qui
        if let u = action.request.url { webView.load(URLRequest(url: u)) }
        return nil
    }
}
