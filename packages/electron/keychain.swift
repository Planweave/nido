import Foundation
import Security

// Only the Electron main process invokes this helper. Never put credentials in argv or logs.
let input = FileHandle.standardInput.readDataToEndOfFile()
guard let request = try? JSONDecoder().decode([String:String].self, from: input),
      let account = request["account"], let action = request["action"] else { exit(1) }
var query: [String:Any] = [kSecClass as String:kSecClassGenericPassword,
  kSecAttrService as String:"Hive.Provider", kSecAttrAccount as String:account]
switch action {
case "save":
  guard let secret=request["secret"], !secret.isEmpty else { exit(1) }
  let attrs = [kSecValueData as String:Data(secret.utf8)]
  var status=SecItemUpdate(query as CFDictionary,attrs as CFDictionary)
  if status == errSecItemNotFound {
    query.merge(attrs) { _, new in new }
    status=SecItemAdd(query as CFDictionary,nil)
  }
  guard status == errSecSuccess else { exit(1) }
case "get", "status":
  query[kSecReturnData as String] = action == "get"
  query[kSecMatchLimit as String] = kSecMatchLimitOne
  var result: CFTypeRef?
  let status=SecItemCopyMatching(query as CFDictionary,&result)
  guard status == errSecSuccess || status == errSecItemNotFound else { exit(1) }
  if action == "status" { print(status == errSecSuccess ? "saved" : "missing",terminator:"") }
  else if let data=result as? Data { FileHandle.standardOutput.write(data) }
default: exit(1)
}
