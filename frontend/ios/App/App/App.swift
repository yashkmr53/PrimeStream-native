import SwiftUI
import Capacitor

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate
    @ObservedObject private var immersiveState = ImmersiveState.shared

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea(.all)
                .statusBarHidden(immersiveState.isImmersive)
                .persistentSystemOverlays(immersiveState.isImmersive ? .hidden : .automatic)
                .onOpenURL { url in
                    SceneDelegateProxy.shared.handle(openURL: url)
                }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    SceneDelegateProxy.shared.handle(userActivity: activity)
                }
        }
    }
}
