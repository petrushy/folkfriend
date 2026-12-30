import UIKit
import Capacitor

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        #if DEBUG
        let arguments = ProcessInfo.processInfo.arguments
        let liveTest = arguments.contains("--live-test") || connectionOptions.shortcutItem?.type == liveShortcut
        #if targetEnvironment(simulator)
        let preview = arguments.contains("--activity-test")
        #else
        let preview = false
        #endif
        if arguments.contains("--stereo-test") || preview || liveTest {
            window?.rootViewController = StereoTestController(liveTest: liveTest)
        }
        #endif
        if window?.rootViewController == nil {
            window?.rootViewController = FolkFriendBridge()
        }
        window?.makeKeyAndVisible()
        openLiveView(connectionOptions.urlContexts)

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    #if DEBUG
    private let liveShortcut = "io.github.petrushy.folkfriend.live-test"

    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        guard shortcutItem.type == liveShortcut, let root = window?.rootViewController,
              root.presentedViewController == nil, !(root is StereoTestController) else {
            completionHandler(false)
            return
        }
        let controller = StereoTestController(liveTest: true)
        controller.modalPresentationStyle = .fullScreen
        root.present(controller, animated: true) { completionHandler(true) }
    }
    #endif

    // A tap on the Live Activity (TuneWidget.swift).
    private func openLiveView(_ contexts: Set<UIOpenURLContext>) {
        guard contexts.contains(where: { $0.url.scheme == "folkfriend" && $0.url.host == "live" }) else { return }
        SessionCapturePlugin.openLiveView()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        openLiveView(URLContexts)
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }
}
