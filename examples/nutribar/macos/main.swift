import AppKit
import Combine
import Security
import SwiftUI

// Use the same language as the device, with English as the fallback.
let catalog = try! JSONDecoder().decode(
  [String: [String: String]].self,
  from: Data(contentsOf: Bundle.main.url(forResource: "strings", withExtension: "json")!)
)
let language = Locale.preferredLanguages.first?.split(separator: "-").first.map(String.init) ?? "en"
let locale = catalog[language] == nil ? "en" : language
func tr(_ key: String) -> String { catalog[locale]?[key] ?? catalog["en"]?[key] ?? key }
let dashboardURL = URL(
  string: "https://nutrition-mcp.com" + (locale == "en" ? "" : "/" + locale) + "/dashboard")!

struct Goal: Codable {
  let calories_kcal, protein_g, carbs_g, fat_g, water_ml: Double?
}
struct Day: Codable {
  let date: String
  let calories_kcal, protein_g, carbs_g, fat_g, water_ml, weight_kg, active_calories_kcal: Double?
  let goals: Goal
}
struct Reply: Codable {
  let timezone: String
  let days: [Day]
}
func stamp(_ now: Date = Date(), _ tz: TimeZone = .current) -> String {
  let f = DateFormatter()
  f.locale = Locale(identifier: "en_US_POSIX")
  f.timeZone = tz
  f.dateFormat = "yyyy-MM-dd"
  return f.string(from: now)
}
func demo() -> Day {
  Day(
    date: stamp(), calories_kcal: 1680, protein_g: 102, carbs_g: 186, fat_g: 58, water_ml: 1800,
    weight_kg: 72.5, active_calories_kcal: 426,
    goals: Goal(calories_kcal: 2200, protein_g: 140, carbs_g: 250, fat_g: 75, water_ml: 2500))
}
func num(_ x: Double?, _ precision: Int = 0) -> String {
  guard let x else { return "—" }
  return x.formatted(.number.precision(.fractionLength(0...precision)))
}
func ratio(_ x: Double?, _ g: Double?) -> Double {
  guard let x, let g, g > 0 else { return 0 }
  return min(1, max(0, x / g))
}
enum Store {
  static let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.nutrition-mcp.examples.nutribar",
    kSecAttrAccount as String: "nutrition-mcp.com",
  ]
  static func read() throws -> String? {
    var q = query
    q[kSecReturnData as String] = true
    var r: CFTypeRef?
    let status = SecItemCopyMatching(q as CFDictionary, &r)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let d = r as? Data, let s = String(data: d, encoding: .utf8)
    else { throw Failure.vault }
    return s
  }
  static func save(_ s: String?) throws {
    if let s {
      let a = [kSecValueData as String: Data(s.utf8)]
      var status = SecItemUpdate(query as CFDictionary, a as CFDictionary)
      if status == errSecItemNotFound {
        status = SecItemAdd(query.merging(a) { _, y in y } as CFDictionary, nil)
      }
      guard status == errSecSuccess else { throw Failure.vault }
    } else {
      let status = SecItemDelete(query as CFDictionary)
      guard status == errSecSuccess || status == errSecItemNotFound else { throw Failure.vault }
    }
  }
}
enum Failure: Error {
  case vault, key, limit, service, denied
  var message: String {
    switch self {
    case .vault: return tr("vault")
    case .key: return tr("invalid")
    case .limit: return tr("retry")
    case .service: return tr("offline")
    case .denied: return tr("denied")
    }
  }
}
final class Direct: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}
@MainActor final class Model: ObservableObject {
  @Published var day: Day? = demo()
  @Published var sample = true
  @Published var busy = false
  @Published var settings = false
  @Published var error = ""
  @Published var update = tr("demo")
  private var token: String?
  private var zone = TimeZone.current
  var changed: (() -> Void)?
  let session = URLSession(configuration: .ephemeral, delegate: Direct(), delegateQueue: nil)
  func start() {
    do {
      if let saved = try Store.read() {
        token = saved
        sample = false
        day = nil
        update = tr("loading")
        // The first panel opening starts the request.
      }
    } catch {
      self.error = Failure.vault.message
      settings = true
    }
  }
  func disconnect() {
    do {
      try Store.save(nil)
      token = nil
      sample = true
      day = demo()
      update = tr("demo")
      error = ""
      settings = false
      changed?()
    } catch { self.error = Failure.vault.message }
  }
  func checkDay() {
    if sample { return }
    if let day, day.date != stamp(Date(), zone) { refresh() }
  }
  func refresh(_ replacement: String? = nil) {
    guard !busy, let key = replacement ?? token else { return }
    guard !key.isEmpty, key.utf8.allSatisfy({ $0 > 32 && $0 < 127 }) else {
      error = Failure.key.message
      return
    }
    busy = true
    error = ""
    if !sample && day?.date != stamp(Date(), zone) {
      day = nil
      update = tr("loading")
      changed?()
    }
    Task {
      defer {
        busy = false
        changed?()
      }
      do {
        var date = stamp(Date(), zone)
        for _ in 0..<2 {
          let url = URL(string: "https://nutrition-mcp.com/api/v1/days?start=\(date)&end=\(date)")!
          var req = URLRequest(
            url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 15)
          req.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
          let (data, response) = try await session.data(for: req)
          switch (response as? HTTPURLResponse)?.statusCode {
          case 200: break
          case 401: throw Failure.key
          case 403: throw Failure.denied
          case 429: throw Failure.limit
          default: throw Failure.service
          }
          let result = try JSONDecoder().decode(Reply.self, from: data)
          guard let tz = TimeZone(identifier: result.timezone), let entry = result.days.first,
            entry.date == date
          else { throw Failure.service }
          let today = stamp(Date(), tz)
          if date != today {
            date = today
            continue
          }
          if replacement != nil {
            try Store.save(key)
            token = key
            settings = false
          }
          day = entry
          zone = tz
          sample = false
          update = tr("updated") + " " + Date().formatted(date: .omitted, time: .shortened)
          return
        }
        throw Failure.service
      } catch { self.error = (error as? Failure ?? .service).message }
    }
  }
}
let green = Color(red: 0.16, green: 0.78, blue: 0.51)
let blue = Color(red: 0.31, green: 0.63, blue: 0.97)
let gold = Color(red: 0.97, green: 0.63, blue: 0.22)
let violet = Color(red: 0.66, green: 0.52, blue: 0.94)
let boardBg = Color(nsColor: .windowBackgroundColor)
struct Macro: View {
  let name: String, value: Double?, goal: Double?, tint: Color
  var body: some View {
    VStack(alignment: .leading, spacing: 7) {
      Text(name).foregroundStyle(.secondary)
      HStack(alignment: .lastTextBaseline, spacing: 2) {
        Text(num(value, 1)).font(.system(size: 18, weight: .semibold, design: .rounded))
        Text(goal == nil ? "g" : "/ \(num(goal,1)) g").font(.caption).foregroundStyle(.secondary)
      }.lineLimit(1).minimumScaleFactor(0.65)
      GeometryReader { g in
        Capsule().fill(tint.opacity(0.15)).overlay(alignment: .leading) {
          Capsule().fill(tint).frame(width: g.size.width * ratio(value, goal))
        }
      }.frame(height: 5)
    }.frame(maxWidth: .infinity, alignment: .leading)
  }
}
struct Board: View {
  @ObservedObject var m: Model
  @State var input = ""
  func link(_ label: String, _ icon: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Image(systemName: icon).font(.system(size: 15, weight: .medium)).frame(width: 28, height: 28)
        .contentShape(Rectangle())
    }.buttonStyle(.plain).help(label).accessibilityLabel(label)
  }
  var body: some View {
    VStack(spacing: 16) {
      HStack(spacing: 7) {
        Image(systemName: "leaf.fill").font(.title3).foregroundStyle(green)
        Text(tr("title")).font(.system(size: 16, weight: .semibold))
        if m.sample {
          Text(tr("demo")).font(.caption).padding(.horizontal, 7).padding(.vertical, 3).background(
            gold.opacity(0.19), in: Capsule())
        }
        Spacer()
        if m.busy {
          ProgressView().controlSize(.small)
        } else if !m.sample && !m.settings {
          link(tr("refresh"), "arrow.clockwise") { m.refresh() }
        }
        link(m.settings ? tr("back") : tr("settings"), m.settings ? "chevron.left" : "gearshape") {
          m.settings.toggle()
          input = ""
          m.error = ""
        }.disabled(m.busy)
      }
      if m.settings {
        VStack(alignment: .leading, spacing: 13) {
          Text(tr("connect")).font(.title3.bold())
          Text(tr("setup")).fixedSize(
            horizontal: false, vertical: true)
          Link(tr("dashboard"), destination: dashboardURL)
          SecureField(tr("paste"), text: $input).textFieldStyle(.roundedBorder).onSubmit {
            connect()
          }
          Text(tr("storage")).font(.callout)
            .foregroundStyle(
              .secondary
            ).fixedSize(horizontal: false, vertical: true)
          VStack(alignment: .trailing, spacing: 8) {
            if !m.sample {
              Button(tr("remove"), role: .destructive) {
                m.disconnect()
                input = ""
              }
            }
            Button(tr("verify")) { connect() }.buttonStyle(.borderedProminent).disabled(
              input.isEmpty)
          }
        }.disabled(m.busy).padding(16).background(
          .primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 15))
      } else if let d = m.day {
        content(d)
        if m.sample {
          Button(action: { m.settings = true }) {
            Label(tr("connect"), systemImage: "key.fill").fontWeight(.semibold).foregroundStyle(
              .black
            )
            .frame(maxWidth: .infinity).frame(height: 36).background(
              green, in: RoundedRectangle(cornerRadius: 9))
          }.buttonStyle(.plain)
        }
      } else {
        Text(m.busy ? tr("loading") : tr("loading")).frame(height: 130)
      }
      if !m.error.isEmpty {
        Text(m.error).foregroundStyle(.orange).font(.callout).fixedSize(
          horizontal: false, vertical: true)
      }
      HStack {
        Text(m.sample ? tr("disconnected") : m.update).foregroundStyle(.secondary)
        Spacer()
        Button(tr("dashboard")) {
          NSWorkspace.shared.open(dashboardURL)
        }.buttonStyle(.plain)
        Divider().frame(height: 11)
        Button(tr("quit")) { NSApp.terminate(nil) }.buttonStyle(.plain)
      }.font(.caption)
    }.padding(19).frame(width: 360).background(boardBg).onChange(of: m.settings) { _, _ in
      input = ""
    }
  }
  func connect() { m.refresh(input.trimmingCharacters(in: .whitespacesAndNewlines)) }
  func content(_ d: Day) -> some View {
    let c = d.calories_kcal
    let g = d.goals.calories_kcal
    let left = g.flatMap { target in c.map { target - $0 } }
    let color = (left ?? 0) < 0 ? gold : green
    return VStack(spacing: 16) {
      HStack(spacing: 22) {
        ZStack {
          Circle().stroke(color.opacity(0.16), lineWidth: 11)
          Circle().trim(from: 0, to: ratio(c, g)).stroke(
            color, style: StrokeStyle(lineWidth: 11, lineCap: .round)
          ).rotationEffect(.degrees(-90))
          VStack(spacing: 3) {
            Image(systemName: "flame.fill").foregroundStyle(color)
            Text(num(c)).font(.system(size: 29, weight: .bold, design: .rounded))
              .minimumScaleFactor(0.55).lineLimit(1)
            Text(tr("consumed")).font(.caption).foregroundStyle(.secondary)
          }.frame(width: 98)
        }.frame(width: 124, height: 124).padding(7)
        VStack(alignment: .leading, spacing: 6) {
          Text(
            left == nil
              ? (g == nil ? tr("noGoal") : tr("empty")) : (left! < 0 ? tr("over") : tr("left"))
          )
          .foregroundStyle(.secondary)
          Text(num(left.map { abs($0) }) + " " + tr("kcal")).font(
            .system(size: 21, weight: .bold, design: .rounded)
          ).lineLimit(1).minimumScaleFactor(0.6)
          Text(tr("goal") + " " + num(g) + " " + tr("kcal")).font(.callout)
          Text(tr("credit")).foregroundStyle(.secondary).font(.caption)
        }.frame(maxWidth: .infinity, alignment: .leading)
      }
      HStack(spacing: 14) {
        Macro(name: tr("protein"), value: d.protein_g, goal: d.goals.protein_g, tint: blue)
        Macro(name: tr("carbs"), value: d.carbs_g, goal: d.goals.carbs_g, tint: gold)
        Macro(name: tr("fat"), value: d.fat_g, goal: d.goals.fat_g, tint: violet)
      }
      Divider()
      VStack(spacing: 12) {
        metric(
          "drop.fill", tr("water"),
          num(d.water_ml) + (d.goals.water_ml.map { " / " + num($0) } ?? "") + " ml", blue)
        metric("figure.run", tr("activity"), num(d.active_calories_kcal) + " " + tr("kcal"), gold)
        metric("scalemass.fill", tr("weight"), num(d.weight_kg, 2) + " kg", violet)
      }
    }
  }
  func metric(_ icon: String, _ label: String, _ value: String, _ color: Color) -> some View {
    HStack {
      Image(systemName: icon).foregroundStyle(color).frame(width: 20)
      Text(label)
      Spacer()
      Text(value).monospacedDigit().fontWeight(.medium)
    }
  }
}
final class MenuPanel: NSPanel {
  override var canBecomeKey: Bool { true }
  override func cancelOperation(_ sender: Any?) { orderOut(nil) }
}
@MainActor final class App: NSObject, NSApplicationDelegate {
  let m = Model()
  let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
  let panel = MenuPanel(
    contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered,
    defer: false)
  lazy var host = NSHostingView(rootView: Board(m: m))
  var observer: AnyCancellable?
  var outside: Any?
  func applicationDidFinishLaunching(_ notification: Notification) {
    let menu = NSMenu()
    let edit = NSMenuItem(title: tr("edit"), action: nil, keyEquivalent: "")
    menu.addItem(edit)
    let actions = NSMenu(title: tr("edit"))
    actions.addItem(
      withTitle: tr("pasteAction"), action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    actions.addItem(
      withTitle: tr("selectAll"), action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    edit.submenu = actions
    NSApp.mainMenu = menu
    item.button?.sendAction(on: [.leftMouseDown, .rightMouseDown])
    item.button?.action = #selector(toggle)
    item.button?.target = self
    item.button?.image = NSImage(
      systemSymbolName: "leaf.fill", accessibilityDescription: tr("title"))
    item.button?.imagePosition = .imageLeading
    panel.isOpaque = false
    panel.backgroundColor = .clear
    panel.hasShadow = true
    panel.level = .popUpMenu
    panel.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
    panel.hidesOnDeactivate = false
    panel.becomesKeyOnlyIfNeeded = false
    host.sizingOptions = [.intrinsicContentSize]
    host.wantsLayer = true
    host.layer?.cornerRadius = 19
    host.layer?.masksToBounds = true
    panel.contentView = host
    observer = m.objectWillChange.sink { [weak self] _ in
      DispatchQueue.main.async { self?.reposition() }
    }
    NotificationCenter.default.addObserver(
      self, selector: #selector(reposition),
      name: NSApplication.didChangeScreenParametersNotification, object: nil)
    outside = NSEvent.addGlobalMonitorForEvents(matching: [
      .leftMouseDown, .rightMouseDown, .otherMouseDown,
    ]) { [weak self] event in
      guard let self, self.panel.isVisible else { return }
      let point = NSEvent.mouseLocation
      if self.panel.frame.contains(point) || self.item.button?.window?.frame.contains(point) == true
      {
        return
      }

      self.panel.orderOut(nil)
    }

    m.changed = { [weak self] in self?.render() }
    m.start()
    render()
    Timer.scheduledTimer(
      timeInterval: 60, target: self, selector: #selector(checkDay), userInfo: nil, repeats: true)
    Timer.scheduledTimer(
      timeInterval: 900, target: self, selector: #selector(sync), userInfo: nil, repeats: true)
    NSWorkspace.shared.notificationCenter.addObserver(
      self, selector: #selector(wake(_:)), name: NSWorkspace.didWakeNotification, object: nil)
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
      if !self.panel.isVisible { self.toggle() }
    }
  }
  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool
  {
    if !panel.isVisible { toggle() }
    return true
  }
  func render() {
    item.button?.title =
      m.sample ? " " + tr("name") : " " + num(m.day?.calories_kcal) + " " + tr("kcal")
    item.button?.toolTip = m.error.isEmpty ? m.update : m.error
  }
  @objc func checkDay() { m.checkDay() }
  @objc func sync() { m.refresh() }
  @objc func wake(_ n: Notification) { sync() }
  func position() {
    guard let button = item.button, let anchor = button.window,
      let screen = anchor.screen ?? NSScreen.main
    else { return }
    let bounds = screen.visibleFrame.insetBy(dx: 8, dy: 8)
    let icon = anchor.convertToScreen(button.convert(button.bounds, to: nil))
    let height = min(ceil(host.fittingSize.height), bounds.height)
    let x = min(max(bounds.minX, round(icon.midX - 180)), bounds.maxX - 360)
    let top = min(bounds.maxY, max(bounds.minY + height, icon.minY - 6))
    panel.setFrame(NSRect(x: x, y: top - height, width: 360, height: height), display: true)
    panel.invalidateShadow()
  }
  @objc func reposition() { if panel.isVisible { position() } }
  @objc func toggle() {

    if panel.isVisible && panel.isOnActiveSpace && !NSApp.isHidden {
      panel.orderOut(nil)
      return
    }
    if NSApp.isHidden { NSApp.unhideWithoutActivation() }
    m.refresh()
    position()
    panel.orderFrontRegardless()
    panel.makeKey()
    DispatchQueue.main.async { self.reposition() }
  }
}
MainActor.assumeIsolated {
  let app = NSApplication.shared
  app.setActivationPolicy(.accessory)

  let delegate = App()
  app.delegate = delegate
  app.run()
}
