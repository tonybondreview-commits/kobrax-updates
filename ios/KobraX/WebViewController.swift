import UIKit
import WebKit
import Photos

/// La UI è la stessa pagina HTML dell'app Android (cartella www), dentro una WKWebView.
/// Questo controller fa da "ponte" come MainActivity.kt: parla col cloud Anycubic e
/// passa gli eventi alla pagina con window.kobraEvent(...). La pagina chiama
/// window.KobraAndroid.* (stesso nome di Android), che qui diventa un messaggio WebKit.
final class WebViewController: UIViewController, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate, UIScrollViewDelegate {
    static let scheme = "kobra"
    static let base = "kobra://app/"

    private var web: WKWebView!
    private let cloud = AnycubicCloud()
    private lazy var mqtt = CloudMqtt(
        cloud: cloud,
        onMessage: { [weak self] topic, payload in self?.emit(["kind": "mqtt", "topic": topic, "payload": payload]) },
        onStatus: { [weak self] ok, err in self?.mqttOk = ok; self?.emit(["kind": "status", "mqtt": ok, "error": err ?? NSNull()]) })
    private var mqttOk = false
    /// dopo un "Requests are too frequent" sto fermo un po'
    private var pauseUntil = Date.distantPast

    private let io = DispatchQueue(label: "kobra.io")
    private let printIo = DispatchQueue(label: "kobra.print")
    private var printerId: Int64 = 0
    private var machineType = ""
    private var printerKey = ""
    private var projectId: Int64 = 0
    private var started = false
    private var active = true
    private var pageReady = false
    private var pendingOpen: [String: Any]?
    private var uploadFile: URL?
    private var uploadHandle: FileHandle?
    private var pollTimer: Timer?
    private var fastUntil = Date.distantPast

