import Foundation

final class Network: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private final class Call {
        let id:String
        let stream:Bool
        let task:URLSessionDataTask
        var bytes = Data()
        var failure:String?
        init(_ id:String,_ stream:Bool,_ task:URLSessionDataTask) { self.id=id; self.stream=stream; self.task=task }
    }
    private var calls:[Int:Call] = [:]
    var send: ((String,Map)->Void)?
    private lazy var session:URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpShouldSetCookies = false
        config.urlCredentialStorage = nil
        config.urlCache = nil
        config.timeoutIntervalForRequest = 180
        config.timeoutIntervalForResource = 900
        return URLSession(configuration:config, delegate:self,delegateQueue:.main)
    }()
    func start(_ id:String,_ args:Map) throws {
        guard let url = URL(string:try string(args,"url")), let host = url.host, url.user == nil, url.password == nil,
              url.scheme == "https" || (url.scheme == "http" && ["localhost","127.0.0.1","[::1]"].contains(host)) else { throw Failure("Use HTTPS or localhost") }
        var request = URLRequest(url:url)
        request.httpMethod = try string(args,"method")
        request.httpBody = (args["body"] as? String)?.data(using:.utf8)
        for (name,value) in args["headers"] as? [String:String] ?? [:] {
            guard !["host","content-length","transfer-encoding"].contains(name.lowercased()), (name+value).rangeOfCharacter(from:.newlines) == nil else { throw Failure("Invalid header") }
            request.setValue(value,forHTTPHeaderField:name)
        }
        let task=session.dataTask(with:request)
        calls[task.taskIdentifier]=Call(id,args["stream"] as? Bool == true,task)
        task.resume()
    }
    func cancel(_ id:String) { calls.values.first { $0.id == id }?.task.cancel() }
    func urlSession(_ session:URLSession, task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping (URLRequest?)->Void) { completionHandler(nil) }
    func urlSession(_ session:URLSession,dataTask:URLSessionDataTask,didReceive data:Data) {
        guard let call=calls[dataTask.taskIdentifier] else { return }
        call.bytes.append(data)
        if call.bytes.count > 16*1024*1024 { call.failure="Response too large"; dataTask.cancel();return }
        guard call.stream, let response=dataTask.response as? HTTPURLResponse,(200..<300).contains(response.statusCode) else { return }
        // Keep an incomplete UTF-8 character for the next network packet.
        for remainder in 0...min(3,call.bytes.count) {
            if let text=String(data:call.bytes.dropLast(remainder),encoding:.utf8) {
                if !text.isEmpty { send?(call.id,["chunk":text]) }
                call.bytes=Data(call.bytes.suffix(remainder));return
            }
        }
        call.failure="Invalid UTF-8 in stream";dataTask.cancel()
    }
    func urlSession(_ session:URLSession,task:URLSessionTask,didCompleteWithError error:Error?) {
        guard let call=calls.removeValue(forKey:task.taskIdentifier) else { return }
        guard let response=task.response as? HTTPURLResponse,error == nil,let body=String(data:call.bytes,encoding:.utf8) else {
            send?(call.id,["error":call.failure ?? error?.localizedDescription ?? "Incomplete response"]);return
        }
        var headers=[String:String]()
        for (k,v) in response.allHeaderFields { headers[String(describing:k).lowercased()]=String(describing:v) }
        let result:Map=["status":response.statusCode,"headers":headers,"body":body]
        send?(call.id,["result":result])
    }
}
