import type { User } from "../store";

export type FinanceOrderOpenRequest = {
  orderId: string;
  siteId: string;
  viewerKey: string;
  requestId: number;
};

export function financeNavigationViewerKey(user: User): string {
  if (!user) return "";
  return JSON.stringify([
    user.username, user.role, [...new Set(user.visibleSiteIds ?? [])].sort(),
    user.account?.username, user.account?.accessRole, user.account?.accountEnabled,
  ]);
}

export function buildFinanceOrderNavigation(input: {
  orderId: string;
  requestedSiteId?: string;
  cachedOrderSiteId?: string;
  activeSiteId: string;
  viewerKey: string;
  requestId: number;
  canReview: boolean;
  canAccessSite: (siteId: string) => boolean;
}): FinanceOrderOpenRequest | null {
  const orderId = input.orderId.trim();
  const siteId = (input.requestedSiteId ?? input.cachedOrderSiteId ?? input.activeSiteId).trim();
  if (!input.canReview || !input.viewerKey || !orderId || !siteId || !input.canAccessSite(siteId)) return null;
  return { orderId, siteId, viewerKey: input.viewerKey, requestId: input.requestId };
}

/** Resolve only against the current viewer's freshly loaded finance overview. */
export function resolveFinanceOrderNavigation(request: FinanceOrderOpenRequest, context: {
  viewerKey: string;
  siteId: string;
  canReview: boolean;
  orders: ReadonlyArray<{ id: string; siteId: string }> | null;
}): "wait" | "denied" | "missing" | "open" {
  if (!context.canReview || request.viewerKey !== context.viewerKey || request.siteId !== context.siteId) return "denied";
  if (context.orders === null) return "wait";
  return context.orders.some(order => order.id === request.orderId && order.siteId === request.siteId) ? "open" : "missing";
}
