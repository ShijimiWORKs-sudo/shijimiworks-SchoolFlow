import Foundation
import CryptoKit
import Security

enum DeviceFailure: Error { case safe(String) }
func requireDevice(_ condition: Bool, _ code: String) throws { if !condition { throw DeviceFailure.safe(code) } }

final class PrivateVault {
  let root: URL
  let previews: URL
  let documents: URL
  private let objects: URL
  private let manager = FileManager.default
  private let service = "jp.shijimiworks.schoolflow.parent.v1"

  init() throws {
    let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
    root = support.appendingPathComponent("SchoolFlowParent-v1", isDirectory: true)
    previews = root.appendingPathComponent("previews", isDirectory: true)
    documents = root.appendingPathComponent("documents", isDirectory: true)
    objects = root.appendingPathComponent("objects", isDirectory: true)
    for directory in [root, previews, documents, objects] {
      try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
      try protect(directory)
    }
  }
  func protect(_ url: URL) throws {
    var target = url
    var values = URLResourceValues(); values.isExcludedFromBackup = true
    try target.setResourceValues(values)
    try manager.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
  }
  private func name(_ key: String) throws -> String {
    try requireDevice(!key.isEmpty && key.count <= 240, "INVALID_KEY")
    return SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
  }
  private func file(_ key: String) throws -> URL { objects.appendingPathComponent(try name(key) + ".box") }
  private func query(_ id: String) -> [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: id, kSecAttrSynchronizable as String: false] }
  private func keyId(_ data: Data) throws -> String {
    try requireDevice(data.count >= 64 && data.prefix(4) == Data("SFV1".utf8), "VAULT_CORRUPT")
    guard let id = String(data: data[4..<36], encoding: .ascii), id.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil else { throw DeviceFailure.safe("VAULT_CORRUPT") }
    return id
  }
  private func deleteKey(_ id: String) throws {
    let status = SecItemDelete(query(id) as CFDictionary); try requireDevice(status == errSecSuccess || status == errSecItemNotFound, "DELETE_FAILED")
  }
  func get(_ key: String) throws -> Data? {
    let url = try file(key)
    if !manager.fileExists(atPath: url.path) { return nil }
    let data = try Data(contentsOf: url, options: [])
    var request = query(try keyId(data)); request[kSecReturnData as String] = true; request[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: CFTypeRef?
    try requireDevice(SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess, "VAULT_KEY_UNAVAILABLE")
    guard var secret = result as? Data else { throw DeviceFailure.safe("VAULT_KEY_UNAVAILABLE") }
    defer { secret.resetBytes(in: 0..<secret.count) }
    do { return try AES.GCM.open(AES.GCM.SealedBox(combined: data.dropFirst(36)), using: SymmetricKey(data: secret), authenticating: Data(("SFV1:" + (try name(key))).utf8)) }
    catch { throw DeviceFailure.safe("VAULT_CORRUPT") }
  }
  func put(_ key: String, _ value: Data) throws {
    try requireDevice(value.count <= 24 * 1024 * 1024, "FILE_TOO_LARGE")
    let target = try file(key)
    let oldId = manager.fileExists(atPath: target.path) ? try keyId(Data(contentsOf: target)) : nil
    let id = UUID().uuidString.lowercased().replacingOccurrences(of: "-", with: "")
    let secret = SymmetricKey(size: .bits256)
    var keyData = secret.withUnsafeBytes { Data($0) }
    defer { keyData.resetBytes(in: 0..<keyData.count) }
    var request = query(id)
    request[kSecValueData as String] = keyData
    request[kSecAttrAccessible as String] = kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly
    try requireDevice(SecItemAdd(request as CFDictionary, nil) == errSecSuccess, "DEVICE_PASSCODE_REQUIRED")
    do {
      guard let sealed = try AES.GCM.seal(value, using: secret, authenticating: Data(("SFV1:" + (try name(key))).utf8)).combined else { throw DeviceFailure.safe("SAVE_FAILED") }
      var output = Data("SFV1".utf8); output.append(Data(id.utf8)); output.append(sealed)
      try output.write(to: target, options: [.atomic, .completeFileProtection])
      try protect(target)
      if let oldId { try deleteKey(oldId) }
    } catch {
      let committed = (try? keyId(Data(contentsOf: target))) == id
      if !committed { try? deleteKey(id) }
      throw DeviceFailure.safe("SAVE_FAILED")
    }
  }
  func remove(_ key: String) throws {
    let target = try file(key)
    guard manager.fileExists(atPath: target.path) else { return }
    try deleteKey(keyId(Data(contentsOf: target)))
    try manager.removeItem(at: target)
  }
  func clear(_ directory: URL) throws {
    try requireDevice(directory.deletingLastPathComponent().standardizedFileURL == root.standardizedFileURL, "INVALID_PATH")
    for file in try manager.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey]) {
      let values = try file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
      try requireDevice(values.isRegularFile == true && values.isSymbolicLink != true, "INVALID_PATH")
      try manager.removeItem(at: file)
    }
  }
  func cleanup() throws { try clear(previews) }
  func recoverKeys() throws {
    // Read every object successfully before deleting any key. Locked/corrupt
    // objects must not be misclassified as unreferenced and irreversibly erased.
    let active = Set(try manager.contentsOfDirectory(at: objects, includingPropertiesForKeys: nil).map { url in try keyId(Data(contentsOf: url)) })
    var request: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrSynchronizable as String: false, kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll]
    request[kSecReturnData as String] = false
    var result: CFTypeRef?; let status = SecItemCopyMatching(request as CFDictionary, &result)
    try requireDevice(status == errSecSuccess || status == errSecItemNotFound, "VAULT_KEY_UNAVAILABLE")
    for attributes in (result as? [[String: Any]]) ?? [] { if let id = attributes[kSecAttrAccount as String] as? String, !active.contains(id) { try deleteKey(id) } }
  }
  func reset() throws {
    let status = SecItemDelete([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrSynchronizable as String: false] as CFDictionary)
    try requireDevice(status == errSecSuccess || status == errSecItemNotFound, "DELETE_FAILED")
    try clear(objects); try clear(documents); try cleanup()
  }
}
