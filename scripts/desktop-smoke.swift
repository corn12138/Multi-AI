import AppKit
import ApplicationServices
import Foundation

let pid = Int32(CommandLine.arguments[1])!
let app = AXUIElementCreateApplication(pid)
func attr(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}
func elements(_ root: AXUIElement) -> [AXUIElement] {
    var queue = [root], result = [AXUIElement](), seen = Set<CFHashCode>()
    while let e = queue.popLast(), result.count < 1200 {
        guard seen.insert(CFHash(e)).inserted else { continue }
        result.append(e)
        queue += (attr(e, "AXChildren") as? [AXUIElement] ?? []).reversed()
    }
    return result
}
func label(_ element: AXUIElement) -> String {
    return ["AXTitle", "AXDescription", "AXValue"].compactMap { attr(element, $0) as? String }.joined(separator: " ")
}
func find(_ needle: String, role: String? = nil, actionable: Bool = false) throws -> AXUIElement {
    let end = Date().addingTimeInterval(15)
    while Date() < end {
        let matches = elements(app).filter { element in
            let kind = attr(element, "AXRole") as? String ?? ""
            return (role == nil || kind == role) && (!actionable || ["AXButton", "AXCheckBox", "AXRadioButton"].contains(kind)) && label(element).contains(needle)
        }
        if let item = matches.first(where: { node in
            ["AXTitle", "AXDescription"].contains { attr(node, $0) as? String == needle }
        }) ?? matches.first { return item }
        Thread.sleep(forTimeInterval: 0.15)
    }
    throw NSError(domain: "Multi-AI", code: 1, userInfo: [NSLocalizedDescriptionKey: "没有在桌面窗口找到「\(needle)」。"])
}
func press(_ s: String) throws {
    let item = try find(s, actionable: true)
    guard AXUIElementPerformAction(item, kAXPressAction as CFString) == .success else {
        throw NSError(domain: "Multi-AI", code: 2, userInfo: [NSLocalizedDescriptionKey: "无法点击「\(s)」。"])
    }
}
func key(_ code: CGKeyCode, flags: CGEventFlags = [], text: String? = nil) {
    for down in [true, false] {
        guard let ev = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) else { continue }
        ev.flags = flags
        if let text, down {
            let chars = Array(text.utf16)
            ev.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
        }
        ev.postToPid(pid)
    }
}
func typeMessage(_ text: String) throws {
    let field = try find("对话消息", role: "AXTextArea")
    AXUIElementSetAttributeValue(field, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    key(0, text: text)
    Thread.sleep(forTimeInterval: 0.2)
    try press("发送消息")
}
do {
    guard AXIsProcessTrusted() else { throw NSError(domain:"Multi-AI", code:3,userInfo:[NSLocalizedDescriptionKey:"桌面 UI 核验需要本次终端的辅助功能权限。"]) }
    _ = NSRunningApplication(processIdentifier:pid)?.activate(options:[])
    _ = try find("工作台总览", role: "AXButton")
    try press("账号与额度")
    _ = try find("刷新全部", role: "AXButton")
    if CommandLine.arguments.contains("--inspect-only") { print("已核对正在运行的工作台与账号页面");exit(0) }
    try press("添加账号")
    try press("添加并设置")
    _ = try find("账号设置")
    let management = try find("管理账号")
    guard AXUIElementPerformAction(management, kAXPressAction as CFString) == .success else {
        throw NSError(domain: "Multi-AI", code: 4, userInfo: [NSLocalizedDescriptionKey: "无法展开账号管理"])
    }
    try press("移除账号")
    try press("确认移除")
    _ = try find("添加账号", role: "AXButton")
    try press("工作台总览")
    try press("Smoke Project")
    try press("Imported smoke chat")
    _ = try find("Imported public message")
    try typeMessage("Continue imported chat")
    _ = try find("fixed", role:"AXStaticText")
    _ = try find("Gemini B 已接手", role:"AXStaticText")
    _ = try find("Codex A 可用额度已耗尽", role:"AXStaticText")
    Thread.sleep(forTimeInterval:0.3)
    try press("在 Smoke Project 新建对话")
    _ = try find("预计由 Gemini B 回复", role:"AXButton")
    try typeMessage("New smoke conversation")
    _ = try find("fixed", role:"AXStaticText")
    try press("对话设置")
    try press("置顶对话")
    try press("对话设置")
    try press("归档对话")
    try press("已归档")
    try press("New smoke conversation")
    try press("恢复对话后继续")
    _ = try find("对话消息",role:"AXTextArea")
    try press("在 Waiting Project 新建对话")
    _ = try find("暂无可用接手账号", role:"AXButton")
    try typeMessage("Wait for account recovery")
    _ = try find("Codex A 额度冷却中", role:"AXStaticText")
    _ = try find("下次复核", role:"AXStaticText")
    try press("执行记录")
    _ = try find("计划复核于", role:"AXStaticText")
    print("原生窗口已核验打开已登记项目、自动导入、续聊、新对话、置顶、归档恢复和账号增删")
} catch {
    let ui=elements(app)
    let roles=Dictionary(grouping:ui,by:{(attr($0,"AXRole") as? String) ?? "other"}).mapValues{$0.count}
    let pickerActions=ui.filter{attr($0,"AXRole") as? String=="AXButton"}.compactMap{attr($0,"AXTitle") as? String}.filter{["Open","Cancel","Go","Choose","打开","选择","选取","取消","前往"].contains($0)}
    FileHandle.standardError.write(Data((error.localizedDescription+" · "+String(describing:roles)+" · "+String(describing:pickerActions)+"\n").utf8))
    exit(1)
}
