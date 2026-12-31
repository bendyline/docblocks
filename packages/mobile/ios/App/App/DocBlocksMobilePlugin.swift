import Foundation
import UIKit
import Capacitor
import WebKit
import UniformTypeIdentifiers
import UserNotifications

@objc(DocBlocksMobilePlugin)
public class DocBlocksMobilePlugin: CAPPlugin, CAPBridgedPlugin, UIDocumentPickerDelegate {
    public let identifier = "DocBlocksMobilePlugin"
    public let jsName = "DocBlocksMobile"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "bootstrap", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "request", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "openExternal", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "writeText", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "exportFile", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "printPage", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setKeepAwake", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setBadge", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "takeOpenRequests", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "pickFolder", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "forgetFolder", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "com.bendyline.docblocks.storage")
    private let pending = DispatchSemaphore(value: 32)
    private func submit(_ call: CAPPluginCall, _ action: @escaping () -> Void) {
        guard pending.wait(timeout: .now()) == .success else { call.reject("Device storage is busy. Try again."); return }
        queue.async { defer { self.pending.signal() }; action() }
    }
    private var storage: Storage?
    private var exportStaging: ExportStaging?
    private var exportCall: CAPPluginCall?
    private var exportToken: String?
    private var stagedPrint: StagedPagePrinter?
    private var registry: WorkspaceRegistry?
    private var folderCall: CAPPluginCall?
    private var startupError: Error?
    /// Shown in Files as iCloud Drive › DocBlocks; shared by every DocBlocks app on the account.
    private static let cloudContainer = "iCloud.com.bendyline.docblocks"
    private var cloudConnected = false
    private var deviceLabel = "On My iPhone"
    /// Says when iCloud Drive documents may have changed, so the page re-checks without waiting.
    private var changes: StorageChangeWatcher?
    public override func load() {
        deviceLabel = UIDevice.current.userInterfaceIdiom == .pad ? "On My iPad" : "On My iPhone"
        do {
            let documents = try FileManager.default.url(for: .documentDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            let root = documents.appendingPathComponent("Workspace", isDirectory: true)
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            storage = try Storage(roots: ["local": root])
            registry = try WorkspaceRegistry()
            for workspace in registry!.workspaces {
                if let url = workspace.url {
                    do { try storage?.register(workspace.id, root: url, cloud: Self.isCloud(url)) }
                    catch { /* Preserve unavailable folder metadata; other workspaces remain usable. */ }
                }
            }
            let caches = try FileManager.default.url(for: .cachesDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
            exportStaging = try ExportStaging(root: caches.appendingPathComponent("DocBlocksExports", isDirectory: true))
        } catch { startupError = error }
        changes = StorageChangeWatcher { [weak self] in self?.bridge?.triggerWindowJSEvent(eventName: "docblocksStorageChanged") }
        // The container lookup can block, so it runs on the storage queue; bootstrap waits behind it.
        queue.async {
            self.connectCloud()
            if self.cloudConnected { DispatchQueue.main.async { self.changes?.watchCloudDocuments() } }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(letScreenSleep), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(stopWatchingStorage), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(watchStorageAgain), name: UIApplication.willEnterForegroundNotification, object: nil)
    }
    @objc private func stopWatchingStorage() { changes?.suspend() }
    @objc private func watchStorageAgain() { changes?.resume() }
    /// Keeps the screen on while the page holds a screen wake lock (wake-lock.ts), so auto-lock does not cut long work short.
    @objc func setKeepAwake(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["on"], let on = call.getBool("on") else { call.reject("Invalid wake lock request."); return }
        DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on; call.resolve() }
    }
    /// The number on the app icon (notifications.ts). iOS shows it once the person allows notifications; asking is the page's to do.
    @objc func setBadge(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["count"], let count = call.getInt("count"), (0...9999).contains(count) else { call.reject("Invalid badge request."); return }
        UNUserNotificationCenter.current().setBadgeCount(count) { error in
            if error == nil { call.resolve() } else { call.reject("The app icon count could not be set.") }
        }
    }
    /// In the background the page has released its locks; a page that stopped responding must not keep the screen on when the app returns.
    @objc private func letScreenSleep() { UIApplication.shared.isIdleTimerDisabled = false }
    private func connectCloud() {
        guard let storage, FileManager.default.ubiquityIdentityToken != nil,
              let container = FileManager.default.url(forUbiquityContainerIdentifier: Self.cloudContainer) else { return }
        let root = container.appendingPathComponent("Documents", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            try storage.register("icloud", root: root, cloud: true); cloudConnected = true
        } catch { /* iCloud is listed only once it opens; device storage remains available. */ }
    }
    private static func isCloud(_ url: URL) -> Bool { (try? url.resourceValues(forKeys: [.isUbiquitousItemKey]))?.isUbiquitousItem == true }
    deinit { storage?.shutdown() }
    @objc func bootstrap(_ call: CAPPluginCall) {
        guard call.options.isEmpty, storage != nil, startupError == nil else { call.reject("Device storage could not be opened."); return }
        queue.async {
            // The first workspace is the default: iCloud Drive when signed in, otherwise this device.
            let cloud: [[String: Any]] = self.cloudConnected ? [["id": "icloud", "name": "iCloud Drive", "rootPath": "iCloud Drive / DocBlocks"]] : []
            call.resolve([
                "env": ["surface": "capacitor", "surfaceLabel": "iOS", "platform": "ios", "appVersion": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "2.6.2", "isDev": false],
                "workspaces": cloud + [["id": "local", "name": self.deviceLabel, "rootPath": self.deviceLabel + " / DocBlocks / Workspace"]] + (self.registry?.workspaces.map { $0.info } ?? []),
                "folderPicker": true,
                "capabilities": Storage.capabilities
            ])
        }
    }
    @objc func request(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["request"], let input = call.getObject("request"), let storage else { call.reject("Invalid storage request."); return }
        submit(call) { call.resolve(storage.request(input)) }
    }
    @objc func openExternal(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["url"], let value = call.getString("url"), value.utf16.count <= 8192,
              let url = URL(string: value), Self.isWebLink(url) || Self.isSupportEmail(url),
              url.absoluteString == value, !value.contains("\\"), value.unicodeScalars.allSatisfy({ $0.value > 32 && $0.value != 127 }) else { call.reject("Invalid external URL."); return }
        DispatchQueue.main.async { UIApplication.shared.open(url) { opened in if opened { call.resolve() } else { call.reject("The link could not be opened.") } } }
    }
    private static func isWebLink(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme) && url.host != nil && url.user == nil && url.password == nil
    }
    /// Mirrors parseSupportMailtoUrl: only support, prefilled with at most a subject and a body.
    private static func isSupportEmail(_ url: URL) -> Bool {
        guard url.scheme == "mailto", let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.path == "support@bendyline.com", parts.fragment == nil else { return false }
        let names = (parts.queryItems ?? []).map(\.name)
        return Set(names).isSubset(of: ["subject", "body"]) && Set(names).count == names.count
    }
    @objc func pickFolder(_ call: CAPPluginCall) {
        guard call.options.isEmpty else { call.reject("Invalid folder request."); return }
        DispatchQueue.main.async {
            guard self.folderCall == nil, self.exportCall == nil, let controller = self.bridge?.viewController else { call.reject("Close the current picker first."); return }
            self.folderCall = call
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.folder], asCopy: false)
            picker.delegate = self; controller.present(picker, animated: true)
        }
    }
    @objc func forgetFolder(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["workspaceId"], let id = call.getString("workspaceId"), UUID(uuidString: id) != nil else { call.reject("The device workspace cannot be removed."); return }
        DispatchQueue.main.async {
            do { try self.registry?.remove(id); self.storage?.unregister(id); call.resolve() }
            catch { call.reject("The workspace could not be removed.", nil, error) }
        }
    }
    @objc func takeOpenRequests(_ call: CAPPluginCall) {
        guard call.options.isEmpty, let storage else { call.reject("Invalid import request."); return }
        DispatchQueue.main.async {
            let urls = IncomingDocuments.pending; IncomingDocuments.pending = []
            self.submit(call) {
                do {
                    var requests: [[String: Any]] = []
                    for url in urls {
                        let scope = url.startAccessingSecurityScopedResource(); defer { if scope { url.stopAccessingSecurityScopedResource() } }
                        let path = try storage.importDocument(url)
                        requests.append(["kind": "workspace-file", "workspaceId": "local", "path": "/" + path])
                    }
                    call.resolve(["requests": requests])
                } catch { call.reject("The document could not be imported. The original file was not changed.", nil, error) }
            }
        }
    }
    @objc func exportFile(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["request"], let request = call.getObject("request") else { call.reject("Invalid export request."); return }
        DispatchQueue.main.async { self.performExport(call, request) }
    }
    private func performExport(_ call: CAPPluginCall, _ request: [String: Any]) {
        do {
            guard let staging = exportStaging, let op = request["op"] as? String else { throw StorageFailure("corrupt") }
            switch op {
            case "begin":
                guard Set(request.keys) == ["op", "filename", "byteLength"], let filename = request["filename"] as? String,
                      let size = request["byteLength"] as? NSNumber, CFGetTypeID(size) != CFBooleanGetTypeID(), size.doubleValue == Double(size.intValue) else { throw StorageFailure("corrupt") }
                call.resolve(["transferId": try staging.begin(filename: filename, size: size.intValue)])
            case "append":
                guard Set(request.keys) == ["op", "transferId", "offset", "data"], let id = request["transferId"] as? String, let offset = request["offset"] as? NSNumber,
                      CFGetTypeID(offset) != CFBooleanGetTypeID(), offset.doubleValue == Double(offset.intValue), let data = request["data"] as? String else { throw StorageFailure("corrupt") }
                try staging.append(id, offset: offset.intValue, base64: data); call.resolve()
            case "cancel":
                guard Set(request.keys) == ["op", "transferId"], let id = request["transferId"] as? String, id != exportToken else { throw StorageFailure("busy") }
                try staging.cancel(id); call.resolve()
            case "finish":
                guard Set(request.keys) == ["op", "transferId", "action"], let id = request["transferId"] as? String, let action = request["action"] as? String,
                      ["save", "share", "print"].contains(action), exportCall == nil, folderCall == nil, let controller = bridge?.viewController else { throw StorageFailure("busy") }
                let assets = (bridge as? CapacitorBridge)?.webViewAssetHandler
                guard action != "print" || assets != nil else { throw StorageFailure("corrupt") }
                let url = try staging.finish(id)
                exportCall = call; exportToken = id
                if action == "print", let assets {
                    // The staged page is the editor's text document, which it shows in a frame;
                    // WKWebView prints only a top-level page, so it loads in one of its own.
                    let printer = StagedPagePrinter(page: url, assets: assets); stagedPrint = printer
                    let release = { self.stagedPrint?.close(); self.stagedPrint = nil }
                    printer.load(in: controller.view) { formatter in
                        guard let formatter else { release(); self.failSheet("The document could not be printed."); return }
                        self.presentPrint(formatter, jobName: url.deletingPathExtension().lastPathComponent, from: controller, closed: release)
                    }
                } else if action == "save" {
                    let picker = UIDocumentPickerViewController(forExporting: [url], asCopy: true); picker.delegate = self
                    controller.present(picker, animated: true)
                } else {
                    let sheet = UIActivityViewController(activityItems: [url], applicationActivities: nil)
                    sheet.popoverPresentationController?.sourceView = controller.view
                    sheet.popoverPresentationController?.sourceRect = CGRect(x: controller.view.bounds.midX, y: controller.view.bounds.midY, width: 1, height: 1)
                    sheet.completionWithItemsHandler = { _, completed, _, error in
                        if let error { self.exportCall?.reject("Sharing failed.", nil, error); self.exportCall = nil; self.exportToken = nil }
                        else { self.finishExport(completed ? "shared" : "cancelled") }
                    }
                    controller.present(sheet, animated: true)
                }
            default: throw StorageFailure("corrupt")
            }
        } catch { call.reject("The export could not be completed.", nil, error) }
    }
    private func finishExport(_ outcome: String) {
        let call = exportCall; exportCall = nil; exportToken = nil
        call?.resolve(["outcome": outcome])
    }
    private func failSheet(_ message: String, _ error: Error? = nil) {
        let call = exportCall; exportCall = nil; exportToken = nil
        call?.reject(message, nil, error)
    }
    /// WKWebView ignores window.print(); the page's print() (print.ts) comes here instead.
    @objc func printPage(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["jobName"], let jobName = call.getString("jobName"), !jobName.isEmpty, jobName.utf16.count <= 255 else { call.reject("Invalid print request."); return }
        DispatchQueue.main.async {
            guard self.exportCall == nil, self.folderCall == nil, let webView = self.bridge?.webView, let controller = self.bridge?.viewController else { call.reject("Close the current dialog first."); return }
            self.exportCall = call
            // WebKit lays the page out under its print styles for the dialog.
            self.presentPrint(webView.viewPrintFormatter(), jobName: jobName, from: controller)
        }
    }
    /// The system print dialog for `formatter`; resolves the pending sheet call when it closes.
    private func presentPrint(_ formatter: UIPrintFormatter, jobName: String, from controller: UIViewController, closed: (() -> Void)? = nil) {
        let printer = UIPrintInteractionController.shared
        let info = UIPrintInfo(dictionary: nil)
        info.outputType = .general; info.jobName = jobName
        printer.printInfo = info
        printer.printFormatter = formatter
        let finished: UIPrintInteractionController.CompletionHandler = { _, completed, error in
            closed?()
            if let error { self.failSheet("Printing failed.", error) } else { self.finishExport(completed ? "printed" : "cancelled") }
        }
        let presented: Bool
        if UIDevice.current.userInterfaceIdiom == .pad, let view = controller.view {
            let anchor = CGRect(x: view.bounds.midX, y: view.safeAreaInsets.top, width: 1, height: 1)
            presented = printer.present(from: anchor, in: view, animated: true, completionHandler: finished)
        } else {
            presented = printer.present(animated: true, completionHandler: finished)
        }
        if !presented { closed?(); failSheet("The print dialog could not be opened.") }
    }
    public func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if let call = folderCall { folderCall = nil; call.resolve(["workspace": NSNull()]) }
        else { finishExport("cancelled") }
    }
    public func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if let call = folderCall {
            folderCall = nil
            do {
                guard let url = urls.first, let registry else { throw StorageFailure("permission-denied") }
                let workspace = try registry.add(url); try storage?.register(workspace.id, root: url, cloud: Self.isCloud(url))
                call.resolve(["workspace": workspace.info])
            } catch { call.reject("The folder could not be opened.", nil, error) }
        } else { finishExport(urls.isEmpty ? "cancelled" : "saved") }
    }
    @objc func writeText(_ call: CAPPluginCall) {
        guard Set(call.options.keys) == ["text"], let text = call.getString("text"), text.utf16.count <= 20 * 1024 * 1024 else { call.reject("Invalid clipboard text."); return }
        DispatchQueue.main.async { UIPasteboard.general.string = text; call.resolve() }
    }
}

