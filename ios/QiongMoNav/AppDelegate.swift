import UIKit

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        let w = UIWindow(frame: UIScreen.main.bounds)
        w.rootViewController = ViewController()
        w.backgroundColor = UIColor(red: 0.05, green: 0.07, blue: 0.09, alpha: 1)
        w.makeKeyAndVisible()
        window = w
        return true
    }
}
