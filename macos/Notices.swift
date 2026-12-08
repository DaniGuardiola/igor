// Notifications: an assistant waits for an OK, or wrote by itself, and nobody is looking at igor.
import AppKit
import UserNotifications

final class Notices: NSObject, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    /// with the page to show
    private let onOpen: (String) -> Void

    init(onOpen: @escaping (String) -> Void) {
        self.onOpen = onOpen
        super.init()
        center.delegate = self
    }

    /// macOS asks the person whether it may the first time, so when there is something to tell and not before.
    func show(_ news: [News]) {
        if news.isEmpty { return }
        center.requestAuthorization(options: [.alert, .sound]) { [center] allowed, _ in
            guard allowed else { return }
            for item in news {
                let content = UNMutableNotificationContent()
                content.title = item.headline
                content.body = item.text
                content.sound = .default
                content.threadIdentifier = item.path
                content.userInfo = ["path": item.path]
                center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: nil))
            }
        }
    }

    func withdraw(_ ids: [String]) { if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) } }
    func withdrawAll() { center.removeAllDeliveredNotifications() }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let path = response.notification.request.content.userInfo["path"] as? String
        DispatchQueue.main.async { [self] in
            if let path, path.hasPrefix("/") { onOpen(path) }
            done()
        }
    }
}
