// Notifications: an assistant waits for an OK, wrote by itself, or calls, and nobody is looking at igor.
import AppKit
import UserNotifications

final class Notices: NSObject, UNUserNotificationCenterDelegate {
    private let center = UNUserNotificationCenter.current()
    /// with the page to show
    private let onOpen: (String) -> Void
    /// not now, to this call
    private let onDecline: (String) -> Void
    private enum Call { static let category = "call", answer = "answer", decline = "decline" }

    init(onOpen: @escaping (String) -> Void, onDecline: @escaping (String) -> Void) {
        (self.onOpen, self.onDecline) = (onOpen, onDecline)
        super.init()
        center.delegate = self
        let buttons = [UNNotificationAction(identifier: Call.answer, title: "Answer", options: .foreground), UNNotificationAction(identifier: Call.decline, title: "Decline", options: .destructive)]
        center.setNotificationCategories([UNNotificationCategory(identifier: Call.category, actions: buttons, intentIdentifiers: [])])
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
                content.threadIdentifier = item.from
                content.userInfo = ["path": item.path]
                center.add(UNNotificationRequest(identifier: item.id, content: content, trigger: nil))
            }
        }
    }

    /// Without a sound: a phone may ring at the same time.
    func show(_ ring: Ring) {
        center.requestAuthorization(options: [.alert, .sound]) { [center] allowed, _ in
            guard allowed else { return }
            let content = UNMutableNotificationContent()
            content.title = "\(ring.from) is calling"
            content.body = ring.topic
            content.categoryIdentifier = Call.category
            content.userInfo = ["path": ring.path, "answer": ring.answer, "ring": ring.id]
            center.add(UNNotificationRequest(identifier: ring.id, content: content, trigger: nil))
        }
    }

    func withdraw(_ ids: [String]) { if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) } }
    func withdrawAll() { center.removeAllDeliveredNotifications() }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
        let info = response.notification.request.content.userInfo, pressed = response.actionIdentifier
        let path = info[pressed == Call.answer ? "answer" : "path"] as? String
        DispatchQueue.main.async { [self] in
            if pressed == Call.decline { if let id = info["ring"] as? String { onDecline(id) } } else if let path, path.hasPrefix("/") { onOpen(path) }
            done()
        }
    }
}