class DocBlocksViewController: CAPBridgeViewController {
    private var boundary: PackagedEditorBoundary?
    private var restingScroll: NSKeyValueObservation?
    override func capacitorDidLoad() {
        guard let implementation = bridge as? CapacitorBridge else { return }
        let original = implementation.webViewDelegationHandler
        let boundary = PackagedEditorBoundary(original: original)
        self.boundary = boundary
        original.contentController.removeScriptMessageHandler(forName: "bridge")
        original.contentController.add(boundary, name: "bridge")
        webView?.navigationDelegate = boundary
        // The shell paints its own chrome under the status bar and home indicator;
        // iOS 26's scroll edge effects would dim it into a gradient with a divider.
        if #available(iOS 26.0, *), let scrollView = webView?.scrollView {
            scrollView.topEdgeEffect.isHidden = true
            scrollView.bottomEdgeEffect.isHidden = true
        }
        if let scrollView = webView?.scrollView { restingScroll = Self.holdAtRest(scrollView) }
        bridge?.registerPluginInstance(DocBlocksMobilePlugin())
    }

    /// The shell is one screen-sized page whose panes scroll themselves, so the web
    /// view's own scroll view has nothing to reveal. While the keyboard is up, though,
    /// WebKit lengthens it by the keyboard's height, and a drag that runs past the end
    /// of the editor, or WebKit revealing the caret, slides the whole app up and its
    /// top bars off the screen. Hold it at rest, except while the page is pinch-zoomed,
    /// when panning is the only way to reach the rest of it. The shell keeps the caret
    /// above the keyboard itself (useKeyboardInset).
    private static func holdAtRest(_ scrollView: UIScrollView) -> NSKeyValueObservation {
        scrollView.observe(\.contentOffset) { scrollView, _ in
            guard scrollView.zoomScale <= scrollView.minimumZoomScale * 1.001 else { return }
            let inset = scrollView.adjustedContentInset
            let rest = CGPoint(x: -inset.left, y: -inset.top)
            if scrollView.contentOffset != rest { scrollView.contentOffset = rest }
        }
    }
}

