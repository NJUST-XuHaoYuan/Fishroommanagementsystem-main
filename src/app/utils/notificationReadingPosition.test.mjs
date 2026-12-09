import test from "node:test";
import assert from "node:assert/strict";
import { createNotificationReadingState, notificationRestoreTarget } from "./notificationReadingPosition.ts";

test("return after the loading placeholder restores the same row offset", () => {
  const snapshot = { scrollTop: 2500, anchors: [{ id: "viewed", offset: 25 }] };
  assert.deepEqual(notificationRestoreTarget(snapshot, [{ id: "viewed", offset: 2525 }], 0), { scrollTop: 2500, anchorId: "viewed" });
});

test("removed unread row falls back to a surviving neighbor without jumping to the first row", () => {
  const snapshot = { scrollTop: 2500, anchors: [{ id: "viewed", offset: -40 }, { id: "next", offset: 160 }, { id: "previous", offset: -240 }] };
  assert.deepEqual(notificationRestoreTarget(snapshot, [{ id: "next", offset: -40 }, { id: "previous", offset: -240 }], 2500), { scrollTop: 2300, anchorId: "next" });
});

test("new notifications inserted above do not move the reader's current item", () => {
  const snapshot = { scrollTop: 2500, anchors: [{ id: "viewed", offset: 10 }] };
  assert.equal(notificationRestoreTarget(snapshot, [{ id: "new", offset: -2000 }, { id: "viewed", offset: 210 }], 2500).scrollTop, 2700);
});

test("when all anchor rows disappear, retain scroll offset and let the browser clamp to the new list", () => {
  assert.deepEqual(notificationRestoreTarget({ scrollTop: 2500, anchors: [{ id: "gone", offset: 0 }] }, [{ id: "other", offset: 10 }], 0), { scrollTop: 2500, anchorId: "other" });
});

test("new login context gets independent filters and no previous reading position", () => {
  const first = createNotificationReadingState();
  first.filters.filter = "unread";
  first.position = { scrollTop: 1000, anchors: [{ id: "n", offset: 0 }] };
  const second = createNotificationReadingState();
  assert.equal(second.filters.filter, "all");
  assert.equal(second.position, null);
  assert.deepEqual(createNotificationReadingState(), second);
});
