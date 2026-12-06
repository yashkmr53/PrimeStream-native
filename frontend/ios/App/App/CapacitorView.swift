import SwiftUI
import UIKit
import Capacitor
import Network

public final class ImmersiveState: ObservableObject {
    public static let shared = ImmersiveState()
    @Published public var isImmersive: Bool = false
    @Published public var lockLandscape: Bool = false
    private init() {}
}

public final class PrimeStreamBridgeViewController: CAPBridgeViewController {
    override public func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(ImmersiveModePlugin())
        bridge?.registerPluginInstance(LocalStreamProxyPlugin())
    }

    override public var prefersStatusBarHidden: Bool {
        ImmersiveState.shared.isImmersive || super.prefersStatusBarHidden
    }

    override public var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        if ImmersiveState.shared.lockLandscape && UIDevice.current.userInterfaceIdiom == .phone {
            return .landscape
        }
        return super.supportedInterfaceOrientations
    }
}

@objc(ImmersiveModePlugin)
public final class ImmersiveModePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ImmersiveModePlugin"
    public let jsName = "ImmersiveMode"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setImmersive", returnType: CAPPluginReturnPromise)
    ]

    @objc func setImmersive(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let landscape = call.getBool("landscape") ?? false

        DispatchQueue.main.async {
            let isPhone = UIDevice.current.userInterfaceIdiom == .phone
            ImmersiveState.shared.isImmersive = enabled
            ImmersiveState.shared.lockLandscape = enabled && landscape && isPhone

            if let capVC = self.bridge?.viewController as? CAPBridgeViewController {
                capVC.setStatusBarVisible(!enabled)
                capVC.setNeedsStatusBarAppearanceUpdate()
                capVC.setNeedsUpdateOfHomeIndicatorAutoHidden()
                if isPhone {
                    capVC.setNeedsUpdateOfSupportedInterfaceOrientations()
                    if #available(iOS 16.0, *), let windowScene = capVC.view.window?.windowScene {
                        let mask: UIInterfaceOrientationMask = (enabled && landscape) ? .landscape : .allButUpsideDown
                        windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
                    }
                }
            }
            call.resolve()
        }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        PrimeStreamBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}

@objc(LocalStreamProxyPlugin)
public final class LocalStreamProxyPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "LocalStreamProxyPlugin"
    public let jsName = "LocalStreamProxy"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "getProxyPort", returnType: CAPPluginReturnPromise)
    ]

    private var listener: NWListener?
    private var port: UInt16 = 0
    private let queue = DispatchQueue(label: "com.primestream.localproxy", attributes: .concurrent)
    private lazy var urlSession: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 20
        config.timeoutIntervalForResource = 300
        return URLSession(configuration: config)
    }()

    override public func load() {
        super.load()
        startProxyIfNeeded()
    }

    deinit {
        listener?.cancel()
    }

    @objc func getProxyPort(_ call: CAPPluginCall) {
        startProxyIfNeeded()
        if port > 0 {
            call.resolve(["port": Int(port)])
            return
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 0.15) { [weak self] in
            guard let self else {
                call.reject("Proxy unavailable")
                return
            }
            if self.port > 0 {
                call.resolve(["port": Int(self.port)])
            } else {
                call.reject("Proxy failed to bind")
            }
        }
    }

    private func startProxyIfNeeded() {
        if listener != nil, port > 0 { return }
        do {
            let params = NWParameters.tcp
            params.allowLocalEndpointReuse = true
            let newListener = try NWListener(using: params, on: .any)
            newListener.stateUpdateHandler = { [weak self] state in
                if case .ready = state, let assigned = newListener.port?.rawValue {
                    self?.port = assigned
                }
            }
            newListener.newConnectionHandler = { [weak self] conn in
                self?.handleConnection(conn)
            }
            newListener.start(queue: queue)
            listener = newListener
        } catch {
            // Ignore bind failures; JS side will fall back to native player
        }
    }

    private func handleConnection(_ conn: NWConnection) {
        conn.start(queue: queue)
        receiveHttpRequest(conn, accumulated: Data())
    }

    private func receiveHttpRequest(_ conn: NWConnection, accumulated: Data) {
        conn.receive(minimumIncompleteLength: 1, maximumLength: 16384) { [weak self] data, _, isComplete, error in
            guard let self else {
                conn.cancel()
                return
            }
            var buffer = accumulated
            if let data { buffer.append(data) }

            if let headerEnd = buffer.range(of: Data("\r\n\r\n".utf8)) {
                let headerData = buffer[..<headerEnd.lowerBound]
                guard let headerText = String(data: headerData, encoding: .utf8) else {
                    self.sendError(conn, status: 400, message: "Bad Request")
                    return
                }
                self.processRequest(conn, headerText: headerText)
                return
            }

            if isComplete || error != nil || buffer.count > 65536 {
                conn.cancel()
                return
            }
            self.receiveHttpRequest(conn, accumulated: buffer)
        }
    }

    private func processRequest(_ conn: NWConnection, headerText: String) {
        let lines = headerText.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else {
            sendError(conn, status: 400, message: "Bad Request")
            return
        }
        let parts = requestLine.split(separator: " ", maxSplits: 2)
        guard parts.count >= 2 else {
            sendError(conn, status: 400, message: "Bad Request")
            return
        }
        let method = String(parts[0]).uppercased()
        let rawTarget = String(parts[1])

        if method == "OPTIONS" {
            let cors = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: *\r\nConnection: close\r\n\r\n"
            conn.send(content: Data(cors.utf8), completion: .contentProcessed { _ in conn.cancel() })
            return
        }
        guard method == "GET" || method == "HEAD" else {
            sendError(conn, status: 405, message: "Method Not Allowed")
            return
        }

        guard let comps = URLComponents(string: "http://127.0.0.1\(rawTarget)"),
              comps.path == "/proxy",
              let targetUrlStr = comps.queryItems?.first(where: { $0.name == "url" })?.value,
              let targetUrl = URL(string: targetUrlStr) else {
            sendError(conn, status: 400, message: "Missing url")
            return
        }

        var upstreamReq = URLRequest(url: targetUrl)
        upstreamReq.httpMethod = method

        if let headersJson = comps.queryItems?.first(where: { $0.name == "headers" })?.value,
           let jsonData = headersJson.data(using: .utf8),
           let dict = try? JSONSerialization.jsonObject(with: jsonData) as? [String: Any] {
            for (k, v) in dict {
                if let str = v as? String, !str.isEmpty {
                    upstreamReq.setValue(str, forHTTPHeaderField: k)
                }
            }
        }

        for line in lines.dropFirst() {
            if let colon = line.firstIndex(of: ":") {
                let name = line[..<colon].trimmingCharacters(in: .whitespaces)
                let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                if name.caseInsensitiveCompare("Range") == .orderedSame {
                    upstreamReq.setValue(val, forHTTPHeaderField: "Range")
                }
            }
        }

        let delegate = ProxyStreamDelegate(conn: conn, isHead: method == "HEAD")
        let session = URLSession(configuration: urlSession.configuration, delegate: delegate, delegateQueue: nil)
        let task = session.dataTask(with: upstreamReq)
        conn.stateUpdateHandler = { state in
            if case .cancelled = state { task.cancel() }
            if case .failed = state { task.cancel() }
        }
        task.resume()
    }

    private func sendError(_ conn: NWConnection, status: Int, message: String) {
        let body = Data(message.utf8)
        let head = "HTTP/1.1 \(status) \(message)\r\nContent-Length: \(body.count)\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
        var payload = Data(head.utf8)
        payload.append(body)
        conn.send(content: payload, completion: .contentProcessed { _ in conn.cancel() })
    }
}

