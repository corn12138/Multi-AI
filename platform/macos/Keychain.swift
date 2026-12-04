import Foundation
import Security

guard CommandLine.arguments.count == 3 else { exit(2) }
let operation = CommandLine.arguments[1], account = CommandLine.arguments[2]
guard account.range(of: #"^deepseek(-[0-9a-f-]{36})?$"#, options: .regularExpression) != nil else { exit(2) }
let item: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "local.multi-ai.workbench",
    kSecAttrAccount as String: account
]
var status: OSStatus
switch operation {
case "read":
    var query = item
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    status = SecItemCopyMatching(query as CFDictionary, &result)
    if status == errSecSuccess, let data = result as? Data {
        FileHandle.standardOutput.write(data)
    }
case "save":
    let secret = FileHandle.standardInput.readDataToEndOfFile()
    guard (8...256).contains(secret.count) else { exit(2) }
    status = SecItemUpdate(item as CFDictionary, [kSecValueData as String: secret] as CFDictionary)
    if status == errSecItemNotFound {
        var value = item
        value[kSecValueData as String] = secret
        status = SecItemAdd(value as CFDictionary, nil)
    }
case "remove":
    status = SecItemDelete(item as CFDictionary)
default: exit(2)
}
exit(status == errSecSuccess || (operation != "save" && status == errSecItemNotFound) ? 0 : 1)
