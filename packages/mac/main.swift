import AppKit
import Security
import WebKit

/// A native window around the local Hive host. The host runs only while the app is open.
final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
  private let host = Process()
  private let lifeline = Pipe()
  private var window: NSWindow!
  private var web: WKWebView!
  private var link: URL?
  private var quitting = false

  func applicationDidFinishLaunching(_: Notification) {
    NSApp.mainMenu = menu()
    // HIVE_HOME runs a separate copy for testing, away from the user's own plans.
    let test = ProcessInfo.processInfo.environment["HIVE_HOME"]
    let config = WKWebViewConfiguration()
    if test != nil { config.websiteDataStore = .nonPersistent() }
    config.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "hive")
    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    window = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 1340, height: 900),
      styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
    window.title = "Nido"
    window.contentView = web
    window.minSize = NSSize(width: 900, height: 600)
    window.isReleasedWhenClosed = false
    window.center()
    if test == nil { window.setFrameAutosaveName("main") }
    window.makeKeyAndOrderFront(nil)
    NSApp.activate()
    let home = test.map { URL(fileURLWithPath: $0) }
      ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appending(path: "Hive")
    start(home: home, port: test == nil ? "47615" : "0")
  }

  private func keyQuery(_ id: String, _ endpoint: String) -> [String: Any] {
    [kSecClass as String: kSecClassGenericPassword,
     kSecAttrService as String: "Hive.Provider", kSecAttrAccount as String: id + "@" + endpoint]
  }

  private func replySecret(_ raw: Data) {
    guard ProcessInfo.processInfo.environment["HIVE_HOME"] == nil,
          let req = try? JSONDecoder().decode([String:String].self, from: raw),
          let id = req["id"], let endpoint = req["endpoint"], let rid = req["requestId"] else { return }
    var query = keyQuery(id, endpoint)
    query[kSecReturnData as String] = true
    var item: CFTypeRef?
    let ok = SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess
    let value = ok ? String(data: item as? Data ?? Data(), encoding: .utf8) ?? "" : ""
    if var data = try? JSONEncoder().encode(["requestId":rid,"value":value]) {
      data.append(10)
      try? lifeline.fileHandleForWriting.write(contentsOf: data)
    }
  }

  // Whether a key exists for this provider. kSecReturnData stays false, so the value is never read.
  private func replyCredentialStatus(_ raw: Data) {
    guard ProcessInfo.processInfo.environment["HIVE_HOME"] == nil,
          let req = try? JSONDecoder().decode([String:String].self, from: raw),
          let id = req["id"], let endpoint = req["endpoint"], let rid = req["requestId"] else { return }
    var query = keyQuery(id, endpoint)
    query[kSecReturnData as String] = false
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    let status = SecItemCopyMatching(query as CFDictionary, nil)
    let value = status == errSecSuccess ? "saved" : status == errSecItemNotFound ? "missing" : "unavailable"
    if var data = try? JSONEncoder().encode(["requestId":rid,"value":value]) {
      data.append(10)
      try? lifeline.fileHandleForWriting.write(contentsOf: data)
    }
  }

  private func start(home: URL, port: String) {
    let resources = Bundle.main.resourceURL!
    let logs = home.appending(path: "host.log")
    let output = Pipe()
    host.executableURL = Bundle.main.bundleURL.appending(path: "Contents/MacOS/node")
    host.arguments = [resources.appending(path: "app/daemon/main.js").path, "--home", home.path, port]
    host.standardInput = lifeline
    host.standardOutput = output
    host.terminationHandler = { _ in DispatchQueue.main.async { self.ended(logs) } }
    var text = ""
    output.fileHandleForReading.readabilityHandler = { handle in
      let data = handle.availableData
      if data.isEmpty { handle.readabilityHandler = nil }
      text += String(decoding: data, as: UTF8.self)
      while let newline = text.firstIndex(of: "\n") {
        let line = String(text[..<newline])
        text.removeSubrange(...newline)
        if line.hasPrefix("HIVE_SECRET ") {
          let raw = Data(line.dropFirst(12).utf8)
          DispatchQueue.main.async { self.replySecret(raw) }
          continue
        }
        if line.hasPrefix("HIVE_CREDENTIAL_STATUS ") {
          let raw = Data(line.dropFirst(23).utf8)
          DispatchQueue.main.async { self.replyCredentialStatus(raw) }
          continue
        }
        guard line.hasPrefix("http://") else { continue }
        DispatchQueue.main.async {
        self.link = URL(string: line)
          self.web.load(URLRequest(url: self.link!))
        }
      }
    }
    do {
      try FileManager.default.createDirectory(
        at: home, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      FileManager.default.createFile(atPath: logs.path, contents: nil, attributes: [.posixPermissions: 0o600])
      host.standardError = try FileHandle(forWritingTo: logs)
      try host.run()
    } catch { ended(logs) }
  }

  private func ended(_ logs: URL) {
    if quitting { return NSApp.reply(toApplicationShouldTerminate: true) }
    quitting = true
    let alert = NSAlert()
    alert.messageText = "Nido 本机服务已停止"
    alert.informativeText = "计划已保存在本机，请重新打开 Nido。日志：\(logs.path)"
    alert.runModal()
    NSApp.terminate(nil)
  }

  // Let the host end running model calls and record them before the app goes away.
  func applicationShouldTerminate(_: NSApplication) -> NSApplication.TerminateReply {
    quitting = true
    guard host.isRunning else { return .terminateNow }
    try? lifeline.fileHandleForWriting.close()
    DispatchQueue.main.asyncAfter(deadline: .now() + 5) { if self.host.isRunning { kill(self.host.processIdentifier, SIGKILL) } }
    return .terminateLater
  }

  func applicationShouldTerminateAfterLastWindowClosed(_: NSApplication) -> Bool { true }

  // Only the board opens here. Web links go to the user's browser.
  func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
    guard let url = action.request.url else { return .cancel }
    if url.host() == link?.host() && url.port == link?.port { return .allow }
    if ["http", "https"].contains(url.scheme) { NSWorkspace.shared.open(url) }
    return .cancel
  }

  // The page keeps its access token only in the window, so restore it when the page restarts.
  func webViewWebContentProcessDidTerminate(_ web: WKWebView) {
    if let link { web.load(URLRequest(url: link)) }
  }

  func webView(
    _: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame _: WKFrameInfo
  ) async -> [URL]? {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    return await panel.beginSheetModal(for: window) == .OK ? panel.urls : nil
  }

  // What a web page cannot do itself: name a folder on this Mac, and save a result where the user wants it.
  func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
    let origin = message.frameInfo.securityOrigin
    guard message.frameInfo.isMainFrame, origin.host == link?.host(), origin.port == link?.port,
      let request = message.body as? [String: String]
    else { return (nil, "不支持的请求") }
    switch request["type"] {
    case "credential":
      guard ProcessInfo.processInfo.environment["HIVE_HOME"] == nil,
            let id = request["id"], let endpoint = request["endpoint"],
            URL(string: endpoint)?.scheme == "https" else { return (nil, "隔离模式不保存凭据") }
      let alert = NSAlert()
      alert.messageText = "保存到钥匙串"
      alert.informativeText = endpoint
      let field = NSSecureTextField(frame: NSRect(x: 0,y: 0,width: 340,height: 26))
      alert.accessoryView = field
      alert.window.initialFirstResponder = field
      alert.addButton(withTitle: "保存")
      alert.addButton(withTitle: "取消")
      guard alert.runModal() == .alertFirstButtonReturn, !field.stringValue.isEmpty else { return (nil,"已取消") }
      var query = keyQuery(id,endpoint)
      let attrs = [kSecValueData as String: Data(field.stringValue.utf8)]
      field.stringValue = ""
      var result = SecItemUpdate(query as CFDictionary, attrs as CFDictionary)
      if result == errSecItemNotFound {
        query.merge(attrs) { _, new in new }
        result = SecItemAdd(query as CFDictionary,nil)
      }
      return result == errSecSuccess ? (true,nil) : (nil,"钥匙串保存失败")
    case "folder":
      let panel = NSOpenPanel()
      panel.canChooseDirectories = true
      panel.canChooseFiles = false
      panel.prompt = "选择"
      panel.message = "选择要给 AI 参考的文件夹。Nido 只读取，不会修改。"
      return (await panel.beginSheetModal(for: window) == .OK ? panel.url?.path : nil, nil)
    case "save":
      let panel = NSSavePanel()
      panel.nameFieldStringValue = request["name"] ?? "成果.md"
      guard await panel.beginSheetModal(for: window) == .OK, let url = panel.url else { return (false, nil) }
      do {
        try (request["text"] ?? "").write(to: url, atomically: true, encoding: .utf8)
        return (true, nil)
      } catch { return (nil, "保存失败：\(error.localizedDescription)") }
    default: return (nil, "不支持的请求")
    }
  }

  private func menu() -> NSMenu {
    let bar = NSMenu()
    func add(_ title: String, _ items: [(String, Selector, String)]) {
      let menu = NSMenu(title: title)
      for (name, action, key) in items { menu.addItem(withTitle: name, action: action, keyEquivalent: key) }
      bar.addItem(withTitle: title, action: nil, keyEquivalent: "").submenu = menu
    }
    add("Nido", [
      ("关于 Nido", #selector(NSApplication.orderFrontStandardAboutPanel(_:)), ""),
      ("隐藏 Nido", #selector(NSApplication.hide(_:)), "h"),
      ("退出 Nido", #selector(NSApplication.terminate(_:)), "q"),
    ])
    // Without these items, the keyboard shortcuts do nothing in the page.
    add("编辑", [
      ("撤销", Selector(("undo:")), "z"), ("重做", Selector(("redo:")), "Z"),
      ("剪切", #selector(NSText.cut(_:)), "x"), ("拷贝", #selector(NSText.copy(_:)), "c"),
      ("粘贴", #selector(NSText.paste(_:)), "v"), ("全选", #selector(NSText.selectAll(_:)), "a"),
    ])
    add("窗口", [
      ("最小化", #selector(NSWindow.performMiniaturize(_:)), "m"), ("关闭", #selector(NSWindow.performClose(_:)), "w"),
    ])
    return bar
  }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