    static var incomingDir: URL {
        let d = FileManager.default.temporaryDirectory.appendingPathComponent("incoming", isDirectory: true)
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d
    }

    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0x0F / 255, green: 0x10 / 255, blue: 0x12 / 255, alpha: 1)

        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(AssetSchemeHandler(), forURLScheme: Self.scheme)
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        let ucc = cfg.userContentController
        ucc.add(self, name: "kobra")
        // stesso oggetto dell'app Android: ogni metodo diventa un messaggio verso Swift
        let methods = ["widgetState", "ready", "openMakerWorld", "openMakerWorldUrl", "checkUpdate", "savePhoto", "startUpdate",
                       "setUpdateUrl", "setNotify", "printBegin", "printChunk", "printEnd", "setToken", "logout", "command", "setCert"]
        let shim = """
        (function(){
          var m = \(J.string(methods));
          var o = { isIOS: true };
          m.forEach(function(n){ o[n] = function(){ window.webkit.messageHandlers.kobra.postMessage({ m: n, a: Array.prototype.slice.call(arguments) }); }; });
          window.KobraAndroid = o;
          // iOS non riconosce .3mf/.stl/.gcode nel selettore file: tolgo il filtro così si possono scegliere
          document.addEventListener('click', function(e){ var t = e.target; if (t && t.tagName === 'INPUT' && t.type === 'file') t.removeAttribute('accept'); }, true);
          document.addEventListener('DOMContentLoaded', function(){ document.querySelectorAll('input[type=file]').forEach(function(i){ i.removeAttribute('accept'); }); });
        })();
        """
        ucc.addUserScript(WKUserScript(source: shim, injectionTime: .atDocumentStart, forMainFrameOnly: true))

        web = WKWebView(frame: view.bounds, configuration: cfg)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.isOpaque = false
        web.backgroundColor = view.backgroundColor
        web.scrollView.backgroundColor = view.backgroundColor
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        // l'app non è una pagina web: niente zoom della pagina (il modello 3D gestisce i suoi gesti da solo)
        web.scrollView.delegate = self
        web.scrollView.minimumZoomScale = 1
        web.scrollView.maximumZoomScale = 1
        web.scrollView.pinchGestureRecognizer?.isEnabled = false
        web.navigationDelegate = self
        web.uiDelegate = self
        if #available(iOS 16.4, *) { web.isInspectable = true }
        view.addSubview(web)
        web.load(URLRequest(url: URL(string: Self.base + "index.html")!))

        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(appActive), name: UIApplication.didBecomeActiveNotification, object: nil)
        nc.addObserver(self, selector: #selector(appInactive), name: UIApplication.willResignActiveNotification, object: nil)
    }

    func viewForZooming(in scrollView: UIScrollView) -> UIView? { nil }
    func scrollViewDidZoom(_ scrollView: UIScrollView) { if scrollView.zoomScale != 1 { scrollView.setZoomScale(1, animated: false) } }

    // MARK: ciclo di vita
    @objc private func appActive() {
        active = true
        if started { io.async { self.connectMqtt() }; startPoll(after: 1) }
    }
    @objc private func appInactive() {
        active = false
        pollTimer?.invalidate(); pollTimer = nil
        mqtt.disconnect()
    }

    private func startPoll(after: TimeInterval) {
        DispatchQueue.main.async {
            self.pollTimer?.invalidate()
            // con il tempo reale attivo i dati arrivano già da MQTT: chiedo al cloud molto meno spesso
            let fast = Date() < self.fastUntil
            let interval: TimeInterval = self.mqttOk ? (fast ? 20 : 90) : (fast ? 8 : 30)
            self.pollTimer = Timer.scheduledTimer(withTimeInterval: after > 0 ? after : interval, repeats: false) { [weak self] _ in
                guard let self = self, self.active else { return }
                self.io.async { self.refresh() }
                self.startPoll(after: 0)
            }
        }
    }
    private func fastPoll(_ seconds: TimeInterval) {
        fastUntil = max(fastUntil, Date().addingTimeInterval(seconds))
        startPoll(after: 3)
    }

    // MARK: verso la pagina
    func emit(_ o: [String: Any]) {
        let json = J.string(o)
        let quoted = J.string([json]).dropFirst().dropLast() // stringa JSON con le virgolette giuste
        let js = "window.kobraEvent && window.kobraEvent(\(quoted))"
        DispatchQueue.main.async { self.web?.evaluateJavaScript(js, completionHandler: nil) }
    }

    private func emitError(_ e: Error) {
        if e is AnycubicCloud.RateLimitError {
            pauseUntil = Date().addingTimeInterval(75)
            emit(["kind": "status", "error": e.localizedDescription])
            // riprovo da solo (anche il collegamento iniziale)
            io.asyncAfter(deadline: .now() + 80) { if self.started { self.refresh() } else if !(self.cloud.accessToken ?? "").isEmpty { self.start() } }
            return
        }
        if e is AnycubicCloud.AuthError { emit(["kind": "needToken", "error": e.localizedDescription]) }
        else { emit(["kind": "status", "error": e.localizedDescription]) }
    }

    // ---- aggiornamenti: sorgente SideStore pubblicata dalla build su GitHub ----
    static let sourceURL = "https://raw.githubusercontent.com/tonybondreview-commits/kobrax-updates/main/sidestore.json"
    static let releasePage = "https://github.com/tonybondreview-commits/kobrax-updates/releases/tag/ios-latest"
    private var buildNumber: Int { Int(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "") ?? 0 }

    /// true se a è una versione più nuova di b ("2.6.1" > "2.6.0")
    static func newer(_ a: String, _ b: String) -> Bool {
        let x = a.split(separator: ".").map { Int($0) ?? 0 }, y = b.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(x.count, y.count) { let p = i < x.count ? x[i] : 0, q = i < y.count ? y[i] : 0; if p != q { return p > q } }
        return false
    }

    private func checkUpdate(silent: Bool) {
        var req = URLRequest(url: URL(string: Self.sourceURL)!, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        req.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        URLSession.shared.dataTask(with: req) { [weak self] data, resp, err in
            guard let self = self else { return }
            guard let data = data, (resp as? HTTPURLResponse)?.statusCode == 200,
                  let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let app = (j["apps"] as? [[String: Any]])?.first,
                  let v = (app["versions"] as? [[String: Any]])?.first,
                  let ver = v["version"] as? String else {
                if !silent { self.emit(["kind": "update", "error": "Controllo non riuscito: riprova più tardi"]) }
                return
            }
            let build = Int(v["buildVersion"] as? String ?? "") ?? 0
            let avail = Self.newer(ver, self.versionName) || (ver == self.versionName && build > self.buildNumber)
            if avail {
                let ipa = v["downloadURL"] as? String ?? ""
                self.emit(["kind": "update", "available": true, "version": ver, "notes": v["localizedDescription"] as? String ?? "", "url": ipa])
            } else {
                self.emit(["kind": "update", "available": false, "silent": silent])
            }
        }.resume()
    }

    /// Apre SideStore sull'IPA nuova; se SideStore non c'è, apre la pagina di GitHub.
    private func startUpdate(_ ipa: String) {
        let enc = ipa.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? ""
        let fallback = URL(string: Self.releasePage)!
        DispatchQueue.main.async {
            guard !ipa.isEmpty, let side = URL(string: "sidestore://install?url=" + enc) else { UIApplication.shared.open(fallback); return }
            UIApplication.shared.open(side, options: [:]) { ok in
                if !ok {
                    self.emit(["kind": "toast", "text": "SideStore non è installato: apro la pagina di download"])
                    UIApplication.shared.open(fallback)
                }
            }
        }
    }

    private var versionName: String { Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "" }

    // MARK: cloud
    private func start() {
        do {
            try cloud.ensureAuth()
            let list = try cloud.printers()
            guard !list.isEmpty else { emit(["kind": "status", "error": "Nessuna stampante su questo account"]); return }
            let saved = Int64(UserDefaults.standard.integer(forKey: "printer_id"))
            let p = list.first(where: { J.int64($0["id"]) == saved }) ?? list[0]
            printerId = J.int64(p["id"]) ?? 0
            machineType = p["machine_type"].map { "\($0)" } ?? ""
            printerKey = p["key"] as? String ?? ""
            UserDefaults.standard.set(Int(printerId), forKey: "printer_id")
            emit(["kind": "printerList", "data": p])
            emit(["kind": "config", "notify": false, "version": versionName + " iOS", "updateUrl": ""])
            checkUpdate(silent: true)
            started = true
            refresh()
            for o in [AnycubicCloud.ORDER_QUERY_PERIPHERALS, AnycubicCloud.ORDER_GET_LIGHT] { try? cloud.queryOrder(printerId, o) }
            try? cloud.boxInfoOrder(printerId)
            if active { connectMqtt(); startPoll(after: 30) }
        } catch {
            emitError(error)
        }
    }

    private func connectMqtt() {
        guard started else { return }
        mqtt.connect(machineType: machineType, printerKey: printerKey)
    }

    private func refresh() {
        guard started, Date() >= pauseUntil else { return }
        do {
            if let info = try cloud.printerInfo(printerId) { emit(["kind": "printer", "data": info]) }
            let proj = try cloud.latestProject(printerId)
            projectId = J.int64(proj?["id"]) ?? 0
            if (J.int(proj?["print_status"]) ?? 0) >= 4 { fastUntil = max(fastUntil, Date().addingTimeInterval(20)) }
            emit(["kind": "project", "data": proj ?? NSNull()])
        } catch {
            emitError(error)
        }
    }

    private func runCommand(_ c: [String: Any]) throws -> Any? {
        let name = c["cmd"] as? String ?? ""
        var v = J.int(c["value"]) ?? 0
        if name == "nozzle" { v = min(max(v, 0), 260) } else if name == "bed" { v = min(max(v, 0), 100) }
        switch name {
        case "pause": try cloud.projectOrder(printerId, projectId, AnycubicCloud.ORDER_PAUSE)
        case "resume":
            // rileggo la stampa: il cloud accetta "riprendi" solo se la stampa risulta in pausa
            let pr = try cloud.latestProject(printerId)
            if let id = J.int64(pr?["id"]) { projectId = id }
            if pr == nil || (J.int(pr?["pause"]) ?? 0) == 0 || (J.int(pr?["print_status"]) ?? 0) != 1 {
                throw AnycubicCloud.CloudError(message: "Per il cloud la stampa non è in pausa, quindi Riprendi non può partire. Succede dopo un'interruzione di corrente: la ripresa va confermata sullo schermo della stampante (o dall'app Anycubic).")
            }
            try cloud.projectOrder(printerId, projectId, AnycubicCloud.ORDER_RESUME)
        case "stop": try cloud.projectOrder(printerId, projectId, AnycubicCloud.ORDER_STOP)
        case "nozzle": try cloud.printerOrder(printerId, AnycubicCloud.ORDER_SET_TEMPERATURE, ["type": 0, "target_nozzle_temp": v, "target_hotbed_temp": 0])
        case "bed": try cloud.printerOrder(printerId, AnycubicCloud.ORDER_SET_TEMPERATURE, ["type": 1, "target_nozzle_temp": 0, "target_hotbed_temp": v])
        case "fan": try cloud.printerOrder(printerId, AnycubicCloud.ORDER_SET_FAN, ["fan_speed_pct": v])
        case "light":
            let on = J.bool(c["on"])
            // tipo della luce: quello che la stampante ha comunicato, altrimenti provo 3 (luce camera) e 1
            var types = (c["types"] as? [Any] ?? []).compactMap { J.int($0) }
            if types.isEmpty { types = [J.int(c["type"]) ?? 3] }
            var last: Error? = nil; var okAny = false
            for t in types {
                do { try cloud.lightOrder(printerId, projectId, ["type": t, "status": on ? 1 : 0, "brightness": on ? (J.int(c["brightness"]) ?? 100) : 0]); okAny = true }
                catch { last = error }
            }
            if !okAny, let e = last { throw e }
        case "camera": return try cloud.openCamera(printerId)
        case "dryStart": try cloud.drying(printerId, on: true, temp: J.int(c["temp"]) ?? 45, minutes: J.int(c["minutes"]) ?? 360)
        case "dryStop": try cloud.drying(printerId, on: false, temp: 0, minutes: 0)
        case "preheat":
            try cloud.printerOrder(printerId, AnycubicCloud.ORDER_SET_TEMPERATURE, ["type": 2,
                "target_nozzle_temp": min(max(J.int(c["nozzle"]) ?? 0, 0), 260), "target_hotbed_temp": min(max(J.int(c["bed"]) ?? 0, 0), 100)])
        case "move": try cloud.printerOrder(printerId, AnycubicCloud.ORDER_MOVE_AXLE, ["axis": J.int(c["axis"]) ?? 0, "move_type": J.int(c["dir"]) ?? 0, "distance": J.int(c["dist"]) ?? 0])
        case "home": try cloud.printerOrder(printerId, AnycubicCloud.ORDER_MOVE_AXLE, ["axis": J.int(c["axis"]) ?? 4, "move_type": 2, "distance": 0])
        case "motorsOff": try cloud.printerOrder(printerId, AnycubicCloud.ORDER_MOTORS_OFF, nil)
        case "feed":
            try cloud.dataOrder(printerId, AnycubicCloud.ORDER_FEED_FILAMENT, ["multi_color_box": [["id": 0, "feed_status": ["slot_index": J.int(c["slot"]) ?? 0, "type": 1]]]])
        case "retract":
            try cloud.dataOrder(printerId, AnycubicCloud.ORDER_FEED_FILAMENT, ["multi_color_box": [["id": 0, "feed_status": ["slot_index": -1, "type": 2]]]])
        case "cloudFiles": return ["files": try cloud.cloudFiles(page: J.int(c["page"]) ?? 1, limit: 20)]
        case "cloudDelete": try cloud.deleteCloudFile(J.int64(c["id"]) ?? 0)
        case "cloudPrint":
            try cloud.startCloudPrint(printerId, fileId: J.int64(c["id"]) ?? 0, ams: c["ams"] as? [Any], timelapse: J.bool(c["timelapse"]), pre: c["pre"] as? [String: Any])
            fastPoll(8 * 60)
        case "refresh": refresh()
        default: throw AnycubicCloud.CloudError(message: "Comando sconosciuto")
        }
        return nil
    }

    // MARK: dalla pagina
    func userContentController(_ ucc: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let m = body["m"] as? String else { return }
        let a = body["a"] as? [Any] ?? []
        func s(_ i: Int) -> String { i < a.count ? (a[i] as? String ?? "\(a[i])") : "" }
        switch m {
        case "ready":
            pageReady = true
            emit(["kind": "cert", "ok": CloudMqtt.hasCertificate])
            if let p = pendingOpen { emit(p); pendingOpen = nil }
            if (cloud.accessToken ?? "").isEmpty { emit(["kind": "needToken"]) } else { io.async { self.start() } }
        case "openMakerWorld": openMakerWorld(nil)
        case "openMakerWorldUrl": if s(0).hasPrefix("https://makerworld.com/") { openMakerWorld(s(0)) }
        case "checkUpdate": checkUpdate(silent: false)
        case "startUpdate": startUpdate(s(0))
        case "setUpdateUrl": break
        case "savePhoto": savePhoto(dataUrl: s(1))
        case "setNotify":
            if J.bool(a.first) { emit(["kind": "toast", "text": "Su iPhone le notifiche con l'app chiusa non sono ancora disponibili"]) }
        case "widgetState": break
        case "setCert":
            guard let d = Data(base64Encoded: s(0)), CloudMqtt.identity(from: d) != nil else {
                emit(["kind": "cert", "ok": CloudMqtt.hasCertificate, "error": "File non valido: scegli ANYCUBIC_CLIENT_P12.txt"]); return
            }
            do {
                try d.write(to: CloudMqtt.userCertURL, options: .atomic)
                emit(["kind": "cert", "ok": true, "fresh": true])
                if started { mqtt.restart(machineType: machineType, printerKey: printerKey) }
            } catch {
                emit(["kind": "cert", "ok": false, "error": "Non riesco a salvare il certificato: \(error.localizedDescription)"])
            }
        case "printBegin":
            try? uploadHandle?.close()
            let u = FileManager.default.temporaryDirectory.appendingPathComponent("job.gcode")
            try? FileManager.default.removeItem(at: u)
            FileManager.default.createFile(atPath: u.path, contents: nil)
            uploadFile = u
            uploadHandle = try? FileHandle(forWritingTo: u)
        case "printChunk":
            if let h = uploadHandle { h.write(Data(s(0).utf8)) }
        case "printEnd": printEnd(id: s(0), json: s(1))
        case "setToken":
            let t = s(0).trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "\""))
            // stesso token di prima: tengo la sessione (rifare il login a ripetizione fa scattare il limite del cloud)
            if t != cloud.accessToken { cloud.logout(); cloud.accessToken = t }
            io.async { self.start() }
        case "logout":
            started = false
            mqtt.disconnect()
            cloud.logout()
            emit(["kind": "needToken"])
        case "command":
            let id = s(0), json = s(1)
            io.async {
                var res: [String: Any] = ["kind": "cmdResult", "id": id]
                do {
                    let out = try self.runCommand(J.parse(json))
                    res["ok"] = true; res["data"] = out ?? NSNull()
                    if !json.contains("\"camera\"") { self.io.asyncAfter(deadline: .now() + 2.5) { self.refresh() } }
                } catch {
                    res["ok"] = false; res["error"] = error.localizedDescription
                    if error is AnycubicCloud.AuthError { self.emitError(error) }
                }
                self.emit(res)
            }
        default: break
        }
    }

    private func printEnd(id: String, json: String) {
        try? uploadHandle?.close(); uploadHandle = nil
        let f = uploadFile
        printIo.async {
            var res: [String: Any] = ["kind": "cmdResult", "id": id]
            do {
                guard let f = f, FileManager.default.fileExists(atPath: f.path) else { throw AnycubicCloud.CloudError(message: "File di stampa mancante") }
                guard self.started else { throw AnycubicCloud.CloudError(message: "Stampante non collegata") }
                let o = J.parse(json)
                var name = Self.safeName(o["name"] as? String ?? "modello")
                if name.lowercased().hasSuffix(".gcode") { name = String(name.dropLast(6)) }
                name += ".gcode"
                self.emit(["kind": "printProgress", "step": "upload", "pct": 0])
                var last = -1
                let fileId = try self.cloud.uploadGcode(f, name: name) { pct in
                    if pct / 5 != last { last = pct / 5; self.emit(["kind": "printProgress", "step": "upload", "pct": pct]) }
                }
                self.emit(["kind": "printProgress", "step": "start", "pct": 100])
                try self.cloud.startCloudPrint(self.printerId, fileId: fileId, ams: o["ams"] as? [Any], timelapse: J.bool(o["timelapse"]), pre: o["pre"] as? [String: Any])
                self.fastPoll(8 * 60)
                res["ok"] = true; res["data"] = NSNull()
                self.io.asyncAfter(deadline: .now() + 4) { self.refresh() }
            } catch {
                res["ok"] = false; res["error"] = error.localizedDescription
                if error is AnycubicCloud.AuthError { self.emitError(error) }
            }
            self.emit(res)
        }
    }

    // MARK: foto
    private func savePhoto(dataUrl: String) {
        guard let comma = dataUrl.firstIndex(of: ","), let data = Data(base64Encoded: String(dataUrl[dataUrl.index(after: comma)...])) else {
            emit(["kind": "status", "error": "Foto non salvata"]); return
        }
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { st in
            guard st == .authorized || st == .limited else {
                self.emit(["kind": "status", "error": "Consenti a Kobra X di aggiungere foto (Impostazioni › Kobra X › Foto)"]); return
            }
            PHPhotoLibrary.shared().performChanges({
                PHAssetCreationRequest.forAsset().addResource(with: .photo, data: data, options: nil)
            }) { ok, err in
                if ok { self.emit(["kind": "toast", "text": "Foto salvata in Foto"]) }
                else { self.emit(["kind": "status", "error": "Foto non salvata: \(err?.localizedDescription ?? "")"]) }
            }
        }
    }

    // MARK: file in arrivo (Condividi / Apri con)
    static func safeName(_ n: String) -> String {
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "._ ()-"))
        let s = String(n.unicodeScalars.map { allowed.contains($0) ? Character($0) : "_" }).prefix(120)
        return s.isEmpty ? "modello" : String(s)
    }

    func importFile(_ url: URL) {
        let secured = url.startAccessingSecurityScopedResource()
        defer { if secured { url.stopAccessingSecurityScopedResource() } }
        do {
            let dir = Self.incomingDir
            for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] { try? FileManager.default.removeItem(at: f) }
            let name = Self.safeName(url.lastPathComponent)
            let dest = dir.appendingPathComponent(name)
            try FileManager.default.copyItem(at: url, to: dest)
            deliverOpen(["kind": "openFile", "name": name, "url": Self.base + "incoming/" + (name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name)])
        } catch {
            emit(["kind": "status", "error": "Non riesco ad aprire il file: \(error.localizedDescription)"])
        }
    }

    func openLink(_ url: URL) {
        if url.host?.hasSuffix("makerworld.com") == true { openMakerWorld(url.absoluteString) }
    }

    private func deliverOpen(_ o: [String: Any]) {
        DispatchQueue.main.async { if self.pageReady { self.emit(o) } else { self.pendingOpen = o } }
    }

    // MARK: MakerWorld
    private var mwController: MakerWorldController?

    private func openMakerWorld(_ url: String?) {
        DispatchQueue.main.async {
            let c = self.mwController ?? MakerWorldController(onDownload: { [weak self] u, name, page in self?.downloadFromMakerWorld(u, suggested: name, page: page) })
            self.mwController = c
            if let u = url.flatMap(URL.init(string:)) { c.load(u) } else if c.web.url == nil { c.load(URL(string: "https://makerworld.com/it")!) }
            if self.presentedViewController == nil { c.modalPresentationStyle = .fullScreen; self.present(c, animated: true) }
        }
    }

    private func downloadFromMakerWorld(_ url: URL, suggested: String, page: String) {
        let name = Self.safeName(suggested)
        mwController?.dismiss(animated: true)
        emit(["kind": "downloading", "name": name, "page": page])
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            self.printIo.async {
                do {
                    var req = URLRequest(url: url, timeoutInterval: 180)
                    let hdr = HTTPCookie.requestHeaderFields(with: cookies.filter { url.host?.hasSuffix($0.domain.trimmingCharacters(in: CharacterSet(charactersIn: "."))) == true })
                    hdr.forEach { req.setValue($0.value, forHTTPHeaderField: $0.key) }
                    let dl = DownloadProgress { done, total in
                        self.emit(["kind": "downloadProgress", "name": name, "pct": total > 0 ? Int(done * 100 / total) : -1, "mb": Double(Int(Double(done) / 104857.6)) / 10])
                    }
                    let session = URLSession(configuration: .default, delegate: dl, delegateQueue: nil)
                    let sem = DispatchSemaphore(value: 0)
                    session.downloadTask(with: req).resume()
                    dl.onFinish = { sem.signal() }
                    sem.wait()
                    session.finishTasksAndInvalidate()
                    if let e = dl.error { throw e }
                    guard let tmp = dl.file, (200...299).contains(dl.status) else { throw AnycubicCloud.CloudError(message: "HTTP \(dl.status)") }
                    let dir = Self.incomingDir
                    for f in (try? FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)) ?? [] { try? FileManager.default.removeItem(at: f) }
                    let dest = dir.appendingPathComponent(name)
                    try FileManager.default.moveItem(at: tmp, to: dest)
                    self.deliverOpen(["kind": "openFile", "name": name, "page": page,
                                      "url": Self.base + "incoming/" + (name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name)])
                } catch {
                    self.emit(["kind": "downloadFailed", "error": "Download non riuscito: \(error.localizedDescription)"])
                }
            }
        }
    }

    private final class DownloadProgress: NSObject, URLSessionDownloadDelegate {
        let cb: (Int64, Int64) -> Void
        var onFinish: (() -> Void)?
        var file: URL?
        var error: Error?
        var status = 0
        private var lastTick: Int64 = -1
        init(_ cb: @escaping (Int64, Int64) -> Void) { self.cb = cb }
        func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bw: Int64, totalBytesWritten done: Int64, totalBytesExpectedToWrite total: Int64) {
            let tick = total > 0 ? done * 20 / total : done / (512 * 1024)
            if tick != lastTick { lastTick = tick; cb(done, total) }
        }
        func urlSession(_ s: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
            status = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 0
            let keep = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
            do { try FileManager.default.moveItem(at: location, to: keep); file = keep } catch { self.error = error }
        }
        func urlSession(_ s: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
            if let e = error { self.error = e }
            onFinish?()
        }
    }

    // se iOS chiude la pagina per memoria (succede con modelli grossi), la ricarico
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        pageReady = false
        webView.load(URLRequest(url: URL(string: Self.base + "index.html")!))
    }

    // MARK: WKUIDelegate (alert/confirm della pagina, link esterni)
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Annulla", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = action.request.url, let sc = u.scheme, sc == "http" || sc == "https", action.targetFrame?.isMainFrame != false {
            // link esterni: MakerWorld nel browser interno, il resto in Safari
            if u.host?.hasSuffix("makerworld.com") == true { openMakerWorld(u.absoluteString) } else { UIApplication.shared.open(u) }
            decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { UIApplication.shared.open(u) }
        return nil
    }
}

