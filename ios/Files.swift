import Foundation
import Security

typealias Map = [String: Any]
struct Failure: LocalizedError {
    let message: String
    init(_ text: String) { message = text }
    var errorDescription: String? { message }
}
func string(_ a: Map, _ key: String) throws -> String {
    guard let s = a[key] as? String else { throw Failure("Missing \(key)") }
    return s
}

func vault(_ op: String, _ args: Map) throws -> Any {
    let key = try string(args,"key")
    let query: Map = [kSecClass as String:kSecClassGenericPassword, kSecAttrService as String:"AxyHarness", kSecAttrAccount as String:key]
    var status: OSStatus
    if op == "secretGet" {
        var request = query
        request[kSecReturnData as String] = true
        var obj: CFTypeRef?
        status = SecItemCopyMatching(request as CFDictionary, &obj)
        if status == errSecItemNotFound { return NSNull() }
        if status == errSecSuccess, let data = obj as? Data, let text = String(data:data,encoding:.utf8) { return text }
    } else if let value = args["value"] as? String {
        let update: Map = [kSecValueData as String: Data(value.utf8), kSecAttrAccessible as String:kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        status = SecItemUpdate(query as CFDictionary,update as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(update){ _,v in v } as CFDictionary,nil) }
        if status == errSecSuccess { return true }
    } else {
        status = SecItemDelete(query as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { return true }
    }
    throw Failure("Keychain unavailable (\(status)). Check the app signing profile.")
}

enum Workspace {
    static let fm = FileManager.default
    static func remember(_ url: URL) throws -> Map {
        guard url.startAccessingSecurityScopedResource() else { throw Failure("Folder access denied") }
        defer { url.stopAccessingSecurityScopedResource() }
        let id = "folder:" + UUID().uuidString
        UserDefaults.standard.set(try url.bookmarkData(options:.minimalBookmark,includingResourceValuesForKeys:nil,relativeTo:nil),forKey:id)
        return ["root":id,"name":url.lastPathComponent]
    }
    static func perform(_ op: String, _ args: Map) throws -> Any {
        let id = try string(args,"root")
        guard id.hasPrefix("folder:"), let data = UserDefaults.standard.data(forKey:id) else { throw Failure("Open this folder again in Files.") }
        var stale = false
        let base = try URL(resolvingBookmarkData:data,options:[],relativeTo:nil,bookmarkDataIsStale:&stale)
        guard base.startAccessingSecurityScopedResource() else { throw Failure("Open this folder again in Files.") }
        defer { base.stopAccessingSecurityScopedResource() }
        if stale { UserDefaults.standard.set(try base.bookmarkData(options:.minimalBookmark,includingResourceValuesForKeys:nil,relativeTo:nil),forKey:id) }
        var issue: NSError?, result: Result<Any,Error>?
        let coordinator = NSFileCoordinator()
        let work: (URL)->Void = { root in result = Result { try apply(op,args,root) } }
        if op == "files" || op == "read" { coordinator.coordinate(readingItemAt:base,options:[],error:&issue,byAccessor:work) }
        else { coordinator.coordinate(writingItemAt:base,options:[],error:&issue,byAccessor:work) }
        if let error = issue { throw error }
        guard let answer = result else { throw Failure("Folder unavailable") }
        return try answer.get()
    }
    static func apply(_ op:String, _ args:Map, _ root:URL) throws -> Any {
        let blocked:Set<String> = [".git",".ssh",".aws","node_modules",".env",".hg",".svn",".tools"]
        if op == "files" {
            var paths:[String] = []
            guard let entries = fm.enumerator(at:root,includingPropertiesForKeys:[.isRegularFileKey,.isSymbolicLinkKey],options:[.skipsPackageDescendants]) else { throw Failure("Cannot list folder") }
            for case let file as URL in entries {
                let info = try file.resourceValues(forKeys:[.isSymbolicLinkKey,.isRegularFileKey])
                if blocked.contains(file.lastPathComponent.lowercased()) || info.isSymbolicLink == true { entries.skipDescendants(); continue }
                if info.isRegularFile == true { paths.append(file.pathComponents.dropFirst(root.pathComponents.count).joined(separator:"/")) }
                if paths.count >= 12000 { break }
            }
            return paths
        }
        let parts = try string(args,"path").components(separatedBy:"/")
        var file = root
        for (i,part) in parts.enumerated() {
            guard !part.isEmpty, part != ".",part != "..",!part.contains("\\"),!part.contains("\0"),!blocked.contains(part.lowercased()) else { throw Failure("Invalid file path") }
            file.appendPathComponent(part)
            let last = i == parts.count-1
            do {
                let attrs = try fm.attributesOfItem(atPath:file.path)
                guard attrs[.type] as? FileAttributeType == (last ? .typeRegular : .typeDirectory) else { throw Failure("Unsupported file type or link") }
                if last, let bytes = attrs[.size] as? NSNumber, bytes.intValue > 4*1024*1024 { throw Failure("File exceeds 4 MB") }
            } catch let error as NSError where error.domain == NSCocoaErrorDomain && [4,260].contains(error.code) {
                guard op == "write" else { throw Failure("File not found") }
                if !last { try fm.createDirectory(at:file,withIntermediateDirectories:false) }
            }
        }
        switch op {
        case "read": return try String(contentsOf:file,encoding:.utf8)
        case "write": try string(args,"content").write(to:file,atomically:true,encoding:.utf8)
        case "delete": try fm.removeItem(at:file)
        default: throw Failure("Unknown operation")
        }
        return true
    }
}
