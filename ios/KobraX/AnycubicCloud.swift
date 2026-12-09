import Foundation
import CryptoKit

/// Client HTTP per il cloud Anycubic, con la stessa identità di Anycubic Slicer Next.
/// Traduzione di AnycubicCloud.kt (app Android). Le chiamate sono sincrone: vanno fatte da una coda in background.
final class AnycubicCloud {
    static let api = "https://cloud-universe.anycubic.com/p/p/workbench/api"
    static let appId = "f9b3528877c94d5c9c5af32245db46ef"
    static let appSecret = "0cf75926606049a3937f56b0373b99fb"
    static let appVersion = "V3.0.0"

    static let ORDER_PAUSE = 2
    static let ORDER_RESUME = 3
    static let ORDER_STOP = 4
    static let ORDER_CAMERA_OPEN = 1001
    static let ORDER_BOX_INFO = 1206
    static let ORDER_BOX_DRY = 1207
    static let ORDER_SET_TEMPERATURE = 1216
    static let ORDER_MOVE_AXLE = 201
    static let ORDER_MOTORS_OFF = 1213
    static let ORDER_FEED_FILAMENT = 1208
    static let ORDER_SET_FAN = 1221
    static let ORDER_QUERY_PERIPHERALS = 1231
    static let ORDER_GET_LIGHT = 1232
    static let ORDER_SET_LIGHT = 1233

    struct AuthError: LocalizedError { let message: String; var errorDescription: String? { message } }
    struct CloudError: LocalizedError { let message: String; var errorDescription: String? { message } }
    /// Il cloud risponde "Requests are too frequent": non è un problema di token, bisogna solo rallentare.
    struct RateLimitError: LocalizedError { var errorDescription: String? { "Il cloud Anycubic chiede di rallentare: riprovo da solo tra un minuto" } }

