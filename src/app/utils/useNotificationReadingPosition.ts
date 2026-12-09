import { useCallback, useLayoutEffect, useRef } from "react";
import { notificationRestoreTarget, type NotificationReadingPosition, type NotificationReadingState } from "./notificationReadingPosition";

export function useNotificationReadingPosition(readingState: NotificationReadingState, ready: boolean, rowsVersion: readonly unknown[], dialogOpen: boolean) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pending = useRef<NotificationReadingPosition | null>(readingState.position);
  const actionPosition = useRef<NotificationReadingPosition | null>(null);
  const originalFocus = useRef<HTMLElement | null>(null);
  const isDialogOpen = useRef(dialogOpen); isDialogOpen.current = dialogOpen;
  const restoring = useRef(false);

  const scrollRegion = useCallback(() => rootRef.current?.closest<HTMLElement>('[data-testid="app-scroll-region"]')
    || document.scrollingElement as HTMLElement | null, []);
  const rowElements = () => Array.from(rootRef.current?.querySelectorAll<HTMLElement>('[data-notification-id]') || []);
  const viewportTop = (region: HTMLElement) => region === document.scrollingElement ? 0 : region.getBoundingClientRect().top;

  const capture = useCallback((focusId?: string) => {
    const root = rootRef.current;
    const region = scrollRegion();
    if (!root || !region) return null;
    const top = viewportTop(region);
    const rows = rowElements();
    const first = rows.findIndex(row => row.getBoundingClientRect().bottom > top);
    const near = first < 0 ? rows.slice(-3) : [...rows.slice(first, first + 5), ...rows.slice(Math.max(0, first - 2), first).reverse()];
    const snapshot = { scrollTop: region.scrollTop, anchors: near.map(row => ({ id: row.dataset.notificationId!, offset: row.getBoundingClientRect().top - top })), focusId };
    readingState.position = snapshot;
    return snapshot;
  }, [readingState, scrollRegion]);

  const restore = useCallback((snapshot: NotificationReadingPosition | null, focus = false) => {
    const root = rootRef.current;
    const region = scrollRegion();
    if (!snapshot || !root?.isConnected || !region) return;
    const rows = rowElements();
    const top = viewportTop(region);
    const target = notificationRestoreTarget(snapshot, rows.map(row => ({ id: row.dataset.notificationId!, offset: row.getBoundingClientRect().top - top })), region.scrollTop);
    restoring.current = true;
    region.scrollTop = target.scrollTop;
    if (focus) {
      const focusedRow = rows.find(row => row.dataset.notificationId === snapshot.focusId) || rows.find(row => row.dataset.notificationId === target.anchorId);
      const element = originalFocus.current?.isConnected ? originalFocus.current : focusedRow?.querySelector<HTMLElement>('button, a') || root;
      element.focus({ preventScroll: true });
    }
    restoring.current = false;
  }, [scrollRegion]);

  useLayoutEffect(() => {
    if (!ready || !pending.current) return;
    restore(pending.current);
    pending.current = null;
  }, [ready, rowsVersion, dialogOpen, restore]);

  useLayoutEffect(() => {
    const region = scrollRegion();
    if (!region) return;
    const onScroll = () => {
      if (!ready || restoring.current || isDialogOpen.current || pending.current) return;
      capture(readingState.position?.focusId);
    };
    region.addEventListener("scroll", onScroll, { passive: true });
    return () => region.removeEventListener("scroll", onScroll);
  }, [capture, readingState, ready, scrollRegion]);

  const beforeListChange = useCallback(() => {
    if (!pending.current && !isDialogOpen.current) pending.current = capture(readingState.position?.focusId);
  }, [capture, readingState]);
  const rememberAction = useCallback((target: EventTarget | null) => {
    if (!(target instanceof HTMLElement)) return;
    const action = target.closest<HTMLElement>('button, a');
    if (!action) return;
    const row = target.closest<HTMLElement>('[data-notification-id]');
    if (!row || !rootRef.current?.contains(row)) return;
    originalFocus.current = action;
    actionPosition.current = capture(row.dataset.notificationId);
    pending.current = actionPosition.current;
  }, [capture]);
  const onCloseAutoFocus = useCallback((event: Event) => {
    event.preventDefault();
    restore(actionPosition.current || readingState.position, true);
    pending.current = null;
    capture(actionPosition.current?.focusId);
    actionPosition.current = null;
  }, [capture, readingState, restore]);
  const clearPosition = useCallback(() => {
    readingState.position = null; pending.current = null; actionPosition.current = null;
  }, [readingState]);
  return { rootRef, rememberAction, beforeListChange, onCloseAutoFocus, clearPosition };
}
