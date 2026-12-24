import UIKit
import WebKit
import CoreLocation
import AVFoundation

/// 琼摩导航 iOS 壳：WKWebView + 定位 + 中文语音 + 震动 + 跨域 HTTP
final class ViewController: UIViewController, WKScriptMessageHandler, CLLocationManagerDelegate {

    private var webView: WKWebView!
    private let locManager = CLLocationManager()
    private let synth = AVSpeechSynthesizer()
    private var lastFixTime: TimeInterval = 0

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.05, green: 0.07, blue: 0.09, alpha: 1)

        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        // 允许从 file:// 读取本地资源（离线路网 graph.bin / json 数据）
        cfg.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")
        cfg.setValue(true, forKey: "allowUniversalAccessFromFileURLs")

        let ucc = WKUserContentController()
        ucc.addUserScript(WKUserScript(source: Self.bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.add(self, name: "nav")
        cfg.userContentController = ucc

        webView = WKWebView(frame: view.bounds, configuration: cfg)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.scrollView.bounces = false
        webView.scrollView.isScrollEnabled = false
        webView.backgroundColor = view.backgroundColor
        webView.isOpaque = false
        webView.allowsBackForwardNavigationGestures = false
        view.addSubview(webView)

        guard let idx = Bundle.main.url(forResource: "index", withExtension: "html", subdirectory: "Web") else {
            print("未找到内置 Web 资源")
            return
        }
        webView.loadFileURL(idx, allowingReadAccessTo: idx.deletingLastPathComponent())

        locManager.delegate = self
        locManager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        locManager.distanceFilter = 1
        locManager.activityType = .automotiveNavigation
        locManager.pausesLocationUpdatesAutomatically = false
        locManager.requestWhenInUseAuthorization()

        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio, options: [.duckOthers, .allowBluetooth])
        try? AVAudioSession.sharedInstance().setActive(true)
    }

    // MARK: - JS 桥

    private static let bridgeJS = """
    (function(){
      function post(action, payload){ try{ window.webkit.messageHandlers.nav.postMessage({action:action,payload:payload||{}}); }catch(e){} }
      window.NativeNav = {
        speak: function(t){ post('speak', {text:String(t==null?'':t)}); },
        vibrate: function(ms){ post('vibrate', {ms:Number(ms)||100}); },
        startLocation: function(){ post('startLocation', {}); },
        stopLocation: function(){ post('stopLocation', {}); },
        keepAwake: function(on){ post('keepAwake', {on: !!on}); },
        httpPost: function(id, url, body){ post('http', {id:id, url:url, method:'POST', body:body}); },
        httpGet: function(id, url){ post('http', {id:id, url:url, method:'GET'}); },
        getInsets: function(){ return '0,0'; },
        getVersion: function(){ return '1.0.0'; },
        openSystemLocationSettings: function(){ post('openLocationSettings', {}); }
      };
    })();
    """

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let dict = message.body as? [String: Any], let action = dict["action"] as? String else { return }
        let p = dict["payload"] as? [String: Any] ?? [:]

        switch action {
        case "speak":
            speak(p["text"] as? String ?? "")
        case "vibrate":
            UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        case "startLocation":
            startLocation()
        case "stopLocation":
            locManager.stopUpdatingLocation()
        case "keepAwake":
            UIApplication.shared.isIdleTimerDisabled = (p["on"] as? Bool) ?? false
        case "http":
            let id = p["id"] as? Int ?? 0
            let url = p["url"] as? String ?? ""
            let method = p["method"] as? String ?? "GET"
            let body = p["body"] as? String
            httpRequest(id: id, url: url, method: method, body: body)
        case "openLocationSettings":
            if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
        default:
            break
        }
    }

    // MARK: - 语音

    private var zhVoice: AVSpeechSynthesisVoice? {
        AVSpeechSynthesisVoice.speechVoices().first { $0.language.hasPrefix("zh-CN") }
            ?? AVSpeechSynthesisVoice(language: "zh-CN")
    }

    private var speakCount = 0

    private func speak(_ text: String) {
        guard !text.isEmpty else { return }
        if speakCount > 3 { return }          // 播报积压时丢弃，避免延迟过大
        speakCount += 1
        let u = AVSpeechUtterance(string: text)
        u.voice = zhVoice
        u.rate = 0.5
        u.pitchMultiplier = 1.0
        u.volume = 1.0
        synth.speak(u)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            self?.speakCount = max(0, (self?.speakCount ?? 1) - 1)
        }
    }

    // MARK: - 定位

    private func startLocation() {
        switch locManager.authorizationStatus {
        case .notDetermined:
            locManager.requestWhenInUseAuthorization()
        case .denied, .restricted:
            push("window.__onProvider && window.__onProvider('定位权限被拒绝，请在系统设置中允许「琼摩导航」使用定位')")
        default:
            locManager.startUpdatingLocation()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus == .authorizedWhenInUse || manager.authorizationStatus == .authorizedAlways {
            manager.startUpdatingLocation()
        }
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let loc = locations.last else { return }
        let now = Date().timeIntervalSince1970
        if now - lastFixTime < 0.6 { return }
        lastFixTime = now
        let json = String(format: "{\"lat\":%.7f,\"lon\":%.7f,\"acc\":%.1f,\"speed\":%.2f,\"heading\":%.1f,\"ts\":%d}",
                          loc.coordinate.latitude, loc.coordinate.longitude,
                          max(0, loc.horizontalAccuracy), max(0, loc.speed),
                          max(0, loc.course), Int(now * 1000))
        push("window.__onLocation && window.__onLocation(\(json))")
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        print("定位失败: \(error.localizedDescription)")
    }

    // MARK: - HTTP（绕过 file:// 的跨域限制）

    private func httpRequest(id: Int, url: String, method: String, body: String?) {
        guard let u = URL(string: url) else { return }
        var req = URLRequest(url: u)
        req.httpMethod = method
        req.timeoutInterval = 40
        req.setValue("QiongMoNav/1.0 (iOS)", forHTTPHeaderField: "User-Agent")
        req.setValue("application/json, text/plain, */*", forHTTPHeaderField: "Accept")
        if let b = body {
            req.httpBody = b.data(using: .utf8)
            req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        }
        URLSession.shared.dataTask(with: req) { data, resp, err in
            let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
            var text = ""
            if let d = data, let s = String(data: d, encoding: .utf8) { text = s }
            if text.isEmpty, let e = err { text = e.localizedDescription }
            let quoted: String
            if let d = try? JSONSerialization.data(withJSONObject: [text], options: []),
               let s = String(data: d, encoding: .utf8) {
                quoted = String(s.dropFirst().dropLast())
            } else { quoted = "\"\"" }
            DispatchQueue.main.async {
                self.push("window.__httpResult && window.__httpResult(\(id), \(code), \(quoted))")
            }
        }.resume()
    }

    private func push(_ js: String) {
        DispatchQueue.main.async {
            self.webView.evaluateJavaScript(js, completionHandler: nil)
        }
    }

    override var prefersStatusBarHidden: Bool { false }
    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }
}