/// Serve i file della pagina (cartella www nel pacchetto) e i file scaricati, sotto kobra://app/...
final class AssetSchemeHandler: NSObject, WKURLSchemeHandler {
    private let www = Bundle.main.resourceURL!.appendingPathComponent("www", isDirectory: true)

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { task.didFailWithError(URLError(.badURL)); return }
        var path = url.path.removingPercentEncoding ?? url.path
        if path.hasPrefix("/") { path.removeFirst() }
        if path.hasPrefix("assets/") { path.removeFirst(7) }
        if path.isEmpty { path = "index.html" }
        let file: URL
        if path.hasPrefix("incoming/") {
            file = WebViewController.incomingDir.appendingPathComponent(String(path.dropFirst(9)))
        } else {
            file = www.appendingPathComponent(path)
        }
        guard !path.contains(".."), let data = try? Data(contentsOf: file) else {
            let r = HTTPURLResponse(url: url, statusCode: 404, httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/plain"])!
            task.didReceive(r); task.didReceive(Data()); task.didFinish(); return
        }
        let ext = file.pathExtension.lowercased()
        let mime = ["html": "text/html; charset=utf-8", "js": "application/javascript; charset=utf-8", "mjs": "application/javascript; charset=utf-8",
                    "css": "text/css; charset=utf-8", "wasm": "application/wasm", "png": "image/png", "jpg": "image/jpeg",
                    "svg": "image/svg+xml", "json": "application/json", "woff2": "font/woff2"][ext] ?? "application/octet-stream"
        let r = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1",
                                headerFields: ["Content-Type": mime, "Content-Length": String(data.count), "Access-Control-Allow-Origin": "*", "Cache-Control": "no-cache"])!
        task.didReceive(r)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
