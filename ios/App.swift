import UIKit
import WebKit
import UniformTypeIdentifiers
import UserNotifications

@main
final class App: UIResponder, UIApplicationDelegate {
    var window:UIWindow?
    func application(_ application:UIApplication,didFinishLaunchingWithOptions options:[UIApplication.LaunchOptionsKey:Any]?) -> Bool {
        window=UIWindow(frame:UIScreen.main.bounds)
        window?.rootViewController=Workbench()
        window?.makeKeyAndVisible()
        return true
    }
}

final class Workbench:UIViewController,WKScriptMessageHandler,WKNavigationDelegate,WKUIDelegate,UIDocumentPickerDelegate {
    private let home=Bundle.main.resourceURL!.appendingPathComponent("web/index.html")
    private let network=Network()
    private let io=DispatchQueue(label:"workspace")
    private var web:WKWebView!
    private var pickerID:String?
    private var exportDir:URL?
    override var preferredStatusBarStyle:UIStatusBarStyle { .lightContent }
    override func viewDidLoad(){
        super.viewDidLoad()
        view.backgroundColor=UIColor(white:0.035,alpha:1)
        let config=WKWebViewConfiguration()
        config.userContentController.add(self,name:"axy")
        web=WKWebView(frame:.zero,configuration:config)
        web.isOpaque=false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces=false
        web.navigationDelegate=self;web.uiDelegate=self
        view.addSubview(web);web.translatesAutoresizingMaskIntoConstraints=false
        let safe=view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([web.topAnchor.constraint(equalTo:safe.topAnchor),web.leadingAnchor.constraint(equalTo:safe.leadingAnchor),web.trailingAnchor.constraint(equalTo:safe.trailingAnchor),web.bottomAnchor.constraint(equalTo:view.keyboardLayoutGuide.topAnchor)])
        network.send={ [weak self] id,fields in self?.reply(id,fields) }
        web.loadFileURL(home,allowingReadAccessTo:home.deletingLastPathComponent())
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
        let url=action.request.url
        let allowed=action.targetFrame?.isMainFrame == true ? url?.standardizedFileURL == home.standardizedFileURL : ["about:blank","about:srcdoc"].contains(url?.absoluteString ?? "")
        decisionHandler(allowed ? .allow : .cancel)
    }
    private func reply(_ id:String,_ fields:Map){
        guard web.url?.standardizedFileURL == home.standardizedFileURL else { return }
        var data=fields;data["id"]=id
        web.callAsyncJavaScript("window.__axy(message)",arguments:["message":data],in:nil,in:.page,completionHandler:nil)
    }
    func userContentController(_ controller:WKUserContentController,didReceive message:WKScriptMessage){
        guard message.frameInfo.isMainFrame, message.webView === web,web.url?.standardizedFileURL == home.standardizedFileURL,
            let data=message.body as? Map,let id=data["id"] as? String,let op=data["op"] as? String,let args=data["args"] as? Map else { return }
        do {
            switch op {
            case "request": try network.start(id,args)
            case "cancel": network.cancel(try string(args,"id"));reply(id,["result":true])
            case "haptic": UIImpactFeedbackGenerator(style:.light).impactOccurred();reply(id,["result":true])
            case "secretGet","secretSet","files","read","write","delete":
                io.async { [weak self] in
                    let result:Map
                    do { let value = try op.hasPrefix("secret") ? vault(op,args) : Workspace.perform(op,args); result=["result":value] }
                    catch { result=["error":error.localizedDescription] }
                    DispatchQueue.main.async { self?.reply(id,result) }
                }
            case "pick","saveAs":
                guard pickerID == nil,presentedViewController == nil else { throw Failure("Another dialog is open") }
                let picker:UIDocumentPickerViewController
                if op == "pick" { picker=UIDocumentPickerViewController(forOpeningContentTypes:[.folder],asCopy:false) }
                else {
                    let name=try string(args,"name")
                    guard !name.contains("/"), !["",".",".."].contains(name) else { throw Failure("Invalid filename") }
                    let dir=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    try FileManager.default.createDirectory(at:dir,withIntermediateDirectories:true)
                    let url=dir.appendingPathComponent(name)
                    try string(args,"content").write(to:url,atomically:true,encoding:.utf8)
                    exportDir=dir;picker=UIDocumentPickerViewController(forExporting:[url],asCopy:true)
                }
                pickerID=id;picker.delegate=self;present(picker,animated:true)
            case "notify":
                let content=UNMutableNotificationContent();content.title=try string(args,"title");content.body=try string(args,"body")
                Task { do {
                    let center=UNUserNotificationCenter.current()
                    let ok=try await center.requestAuthorization(options:[.alert,.sound])
                    if ok { try await center.add(UNNotificationRequest(identifier:id,content:content,trigger:nil)) }
                    reply(id,["result":ok])
                } catch { reply(id,["error":error.localizedDescription]) } }
            default: throw Failure("Unsupported device action")
            }
        } catch { reply(id,["error":error.localizedDescription]) }
    }
    func documentPickerWasCancelled(_ controller:UIDocumentPickerViewController){documentPicker(controller,didPickDocumentsAt:[])}
    func documentPicker(_ controller:UIDocumentPickerViewController,didPickDocumentsAt urls:[URL]){
        guard let id=pickerID else {return};pickerID=nil
        if let dir=exportDir {try? FileManager.default.removeItem(at:dir);exportDir=nil;reply(id,["result":!urls.isEmpty]);return}
        guard let url=urls.first else {reply(id,["result":NSNull()]);return}
        do {reply(id,["result":try Workspace.remember(url)])}catch{reply(id,["error":error.localizedDescription])}
    }
    func webView(_ webView:WKWebView,runJavaScriptConfirmPanelWithMessage message:String,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping (Bool)->Void){
        guard frame.isMainFrame,presentedViewController == nil else { completionHandler(false);return }
        let alert=UIAlertController(title:"AxyHarness",message:message,preferredStyle:.alert)
        alert.addAction(UIAlertAction(title:"Cancel",style:.cancel){_ in completionHandler(false)})
        alert.addAction(UIAlertAction(title:"Confirm",style:.default){_ in completionHandler(true)})
        present(alert,animated:true)
    }
    func webView(_ webView:WKWebView,runJavaScriptTextInputPanelWithPrompt prompt:String,defaultText:String?,initiatedByFrame frame:WKFrameInfo,completionHandler:@escaping (String?)->Void){
        guard frame.isMainFrame,presentedViewController == nil else {completionHandler(nil);return}
        let alert=UIAlertController(title:prompt,message:nil,preferredStyle:.alert)
        alert.addTextField { $0.text=defaultText }
        alert.addAction(UIAlertAction(title:"Cancel",style:.cancel){_ in completionHandler(nil)})
        alert.addAction(UIAlertAction(title:"OK",style:.default){[weak alert] _ in completionHandler(alert?.textFields?.first?.text)})
        present(alert,animated:true)
    }
}