private final class PackagedEditorBoundary: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    let original: WebViewDelegationHandler
    init(original: WebViewDelegationHandler) { self.original = original }
    private func packaged(_ url: URL?) -> Bool {
        guard let url else { return false }
        return url.scheme == "capacitor" && url.host == "localhost" && url.port == nil && ["", "/", "/index.html"].contains(url.path)
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.protocol == "capacitor", message.frameInfo.securityOrigin.host == "localhost", packaged(message.frameInfo.request.url) else { return }
        guard let body = message.body as? [String: Any], ["message", "js.error"].contains(body["type"] as? String ?? "") else { return }
        original.userContentController(controller, didReceive: message)
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if action.targetFrame?.isMainFrame != false { decisionHandler(packaged(action.request.url) ? .allow : .cancel) }
        else { decisionHandler(["about", "blob"].contains(action.request.url?.scheme ?? "") ? .allow : .cancel) }
    }
    override func responds(to selector: Selector!) -> Bool { super.responds(to: selector) || original.responds(to: selector) }
    override func forwardingTarget(for selector: Selector!) -> Any? { original.responds(to: selector) ? original : super.forwardingTarget(for: selector) }
}

/// Loads a staged page in a hidden web view of its own, for printing. JavaScript is off,
/// nothing persists, and the app's own files (fonts, icons) load as the editor's frame loaded
/// them, through Capacitor's asset handler.
private final class StagedPagePrinter: NSObject, WKNavigationDelegate, WKURLSchemeHandler {
    private static let address = URL(string: "capacitor://localhost/__docblocks-print.html")!
    private let page: URL
    private let assets: WKURLSchemeHandler
    private var webView: WKWebView?
    private var loaded: ((UIPrintFormatter?) -> Void)?
    init(page: URL, assets: WKURLSchemeHandler) { self.page = page; self.assets = assets }
    func load(in host: UIView, _ loaded: @escaping (UIPrintFormatter?) -> Void) {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = false
        configuration.setURLSchemeHandler(self, forURLScheme: "capacitor")
        let view = WKWebView(frame: host.bounds, configuration: configuration)
        // In the window, so WebKit loads and lays it out; hidden, so it is never seen.
        view.isHidden = true; view.isUserInteractionEnabled = false
        view.navigationDelegate = self
        host.addSubview(view)
        webView = view; self.loaded = loaded
        view.load(URLRequest(url: Self.address))
    }
    func close() {
        webView?.stopLoading(); webView?.navigationDelegate = nil; webView?.removeFromSuperview(); webView = nil
        finish(nil)
    }
    private func finish(_ formatter: UIPrintFormatter?) {
        guard let loaded else { return }
        self.loaded = nil; loaded(formatter)
    }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard task.request.url == Self.address else { assets.webView(webView, start: task); return }
        do {
            let data = try Data(contentsOf: page, options: .mappedIfSafe)
            task.didReceive(HTTPURLResponse(url: Self.address, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "text/html; charset=utf-8"])!)
            task.didReceive(data); task.didFinish()
        } catch { task.didFailWithError(error) }
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        if task.request.url != Self.address { assets.webView(webView, stop: task) }
    }
    /// The staged page only; its links and frames never navigate anywhere.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url == Self.address || action.request.url?.scheme == "about" ? .allow : .cancel)
    }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { finish(webView.viewPrintFormatter()) }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(nil) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(nil) }
}

enum IncomingDocuments {
    static var pending: [URL] = []
    static func receive(_ urls: [URL]) {
        for url in urls where pending.count < 8 && url.isFileURL && ["md", "markdown"].contains(url.pathExtension.lowercased()) { pending.append(url) }
    }
}
