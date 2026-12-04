import SwiftUI
import UIKit
import Capacitor

public final class ImmersiveState: ObservableObject {
    public static let shared = ImmersiveState()
    @Published public var isImmersive: Bool = false
    @Published public var lockLandscape: Bool = false
    private init() {}
}

public final class PrimeStreamBridgeViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(ImmersiveModePlugin())
    }

    override open var prefersStatusBarHidden: Bool {
        ImmersiveState.shared.isImmersive || super.prefersStatusBarHidden
    }

    override open var prefersHomeIndicatorAutoHidden: Bool {
        ImmersiveState.shared.isImmersive || super.prefersHomeIndicatorAutoHidden
    }

    override open var supportedInterfaceOrientations: UIInterfaceOrientationMask {
        if ImmersiveState.shared.lockLandscape && UIDevice.current.userInterfaceIdiom == .phone {
            return .landscape
        }
        return super.supportedInterfaceOrientations
    }
}

@objc(ImmersiveModePlugin)
public final class ImmersiveModePlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "ImmersiveModePlugin"
    public let jsName = "ImmersiveMode"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "setImmersive", returnType: CAPPluginReturnPromise)
    ]

    @objc func setImmersive(_ call: CAPPluginCall) {
        let enabled = call.getBool("enabled") ?? false
        let landscape = call.getBool("landscape") ?? false

        DispatchQueue.main.async {
            let isPhone = UIDevice.current.userInterfaceIdiom == .phone
            ImmersiveState.shared.isImmersive = enabled
            ImmersiveState.shared.lockLandscape = enabled && landscape && isPhone

            if let capVC = self.bridge?.viewController as? CAPBridgeViewController {
                capVC.setStatusBarVisible(!enabled)
                capVC.setNeedsStatusBarAppearanceUpdate()
                capVC.setNeedsUpdateOfHomeIndicatorAutoHidden()
                if isPhone {
                    capVC.setNeedsUpdateOfSupportedInterfaceOrientations()
                    if #available(iOS 16.0, *), let windowScene = capVC.view.window?.windowScene {
                        let mask: UIInterfaceOrientationMask = (enabled && landscape) ? .landscape : .allButUpsideDown
                        windowScene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
                    }
                }
            }
            call.resolve()
        }
    }
}

public struct CapacitorView: UIViewControllerRepresentable {
    public func makeUIViewController(context: Context) -> CAPBridgeViewController {
        PrimeStreamBridgeViewController()
    }

    public func updateUIViewController(_ vc: CAPBridgeViewController, context: Context) {}
}
