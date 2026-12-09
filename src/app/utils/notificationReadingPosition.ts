export type NotificationListFilters = {
  filter: "all" | "unread" | "pending" | "completed";
  startDate: string;
  endDate: string;
  typeFilter: string;
  senderFilter: string;
};

export type NotificationReadingPosition = {
  scrollTop: number;
  anchors: Array<{ id: string; offset: number }>;
  focusId?: string;
};

/** UI state only. Never retain notification bodies or API responses in this cache. */
export type NotificationReadingState = {
  filters: NotificationListFilters;
  position: NotificationReadingPosition | null;
};

export function createNotificationReadingState(): NotificationReadingState {
  return { filters: { filter: "all", startDate: "", endDate: "", typeFilter: "all", senderFilter: "all" }, position: null };
}

/** The first surviving nearby row wins when the viewed unread row has disappeared. */
export function notificationRestoreTarget(
  position: NotificationReadingPosition,
  rows: readonly { id: string; offset: number }[],
  scrollTop: number,
) {
  for (const anchor of position.anchors) {
    const row = rows.find(item => item.id === anchor.id);
    if (row) return { scrollTop: Math.max(0, scrollTop + row.offset - anchor.offset), anchorId: row.id };
  }
  return { scrollTop: Math.max(0, position.scrollTop), anchorId: rows[0]?.id };
}
