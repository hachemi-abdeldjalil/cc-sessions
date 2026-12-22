// CC Sessions: menu bar count of Claude Code sessions waiting on you.
// It reruns cc_sessions.py as soon as a session file changes (FSEvents on ~/.claude/projects),
// then reads ~/.cache/cc-sessions/summary.json and data.json.
import AppKit
import WebKit
import ServiceManagement

let home = FileManager.default.homeDirectoryForCurrentUser
let cacheDir = home.appendingPathComponent(".cache/cc-sessions")
let script = home.appendingPathComponent(".local/share/cc-sessions/cc_sessions.py")

let doneFile = home.appendingPathComponent(".local/share/cc-sessions/done.json")

struct Waiting: Decodable { let project, title, ask, id: String; let mtime: Double }
struct Summary: Decodable { let waiting: [Waiting] }

final class App: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    var running: Process?
    var window: NSWindow?
    var web: WKWebView?
    var pending = false  // a change arrived mid-refresh: run once more after
    var stream: FSEventStreamRef?

    func applicationDidFinishLaunching(_ n: Notification) {
        item.button?.image = NSImage(systemSymbolName: "bubble.left.and.text.bubble.right", accessibilityDescription: "Claude Code sessions")
        item.button?.imagePosition = .imageLeading
        NSApp.mainMenu = editMenu()
        load()
        refresh()
        watchSessions()
        // backstop for events FSEvents may drop (sleep, volume changes); also ages "2m ago" labels
        Timer.scheduledTimer(withTimeInterval: 300, repeats: true) { [weak self] _ in self?.refresh() }
        if CommandLine.arguments.contains("--dashboard") { openDashboard() }
    }

    func watchSessions() {
        var ctx = FSEventStreamContext(version: 0, info: Unmanaged.passUnretained(self).toOpaque(), retain: nil, release: nil, copyDescription: nil)
        let cb: FSEventStreamCallback = { _, info, _, _, _, _ in
            Unmanaged<App>.fromOpaque(info!).takeUnretainedValue().refresh()
        }
        let sessions = home.appendingPathComponent(".claude/projects").path as NSString
        let marks = doneFile.deletingLastPathComponent().path as NSString  // the Claude pane writes done.json too
        // 1s latency batches the burst of writes a running session makes
        guard let s = FSEventStreamCreate(nil, cb, &ctx, [sessions, marks] as CFArray, FSEventStreamEventId(kFSEventStreamEventIdSinceNow), 1.0,
                                          FSEventStreamCreateFlags(kFSEventStreamCreateFlagNoDefer)) else { return NSLog("cc-sessions: no file watch") }
        FSEventStreamSetDispatchQueue(s, .main)
        FSEventStreamStart(s)
        stream = s
    }

    @objc func refresh() {
        guard running == nil else { pending = true; return }
        let p = Process()
        // System python: a menu bar app doesn't get your shell's PATH (pyenv etc.)
        p.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
        p.arguments = [script.path, "--no-open"]
        p.standardOutput = FileHandle.nullDevice
        p.terminationHandler = { _ in DispatchQueue.main.async {
            self.running = nil
            self.load()
            if self.pending { self.pending = false; self.refresh() }
        } }
        running = p
        do { try p.run() } catch { running = nil; NSLog("cc-sessions refresh failed: \(error)") }
    }

    func load() {
        let data = try? Data(contentsOf: cacheDir.appendingPathComponent("summary.json"))
        let waiting = data.flatMap { try? JSONDecoder().decode(Summary.self, from: $0) }?.waiting ?? []
        item.button?.title = waiting.isEmpty ? "" : " \(waiting.count)"
        item.button?.toolTip = "\(waiting.count) Claude Code session(s) waiting on you"

        let menu = NSMenu()
        let head = NSMenuItem(title: waiting.isEmpty ? "Nothing waiting on you" : "Waiting on you (last 7 days)", action: nil, keyEquivalent: "")
        head.isEnabled = false
        menu.addItem(head)
        for w in waiting.prefix(25) {
            let mi = NSMenuItem(title: "\(w.project) — \(clip(w.title, 50))", action: #selector(openSession(_:)), keyEquivalent: "")
            mi.subtitle = clip(w.ask, 90)
            mi.toolTip = w.ask
            mi.representedObject = w.id
            mi.target = self
            menu.addItem(mi)
        }
        if waiting.count > 25 { menu.addItem(withTitle: "…and \(waiting.count - 25) more in the dashboard", action: nil, keyEquivalent: "") }
        menu.addItem(.separator())
        add(menu, "Open dashboard", #selector(openDashboard), "d")
        add(menu, "Waiting list in Claude app", #selector(openNeedsInput), "")
        add(menu, "Refresh now", #selector(refresh), "r")
        menu.addItem(.separator())
        let login = add(menu, "Open at login", #selector(toggleLogin), "")
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        add(menu, "Quit", #selector(NSApplication.terminate(_:)), "q").target = NSApp
        item.menu = menu
        pushLiveData()
    }

    @discardableResult
    func add(_ m: NSMenu, _ title: String, _ sel: Selector, _ key: String) -> NSMenuItem {
        let mi = m.addItem(withTitle: title, action: sel, keyEquivalent: key)
        mi.target = self
        return mi
    }

    func clip(_ s: String, _ n: Int) -> String {
        let one = s.replacingOccurrences(of: "\n", with: " ")
        return one.count > n ? String(one.prefix(n - 1)) + "…" : one
    }

    @objc func openSession(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, let url = URL(string: "claude://resume?session=\(id)") else { return }
        NSWorkspace.shared.open(url)
    }
    // Opening the app again (Spotlight, Finder, Launchpad) while it runs shows the dashboard.
    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows: Bool) -> Bool {
        openDashboard()
        return false
    }

    @objc func openDashboard() {
        if window == nil {
            let cfg = WKWebViewConfiguration()
            cfg.userContentController.add(self, name: "copy")
            cfg.userContentController.add(self, name: "done")
            let w = WKWebView(frame: .zero, configuration: cfg)
            w.navigationDelegate = self
            w.loadFileURL(cacheDir.appendingPathComponent("sessions.html"), allowingReadAccessTo: cacheDir)
            let win = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1150, height: 780),
                               styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
            win.title = "Claude Code sessions"
            win.contentView = w
            win.isReleasedWhenClosed = false
            win.setFrameAutosaveName("CCSessionsDashboard")
            if !win.setFrameUsingName("CCSessionsDashboard") { win.center() }
            window = win; web = w
        }
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
    }

    // Swap fresh data into the open page without reloading it (keeps search, selection, scroll).
    func pushLiveData() {
        guard let web, window?.isVisible == true,
              let json = try? String(contentsOf: cacheDir.appendingPathComponent("data.json"), encoding: .utf8) else { return }
        web.evaluateJavaScript("window.update && update(\(json))")
    }

    // Page links like claude:// and vscode:// go to their apps; only the dashboard file loads in the window.
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = a.request.url, url.scheme != "file" else { return decisionHandler(.allow) }
        NSWorkspace.shared.open(url)
        decisionHandler(.cancel)
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        if m.name == "done" { return setDone(m.body) }
        guard let text = m.body as? String else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
    }

    // "Mark done" lives in one file that cc_sessions.py reads, so every count agrees.
    func setDone(_ body: Any) {
        guard let b = body as? [String: Any], let id = b["id"] as? String, let key = b["key"] as? String, let on = b["on"] as? Bool else { return }
        do {
            var done: [String: String] = [:]
            // an unreadable file throws here, so it is never overwritten
            if FileManager.default.fileExists(atPath: doneFile.path) {
                done = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: doneFile))
            }
            done[id] = on ? key : nil
            try JSONEncoder().encode(done).write(to: doneFile, options: .atomic)
        } catch {
            let alert = NSAlert(error: error)
            alert.messageText = "Could not save Mark done"
            alert.runModal()
        }
        refresh()
    }

    // A menu bar app has no menus, so ⌘C/⌘V/⌘A/⌘W need this to work in the window.
    func editMenu() -> NSMenu {
        let main = NSMenu(), edit = NSMenu(title: "Edit"), holder = NSMenuItem()
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        edit.addItem(withTitle: "Close Window", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        holder.submenu = edit
        main.addItem(holder)
        return main
    }
    @objc func openNeedsInput() { NSWorkspace.shared.open(URL(string: "claude://code/needs-input")!) }
    @objc func toggleLogin() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() } else { try SMAppService.mainApp.register() }
        } catch { NSLog("cc-sessions login item: \(error)") }
        load()
    }
}

// `CCSessions --enable-login` / `--disable-login`: set Open at login from a terminal, then exit.
for (flag, on) in [("--enable-login", true), ("--disable-login", false)] where CommandLine.arguments.contains(flag) {
    do {
        try on ? SMAppService.mainApp.register() : SMAppService.mainApp.unregister()
        print("Open at login: \(SMAppService.mainApp.status == .enabled ? "on" : "off")")
        exit(0)
    } catch { print("Could not change Open at login: \(error)"); exit(1) }
}

let app = NSApplication.shared
let delegate = App()
app.delegate = delegate
app.setActivationPolicy(.accessory)  // menu bar only, no Dock icon
app.run()
