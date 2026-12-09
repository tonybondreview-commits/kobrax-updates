import Foundation
import Network
import Security

/// Client MQTT minimale (3.1.1, QoS 0/1 in ricezione) verso il broker cloud di Anycubic.
/// Traduzione di CloudMqtt.kt: TLS mutuo con il certificato client di Anycubic Slicer Next.
final class CloudMqtt {
    private static let host = "mqtt-universe.anycubic.com"
    private static let port: UInt16 = 8883
    private static let prefix = "anycubic/anycubicCloud/v1"

    private let cloud: AnycubicCloud
    private let onMessage: (String, String) -> Void
    private let onStatus: (Bool, String?) -> Void
    private let queue = DispatchQueue(label: "kobra.mqtt")

    private var running = false
    private var conn: NWConnection?
    private var buffer = Data()
    private var pingTimer: DispatchSourceTimer?
    private var retryDelay: TimeInterval = 3
    private var machineType = ""
    private var printerKey = ""

    init(cloud: AnycubicCloud, onMessage: @escaping (String, String) -> Void, onStatus: @escaping (Bool, String?) -> Void) {
        self.cloud = cloud; self.onMessage = onMessage; self.onStatus = onStatus
    }

    // MARK: certificati
    private static func resource(_ name: String, _ ext: String) -> Data? {
        guard let u = Bundle.main.url(forResource: name, withExtension: ext) else { return nil }
        return try? Data(contentsOf: u)
    }

    private static let caCert: SecCertificate? = {
        guard let d = resource("anycubic-ca", "der") else { return nil }
        return SecCertificateCreateWithData(nil, d as CFData)
    }()

    /// Certificato client caricato dall'utente nell'app (Impostazioni › Tempo reale).
    static var userCertURL: URL {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
        return d.appendingPathComponent("anycubic-client.p12")
    }

    static func identity(from d: Data) -> SecIdentity? {
        for pass in ["kobrax", ""] {
            var items: CFArray?
            let st = SecPKCS12Import(d as CFData, [kSecImportExportPassphrase as String: pass] as CFDictionary, &items)
            if st == errSecSuccess, let arr = items as? [[String: Any]], let first = arr.first,
               let idRef = first[kSecImportItemIdentity as String] {
                return (idRef as! SecIdentity)
            }
        }
        return nil
    }

    static func loadIdentity() -> SecIdentity? {
        if let d = try? Data(contentsOf: userCertURL), let i = identity(from: d) { return i }
        if let d = resource("anycubic-client", "p12") { return identity(from: d) }
        return nil
    }

    static var hasCertificate: Bool { loadIdentity() != nil }

    /// Password MQTT: token di sessione cifrato RSA PKCS#1 v1.5 con la chiave pubblica della CA, in base64.
    private static func mqttPassword(_ userToken: String) throws -> String {
        guard let ca = caCert, let key = SecCertificateCopyKey(ca) else { throw AnycubicCloud.CloudError(message: "Certificato Anycubic mancante") }
        var err: Unmanaged<CFError>?
        guard let enc = SecKeyCreateEncryptedData(key, .rsaEncryptionPKCS1, Data(userToken.utf8) as CFData, &err) as Data? else {
            throw AnycubicCloud.CloudError(message: "Cifratura password MQTT non riuscita")
        }
        return enc.base64EncodedString()
    }

