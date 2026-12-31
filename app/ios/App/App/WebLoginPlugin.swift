import AuthenticationServices
import Capacitor
import UIKit

// Signing in to Google and Dropbox. Google refuses to sign anyone in inside an
// app's own web view, so the page is shown by iOS, over the app, which carries
// on listening underneath. See src/services/iosLogin.js.
@objc(WebLoginPlugin)
final class WebLoginPlugin: CAPPlugin, CAPBridgedPlugin, ASWebAuthenticationPresentationContextProviding {
    let identifier = "WebLoginPlugin"
    let jsName = "WebLogin"
    let pluginMethods: [CAPPluginMethod] = [CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise)]

    private var session: ASWebAuthenticationSession?

    // Resolves with the address the site sent the user back to.
    @objc func open(_ call: CAPPluginCall) {
        guard let url = call.getString("url").flatMap(URL.init(string:)), url.scheme == "https",
              let scheme = call.getString("scheme"), !scheme.isEmpty else {
            return call.reject("Not a sign-in address.", "invalid")
        }
        DispatchQueue.main.async {
            guard self.session == nil else { return call.reject("Sign-in is already open.", "busy") }
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
                DispatchQueue.main.async {
                    self.session = nil
                    if let callback {
                        call.resolve(["url": callback.absoluteString])
                    } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                        call.reject("Sign-in cancelled.", "cancelled")
                    } else {
                        call.reject(error?.localizedDescription ?? "Sign-in failed.", "failed")
                    }
                }
            }
            session.presentationContextProvider = self
            self.session = session
            if !session.start() {
                // The completion handler may not be called for this.
                self.session = nil
                call.reject("The sign-in page could not be opened.", "failed")
            }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        bridge?.viewController?.view.window ?? ASPresentationAnchor()
    }
}
