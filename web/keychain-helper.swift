import Foundation
import Security

// A small native bridge keeps secrets off process arguments and shell strings.
// Only the calling server consumes stdout; neither request nor value is logged.
struct Request: Decodable {
    let operation: String
    let service: String
    let account: String
    let value: String?
}
func reply(_ object: [String: Any]) {
    if let bytes = try? JSONSerialization.data(withJSONObject: object) {
        FileHandle.standardOutput.write(bytes)
    }
}
do {
    let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    guard request.service.hasPrefix("com.yvainair.local-creative-canvas."), !request.account.isEmpty else {
        reply(["ok": false, "status": -50]); exit(0)
    }
    let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                               kSecAttrService as String: request.service,
                               kSecAttrAccount as String: request.account]
    switch request.operation {
    case "read":
        var readQuery = query
        readQuery[kSecReturnData as String] = true
        readQuery[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = SecItemCopyMatching(readQuery as CFDictionary, &result)
        if status == errSecItemNotFound { reply(["ok": true, "value": NSNull()]) }
        else if status == errSecSuccess, let data = result as? Data, let value = String(data: data, encoding: .utf8) { reply(["ok": true, "value": value]) }
        else { reply(["ok": false, "status": status]) }
    case "write":
        guard let value = request.value, !value.isEmpty else { reply(["ok": false, "status": -50]); exit(0) }
        let attributes: [String: Any] = [kSecValueData as String: Data(value.utf8)]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            var addQuery = query
            addQuery[kSecValueData as String] = Data(value.utf8)
            addQuery[kSecAttrLabel as String] = "Local Creative Canvas · OpenAI API"
            status = SecItemAdd(addQuery as CFDictionary, nil)
        }
        reply(["ok": status == errSecSuccess, "status": status])
    case "remove":
        let status = SecItemDelete(query as CFDictionary)
        reply(["ok": status == errSecSuccess || status == errSecItemNotFound, "status": status])
    default: reply(["ok": false, "status": -50])
    }
} catch { reply(["ok": false, "status": -50]) }