    private func tlsParameters() throws -> NWParameters {
        guard let ident = Self.loadIdentity(), let secIdent = sec_identity_create(ident) else {
            throw AnycubicCloud.CloudError(message: "Tempo reale non attivo: carica il certificato in Impostazioni")
        }
        let tls = NWProtocolTLS.Options()
        let opts = tls.securityProtocolOptions
        sec_protocol_options_set_local_identity(opts, secIdent)
        sec_protocol_options_set_min_tls_protocol_version(opts, .TLSv12)
        // Fiducia: la catena del broker deve risalire alla CA di Anycubic (pinning), come nell'app Android.
        sec_protocol_options_set_verify_block(opts, { _, secTrust, complete in
            let trust = sec_trust_copy_ref(secTrust).takeRetainedValue()
            guard let ca = Self.caCert else { complete(false); return }
            SecTrustSetAnchorCertificates(trust, [ca] as CFArray)
            SecTrustSetAnchorCertificatesOnly(trust, true)
            SecTrustSetPolicies(trust, SecPolicyCreateBasicX509())
            var e: CFError?
            if SecTrustEvaluateWithError(trust, &e) { complete(true); return }
            // ripiego: il certificato del broker deve almeno essere emesso dalla CA di Anycubic
            let leaf = (SecTrustCopyCertificateChain(trust) as? [SecCertificate])?.first
            let issuerOk: Bool = {
                guard let leaf = leaf, let li = SecCertificateCopyNormalizedIssuerSequence(leaf) as Data?,
                      let cs = SecCertificateCopyNormalizedSubjectSequence(ca) as Data? else { return false }
                return li == cs
            }()
            complete(issuerOk)
        }, queue)
        let params = NWParameters(tls: tls, tcp: NWProtocolTCP.Options())
        return params
    }

    // MARK: pacchetti MQTT
    private static func str(_ s: String) -> Data {
        let b = Data(s.utf8)
        return Data([UInt8(b.count >> 8), UInt8(b.count & 0xFF)]) + b
    }
    private static func packet(_ type: UInt8, _ body: Data) -> Data {
        var out = Data([type])
        var len = body.count
        repeat {
            var d = UInt8(len % 128); len /= 128
            if len > 0 { d |= 0x80 }
            out.append(d)
        } while len > 0
        out.append(body)
        return out
    }
    private func send(_ data: Data) {
        conn?.send(content: data, completion: .contentProcessed { _ in })
    }

    // MARK: connessione
    private var refused = 0

    func connect(machineType: String, printerKey: String) {
        queue.async {
            self.machineType = machineType; self.printerKey = printerKey
            if self.running { return }
            self.running = true
            self.retryDelay = 3
            self.session()
        }
    }

    /// Riparte da capo (per esempio dopo aver caricato il certificato).
    func restart(machineType: String, printerKey: String) {
        queue.async {
            self.running = false
            self.closeConn()
            self.running = true
            self.machineType = machineType; self.printerKey = printerKey
            self.retryDelay = 3; self.refused = 0
            self.session()
        }
    }

    func disconnect() {
        queue.async {
            self.running = false
            if self.conn != nil { self.send(Data([0xE0, 0])) }
            self.closeConn()
        }
    }

    private func closeConn() {
        pingTimer?.cancel(); pingTimer = nil
        conn?.cancel(); conn = nil
        buffer.removeAll()
    }

    private func scheduleRetry(_ msg: String?) {
        closeConn()
        guard running else { return }
        onStatus(false, msg)
        let d = retryDelay
        retryDelay = min(retryDelay * 2, 60)
        queue.asyncAfter(deadline: .now() + d) { [weak self] in
            guard let self = self, self.running, self.conn == nil else { return }
            self.session()
        }
    }

