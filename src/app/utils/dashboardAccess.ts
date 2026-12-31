import type { ViewKey } from "../components/Layout";
import type { User } from "../store";
import { permissionStateForUser } from "./permissions";

export function canAccessDashboard(user: User): boolean {
  return user?.role === "admin" || user?.role === "staff" || user?.role === "finance";
}

/** The business dashboard stays separate from the staff member's personal home. */
export function canAccessAdminDashboard(user: User): boolean {
  return user?.role === "admin";
}

/** Daily management remains readable to staff under the existing menu policy. */
export function resolveDashboardView(requestedView: ViewKey, user: User): ViewKey {
  if (requestedView === "serviceTrial" && (user?.role !== "admin" || user.username !== "admin")) {
    return canAccessDashboard(user) ? "dashboard" : "daily";
  }
  if (requestedView === "fishAnalysis" && user?.role !== "admin") {
    return canAccessDashboard(user) ? "dashboard" : "daily";
  }
  // Gate both navigation and customer loading when the account changes.
  if ((requestedView === "pointsShop" || requestedView === "voucherWallet") && !permissionStateForUser(user).permissions.customers.update) {
    return canAccessDashboard(user) ? "dashboard" : "daily";
  }
  return requestedView === "dashboard" && !canAccessDashboard(user)
    ? "daily"
    : requestedView;
}
