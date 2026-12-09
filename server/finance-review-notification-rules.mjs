import { isPersonnelAccountEnabled } from "./personnel-rules.mjs";

// Notification assignment follows the finance job. Administrator access to
// finance tools remains unchanged and does not make them the assigned reviewer.
export function receivesFinanceReviewNotifications(account = {}) {
  return account?.accessRole === "finance" && isPersonnelAccountEnabled(account);
}

// Very early pending records may predate notificationRole; preserve explicit
// requester results while treating those unassigned pending records as work.
export function isFinanceReviewNotification(notification = {}) {
  return notification.type === "payment_proof" && (notification.notificationRole === "approver" ||
    notification.status === "pending" && notification.notificationRole !== "requester");
}