    static func md5(_ s: String) -> String {
        Insecure.MD5.hash(data: Data(s.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    private let defaults = UserDefaults.standard
    private let lock = NSLock()

    /// Token di Slicer Next, incollato dall'utente.
    var accessToken: String? {
        get { defaults.string(forKey: "access_token") }
        set { defaults.set(newValue, forKey: "access_token") }
    }
    /// Token di sessione restituito dal login.
    private(set) var userToken: String? {
        get { defaults.string(forKey: "user_token") }
        set { defaults.set(newValue, forKey: "user_token") }
    }
    private var infoId: Int64 = 0
    private var infoCache: [String: Any]?
    private(set) var userId: Int64 = 0
    private(set) var email: String?
    private(set) var mobile: String?
    var identifier: String { email ?? mobile ?? String(userId) }

    func logout() {
        for k in ["access_token", "user_token", "printer_id"] { defaults.removeObject(forKey: k) }
        userId = 0; email = nil; mobile = nil
    }

    // MARK: HTTP
    private func headers(withToken: Bool) -> [String: String] {
        let nonce = UUID().uuidString.lowercased()
        let ts = String(Int64(Date().timeIntervalSince1970 * 1000))
        let sig = Self.md5("\(Self.appId)\(ts)\(Self.appVersion)\(Self.appSecret)\(nonce)\(Self.appId)")
        var h: [String: String] = [
            "Xx-Device-Type": "pcf", "Xx-Is-Cn": "1", "Xx-Nonce": nonce, "Xx-Signature": sig,
            "Xx-Timestamp": ts, "Xx-Version": Self.appVersion, "Content-Type": "application/json", "XX-LANGUAGE": "US",
        ]
        if withToken { h["XX-Token"] = userToken ?? "" }
        return h
    }

    /// Richiesta sincrona (da usare solo fuori dal thread principale).
    static func syncRequest(_ req: URLRequest) throws -> (Data, Int) {
        let sem = DispatchSemaphore(value: 0)
        var out: (Data?, URLResponse?, Error?) = (nil, nil, nil)
        URLSession.shared.dataTask(with: req) { d, r, e in out = (d, r, e); sem.signal() }.resume()
        sem.wait()
        if let e = out.2 { throw e }
        return (out.0 ?? Data(), (out.1 as? HTTPURLResponse)?.statusCode ?? 0)
    }

    private func call(_ method: String, _ path: String, query: [String: String]? = nil, body: [String: Any]? = nil, withToken: Bool = true) throws -> [String: Any] {
        var comps = URLComponents(string: Self.api + path)!
        if let q = query, !q.isEmpty { comps.queryItems = q.map { URLQueryItem(name: $0.key, value: $0.value) } }
        var req = URLRequest(url: comps.url!, timeoutInterval: 20)
        req.httpMethod = method
        headers(withToken: withToken).forEach { req.setValue($0.value, forHTTPHeaderField: $0.key) }
        if method == "POST" { req.httpBody = try JSONSerialization.data(withJSONObject: body ?? [:]) }
        let (data, code) = try Self.syncRequest(req)
        if code == 401 || code == 403 { throw AuthError(message: "HTTP \(code)") }
        guard let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
            throw CloudError(message: "Risposta non valida (\(code))")
        }
        let msg = (obj["msg"] as? String ?? "").lowercased()
        if msg.contains("frequent") || msg.contains("频繁") || code == 429 { throw RateLimitError() }
        return obj
    }

    // MARK: autenticazione
    private func loginWithAccessToken() throws {
        guard let token = accessToken, !token.isEmpty else { throw AuthError(message: "Token mancante") }
        let resp = try call("POST", "/v3/public/loginWithAccessToken", body: ["device_type": "pcf", "access_token": token], withToken: false)
        guard let t = (resp["data"] as? [String: Any])?["token"] as? String, !t.isEmpty else {
            throw AuthError(message: resp["msg"] as? String ?? "Login rifiutato")
        }
        userToken = t
    }

    private func loadUserInfo() throws -> Bool {
        guard let t = userToken, !t.isEmpty else { return false }
        // sessione scaduta (HTTP 401/403): non è un errore, si rifà il login col token dello slicer
        let resp: [String: Any]
        do { resp = try call("GET", "/user/profile/userInfo") } catch is AuthError { userToken = nil; return false }
        guard let data = resp["data"] as? [String: Any], let id = J.int64(data["id"]) else { return false }
        userId = id
        email = J.nonEmpty(data["user_email"])
        mobile = J.nonEmpty(data["mobile"])
        return true
    }

    func ensureAuth() throws {
        lock.lock(); defer { lock.unlock() }
        if try loadUserInfo() { return }
        try loginWithAccessToken()
        if !(try loadUserInfo()) { throw AuthError(message: "Token non accettato dal cloud") }
    }

    private func authed(_ block: () throws -> [String: Any]) throws -> [String: Any] {
        let r: [String: Any]
        do { r = try block() } catch is AuthError {
            // sessione scaduta: nuovo login col token dello slicer e riprovo una volta
            userToken = nil
            try ensureAuth()
            return try block()
        }
        let noData = r["data"] == nil || r["data"] is NSNull
        let msg = (r["msg"] as? String ?? "").lowercased()
        if noData && (msg.contains("token") || msg.contains("login") || J.int(r["code"]) == 401) {
            userToken = nil
            try ensureAuth()
            return try block()
        }
        return r
    }

    // MARK: dati
    func printers() throws -> [[String: Any]] {
        try authed { try call("GET", "/work/printer/getPrinters") }["data"] as? [[String: Any]] ?? []
    }

    func printerInfo(_ id: Int64) throws -> [String: Any]? {
        try authed { try call("GET", "/v2/printer/info", query: ["id": String(id)]) }["data"] as? [String: Any]
    }

    func latestProject(_ printerId: Int64) throws -> [String: Any]? {
        guard let list = try authed({ try call("GET", "/work/project/getProjects", query: ["page": "1", "limit": "20"]) })["data"] as? [[String: Any]] else { return nil }
        guard var proj = list.first(where: { J.int64($0["printer_id"]) == printerId }) else { return nil }
        if let pid = J.int64(proj["id"]) {
            // i dettagli di un lavoro finito non cambiano più: non li richiedo a ogni giro (meno richieste al cloud)
            let st = J.int(proj["print_status"]) ?? 0
            var info: [String: Any]? = (pid == infoId && (st == 2 || st == 3)) ? infoCache : nil
            if info == nil {
                info = try? authed({ try call("GET", "/v2/project/info", query: ["id": String(pid)]) })["data"] as? [String: Any]
                if info != nil { infoId = pid; infoCache = info }
            }
            for (k, v) in info ?? [:] where proj[k] == nil || proj[k] is NSNull { proj[k] = v }
        }
        return proj
    }

    // MARK: ordini
    @discardableResult
    private func sendOrder(_ params: [String: Any]) throws -> [String: Any] {
        let r = try authed { try call("POST", "/work/operation/sendOrder", body: params) }
        if r["data"] == nil || r["data"] is NSNull { throw CloudError(message: r["msg"] as? String ?? "Comando rifiutato") }
        return r
    }

    func printerOrder(_ printerId: Int64, _ orderId: Int, _ data: [String: Any]?) throws {
        try sendOrder(["order_id": String(orderId), "printer_id": printerId, "data": data ?? NSNull()])
    }
    func queryOrder(_ printerId: Int64, _ orderId: Int) throws {
        try sendOrder(["order_id": String(orderId), "printer_id": printerId])
    }
    func dataOrder(_ printerId: Int64, _ orderId: Int, _ data: [String: Any]?) throws {
        try sendOrder(["order_id": orderId, "printer_id": printerId, "project_id": 0, "data": data ?? NSNull()])
    }
    /// Luce: come Slicer Next, con il numero dell'ordine e l'ultimo progetto (0 se non ce n'è).
    func lightOrder(_ printerId: Int64, _ projectId: Int64, _ data: [String: Any]) throws {
        try sendOrder(["order_id": Self.ORDER_SET_LIGHT, "printer_id": printerId, "project_id": projectId, "data": data, "ams_info": NSNull(), "settings": NSNull()])
    }
    func boxInfoOrder(_ printerId: Int64) throws {
        try sendOrder(["order_id": Self.ORDER_BOX_INFO, "printer_id": printerId, "project_id": 0])
    }
    func projectOrder(_ printerId: Int64, _ projectId: Int64, _ orderId: Int) throws {
        try sendOrder(["order_id": orderId, "printer_id": printerId, "project_id": projectId,
                       "data": NSNull(), "ams_info": NSNull(), "settings": NSNull()])
    }

    func openCamera(_ printerId: Int64) throws -> [String: Any] {
        let r = try sendOrder(["order_id": String(Self.ORDER_CAMERA_OPEN), "printer_id": printerId, "shengwang_rtc_support": true])
        guard let sw = (r["data"] as? [String: Any])?["shengwang"] as? [String: Any] else {
            throw CloudError(message: "Il cloud non ha dato la camera: forse è aperta nell'app o nello slicer. Riprova.")
        }
        return sw
    }

    // MARK: stampa di un file
    func uploadGcode(_ file: URL, name: String, progress: @escaping (Int) -> Void) throws -> Int64 {
        let size = (try? FileManager.default.attributesOfItem(atPath: file.path)[.size] as? Int64) ?? 0
        guard let lockData = try authed({ try call("POST", "/v2/cloud_storage/lockStorageSpace", body: ["size": size, "name": name, "is_temp_file": 1]) })["data"] as? [String: Any] else {
            throw CloudError(message: "Spazio cloud non disponibile")
        }
        let lockId = J.int64(lockData["id"]) ?? 0
        guard let urlStr = lockData["preSignUrl"] as? String, let url = URL(string: urlStr) else {
            throw CloudError(message: "Il cloud non ha dato l'indirizzo di caricamento")
        }
        var failed = true
        defer { _ = try? call("POST", "/v2/cloud_storage/unlockStorageSpace", body: ["id": lockId, "is_delete_cos": failed ? 1 : 0]) }

        var req = URLRequest(url: url, timeoutInterval: 180)
        req.httpMethod = "PUT"
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let sem = DispatchSemaphore(value: 0)
        var status = 0; var upErr: Error?
        let delegate = UploadProgress(progress)
        let session = URLSession(configuration: .default, delegate: delegate, delegateQueue: nil)
        session.uploadTask(with: req, fromFile: file) { _, r, e in
            upErr = e; status = (r as? HTTPURLResponse)?.statusCode ?? 0; sem.signal()
        }.resume()
        sem.wait()
        session.finishTasksAndInvalidate()
        if let e = upErr { throw e }
        if !(200...299).contains(status) { throw CloudError(message: "Caricamento rifiutato (HTTP \(status))") }

        guard let claim = try authed({ try call("POST", "/v2/profile/newUploadFile", body: ["user_lock_space_id": lockId]) })["data"] as? [String: Any] else {
            throw CloudError(message: "Il cloud non ha registrato il file")
        }
        failed = false
        return J.int64(claim["id"]) ?? 0
    }

    private final class UploadProgress: NSObject, URLSessionTaskDelegate {
        let cb: (Int) -> Void
        init(_ cb: @escaping (Int) -> Void) { self.cb = cb }
        func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64, totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
            if totalBytesExpectedToSend > 0 { cb(Int(totalBytesSent * 100 / totalBytesExpectedToSend)) }
        }
    }

    func startCloudPrint(_ printerId: Int64, fileId: Int64, ams: [Any]?, keepFile: Bool = true, timelapse: Bool = false, pre: [String: Any]? = nil) throws {
        var task: [String: Any] = ["ai_detect": 0, "camera_timelapse": timelapse ? 1 : 0]
        if let pre = pre { for k in ["ai_detect", "auto_leveling", "flow_calibration"] where pre[k] != nil { task[k] = J.int(pre[k]) == 1 ? 1 : 0 } }
        let data: [String: Any] = [
            "filetype": 0, "file_key": "", "file_name": "", "task_settings": task, "file_id": fileId,
            "hollow_param": NSNull(), "is_delete_file": keepFile ? 0 : 1, "matrix": "", "project_type": 1,
            "punching_param": NSNull(), "slice_param": NSNull(), "slice_size": NSNull(), "template_id": 0,
        ]
        let amsInfo: Any = (ams?.isEmpty == false) ? ["ams_box_mapping": ams!, "use_ams": true] : NSNull()
        let params: [String: Any] = ["order_id": 1, "printer_id": printerId, "project_id": 0, "data": data, "ams_info": amsInfo, "settings": NSNull()]
        var last: Error?
        for _ in 0..<3 {
            do { try sendOrder(params); return } catch { last = error; Thread.sleep(forTimeInterval: 3) }
        }
        throw last ?? CloudError(message: "Avvio stampa non riuscito")
    }

    func cloudFiles(page: Int, limit: Int) throws -> [Any] {
        let r = try authed { try call("POST", "/work/index/files", body: ["page": page, "limit": limit]) }
        if (r["data"] == nil || r["data"] is NSNull) && (J.int(r["code"]) ?? 1) != 1 {
            throw CloudError(message: r["msg"] as? String ?? "Elenco file non disponibile")
        }
        return r["data"] as? [Any] ?? []
    }

    func deleteCloudFile(_ id: Int64) throws {
        let r = try authed { try call("POST", "/work/index/delFiles", body: ["idArr": [id]]) }
        if (J.int(r["code"]) ?? 1) != 1 { throw CloudError(message: r["msg"] as? String ?? "Eliminazione non riuscita") }
    }

    func drying(_ printerId: Int64, on: Bool, temp: Int, minutes: Int) throws {
        let box: [String: Any] = ["id": 0, "drying_status": ["duration": on ? minutes : 0, "remain_time": NSNull(), "status": on ? 1 : 0, "target_temp": on ? temp : 0]]
        try sendOrder(["order_id": Self.ORDER_BOX_DRY, "printer_id": printerId, "project_id": 0, "data": ["multi_color_box": [box]]])
    }
}

/// Piccoli aiuti per leggere i JSON di JSONSerialization.
enum J {
    static func int64(_ v: Any?) -> Int64? {
        switch v {
        case let n as NSNumber: return n.int64Value
        case let s as String: return Int64(s)
        default: return nil
        }
    }
    static func int(_ v: Any?) -> Int? { int64(v).map { Int($0) } }
    static func bool(_ v: Any?) -> Bool {
        if let b = v as? Bool { return b }
        if let n = v as? NSNumber { return n.boolValue }
        return false
    }
    static func nonEmpty(_ v: Any?) -> String? {
        guard let s = v as? String, !s.isEmpty, s != "null" else { return nil }
        return s
    }
    static func string(_ obj: Any) -> String {
        guard JSONSerialization.isValidJSONObject(obj), let d = try? JSONSerialization.data(withJSONObject: obj) else { return "{}" }
        return String(data: d, encoding: .utf8) ?? "{}"
    }
    static func parse(_ s: String) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(s.utf8))) as? [String: Any] ?? [:]
    }
}
