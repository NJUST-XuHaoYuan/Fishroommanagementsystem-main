import type { Role } from "../store";

/** Staff and finance accounts use the same sales permission for membership links. */
export function canManageMiniMemberships(role: Role | undefined, canCreateOrders: boolean) {
  return role === "admin" || ((role === "staff" || role === "finance") && canCreateOrders);
}