    private func session() {
        if !Self.hasCertificate { running = false; onStatus(false, nil); return }
        do {
            guard let userToken = cloud.userToken else { throw AnycubicCloud.CloudError(message: "Sessione cloud assente") }
            guard let idString = cloud.email ?? cloud.mobile else { throw AnycubicCloud.CloudError(message: "Account senza email") }
            let clientId = AnycubicCloud.md5(idString + "pcf")
            let pass = try Self.mqttPassword(userToken)
            let sig = AnycubicCloud.md5(clientId + pass + clientId)
            let user = "user|pcf|\(cloud.identifier)|\(sig)"

            let c = NWConnection(host: NWEndpoint.Host(Self.host), port: NWEndpoint.Port(rawValue: Self.port)!, using: try tlsParameters())
            conn = c
            c.stateUpdateHandler = { [weak self, weak c] st in
                guard let self = self, let c = c, c === self.conn else { return }
                switch st {
                case .ready:
                    var body = Self.str("MQTT")
                    body.append(contentsOf: [4, 0xC2, 0, 60])
                    body += Self.str(clientId) + Self.str(user) + Self.str(pass)
                    self.send(Self.packet(0x10, body))
                    self.receive(c)
                case .failed(let e):
                    self.scheduleRetry(e.localizedDescription)
                case .waiting(let e):
                    self.scheduleRetry(e.localizedDescription)
                default: break
                }
            }
            c.start(queue: queue)
        } catch {
            scheduleRetry(error.localizedDescription)
        }
    }

    private func receive(_ c: NWConnection) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { [weak self, weak c] data, _, done, err in
            guard let self = self, let c = c, c === self.conn else { return }
            if let d = data, !d.isEmpty { self.buffer.append(d); self.parse() }
            if let e = err { self.scheduleRetry(e.localizedDescription); return }
            if done { self.scheduleRetry("Connessione chiusa"); return }
            if self.conn === c { self.receive(c) }
        }
    }

    private func parse() {
        while true {
            let b = [UInt8](buffer)
            guard b.count >= 2 else { return }
            var mult = 1, len = 0, i = 1
            while true {
                guard i < b.count else { return }
                let x = Int(b[i]); i += 1
                len += (x & 127) * mult; mult *= 128
                if x & 128 == 0 { break }
                if i > 4 { scheduleRetry("Pacchetto MQTT non valido"); return }
            }
            guard b.count >= i + len else { return }
            let header = b[0]
            let body = Array(b[i..<(i + len)])
            buffer.removeFirst(i + len)
            handle(header, body)
        }
    }

    private func handle(_ header: UInt8, _ body: [UInt8]) {
        switch header & 0xF0 {
        case 0x20:
            if body.count < 2 || body[1] != 0 {
                // rifiutato (di solito la sessione del cloud è cambiata): ricontrollo il login e riprovo, al massimo qualche volta
                let code = body.count > 1 ? Int(body[1]) : -1
                refused += 1
                if refused > 5 {
                    running = false
                    onStatus(false, "Tempo reale non disponibile (accesso rifiutato, codice \(code)): i dati arrivano comunque ogni pochi secondi")
                    closeConn()
                    return
                }
                try? cloud.ensureAuth()
                retryDelay = max(retryDelay, 15)
                scheduleRetry(refused > 1 ? "Riconnessione al tempo reale…" : nil)
                return
            }
            retryDelay = 3; refused = 0
            let topics = ["\(Self.prefix)/printer/app/\(machineType)/\(printerKey)/#",
                          "\(Self.prefix)/+/public/\(machineType)/\(printerKey)/#"]
            var sub = Data([0, 1])
            for t in topics { sub += Self.str(t); sub.append(0) }
            send(Self.packet(0x82, sub))
            onStatus(true, nil)
            let t = DispatchSource.makeTimerSource(queue: queue)
            t.schedule(deadline: .now() + 30, repeating: 30)
            t.setEventHandler { [weak self] in self?.send(Data([0xC0, 0])) }
            t.resume()
            pingTimer = t
        case 0x30:
            guard body.count >= 2 else { return }
            let tl = Int(body[0]) << 8 | Int(body[1])
            guard body.count >= 2 + tl else { return }
            let topic = String(decoding: body[2..<(2 + tl)], as: UTF8.self)
            let qos = (header >> 1) & 3
            let start = 2 + tl + (qos > 0 ? 2 : 0)
            guard body.count >= start else { return }
            let payload = String(decoding: body[start...], as: UTF8.self)
            if qos == 1 { send(Data([0x40, 2, body[2 + tl], body[3 + tl]])) }
            onMessage(topic, payload)
        default: break
        }
    }
}
