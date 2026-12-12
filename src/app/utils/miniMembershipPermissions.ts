import type { Role } from "../store";

/** Membership association is a sales action; finance bits do not grant it. */
export function canManageMiniMemberships(role: Role | undefined, canCreateOrders: boolean) {
  return role === "admin" || (role === "staff" && canCreateOrders);
}