private final class ProxyStreamDelegate: NSObject, URLSessionDataDelegate {
    private let conn: NWConnection
    private let isHead: Bool
    private var sentHeaders = false

    init(conn: NWConnection, isHead: Bool) {
        self.conn = conn
        self.isHead = isHead
    }

    func urlSession(
        _ session: URLSession,
        dataTask: URLSessionDataTask,
        didReceive response: URLResponse,
        completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
        guard let http = response as? HTTPURLResponse else {
            completionHandler(.cancel)
            conn.cancel()
            session.finishTasksAndInvalidate()
            return
        }
        let status = http.statusCode
        let statusText = HTTPURLResponse.localizedString(forStatusCode: status).capitalized
        var headerStr = "HTTP/1.1 \(status) \(statusText)\r\n"
        headerStr += "Access-Control-Allow-Origin: *\r\n"
        headerStr += "Access-Control-Expose-Headers: *\r\n"
        headerStr += "Connection: close\r\n"

        let forwardKeys = ["Content-Type", "Content-Length", "Content-Range", "Accept-Ranges"]
        for key in forwardKeys {
            if let val = http.value(forHTTPHeaderField: key) {
                headerStr += "\(key): \(val)\r\n"
            }
        }
        if http.value(forHTTPHeaderField: "Accept-Ranges") == nil {
            headerStr += "Accept-Ranges: bytes\r\n"
        }
        headerStr += "\r\n"
        sentHeaders = true
        conn.send(content: Data(headerStr.utf8), completion: .contentProcessed { [weak self] err in
            if err != nil {
                dataTask.cancel()
                self?.conn.cancel()
                session.finishTasksAndInvalidate()
            }
        })
        completionHandler(isHead ? .cancel : .allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard !data.isEmpty else { return }
        conn.send(content: data, completion: .contentProcessed { [weak self] err in
            if err != nil {
                dataTask.cancel()
                self?.conn.cancel()
                session.finishTasksAndInvalidate()
            }
        })
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if !sentHeaders, error != nil {
            let head = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n"
            conn.send(content: Data(head.utf8), completion: .contentProcessed { _ in
                self.conn.cancel()
            })
        } else {
            conn.send(content: Data(), contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in
                self.conn.cancel()
            })
        }
        session.finishTasksAndInvalidate()
    }
}
