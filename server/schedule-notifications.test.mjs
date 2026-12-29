import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { pendingScheduleApprovals, recordScheduleApproval, REST_NOTICE } from "./schedule-notifications.mjs";
import { startRosterFixture } from "./test-support/roster-fixture.mjs";

const example = () => ({
  id: randomUUID(), personId: "p1", name: "小林", siteId: "nanjing", week: "2026-12-28",
  addDates: ["2026-12-29", "2027-01-02"], removeDates: ["2026-12-31"],
  status: "pending", createdAt: new Date().toISOString(), reason: "仅限申请人与管理员查看",
});

test("a request with no enabled administrator cannot silently lose its approval", async () => {
  const admin = { id: "p0", accessRole: "admin", username: "lead" };
  await assert.rejects(recordScheduleApproval(null, "main", [{ ...admin, accountEnabled: false },
    { ...admin, id: "p2", employmentStatus: "resigned" }, { ...admin, id: "p3", accessRole: "finance" }], example()),
  { statusCode: 409 });
});

test("PostgreSQL rest inbox routes keep reasons private, tasks unique and results atomic", {
  skip: !process.env.FISHROOM_TEST_REAL_POSTGRES,
}, async t => {
  const { pool, request, login } = await startRosterFixture(t, fixture => {
    fixture.notifications = [];
    fixture.personnel[3].accessRole = "admin";
    Object.assign(fixture.personnel[4], { accessRole: "admin", accountEnabled: false });
  });
  const [admin, applicant, finance, second] = await Promise.all([0, 1, 2, 3].map(login));
  const application = example();
  const path = "/api/notifications";
  const inbox = async (token, suffix = "") => {
    const result = await request(path + suffix, token);
    assert.equal(result.status, 200);
    assert.match(result.cache, /no-store/);
    return result.body;
  };
  const notices = async token => (await inbox(token)).notifications.filter(n => n.type === REST_NOTICE);
  const record = async (item, rollback = false) => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const { rows: [{ personnel }] } = await client.query("SELECT data->'personnel' AS personnel FROM app_state WHERE id='main' FOR UPDATE");
      await client.query(`INSERT INTO app_schedule_data(state_id,period,data) VALUES ('main',$1,$2)
        ON CONFLICT (state_id,period) DO UPDATE SET data=EXCLUDED.data`, ["rest-request:" + item.id, item]);
      await recordScheduleApproval(client, "main", personnel, item);
      await client.query(rollback ? "ROLLBACK" : "COMMIT");
    } catch (error) {
      await client.query("ROLLBACK"); throw error;
    } finally { client.release(); }
  };

  await record(application);
  await record(application);
  assert.equal((await notices(admin)).length, 1);
  const [pending] = await notices(admin);
  assert.equal(pending.canApprove, true);
  assert.match(pending.message, /改为休息 2026-12-29、2027-01-02/);
  assert.match(pending.message, /改为上班 2026-12-31/);
  assert.ok(!JSON.stringify(pending).includes(application.reason));
  assert.equal((await inbox(admin, "?countOnly=1")).unreadCount, 1);
  assert.equal((await notices(second)).length, 1);
  assert.equal((await notices(finance)).length, 0);
  assert.equal((await notices(applicant)).length, 0);
  const detail = "/detail?id=" + pending.id;
  assert.equal((await request(path + detail, second)).status, 404);
  assert.equal((await request(path + detail, applicant)).status, 404);
  const original = (await inbox(admin, detail)).notification.scheduleApproval;
  assert.equal(original.reason, application.reason);
  assert.deepEqual(original.addDates, application.addDates);
  assert.ok(!("personId" in original));

  const { rows: [{ personnel, notifications }] } = await pool.query(
    "SELECT data->'personnel' AS personnel, data->'notifications' AS notifications FROM app_state WHERE id='main'");
  assert.equal(notifications.length, 2);
  personnel[2].accessRole = "admin";
  const expanded = await pendingScheduleApprovals(pool, "main", personnel, notifications);
  assert.deepEqual(expanded.map(n => n.recipientPersonnelId).sort(), ["p0", "p2", "p3"]);
  await pool.query("UPDATE app_state SET data=jsonb_set(data, '{personnel,3,accessRole}', '\"staff\"') WHERE id='main'");
  const former = await login(3);
  assert.equal((await notices(former)).length, 0);
  assert.equal((await inbox(former, "?countOnly=1")).unreadCount, 0);

  const decision = { ...application, status: "approved", reviewerId: "p0", reviewedAt: new Date().toISOString() };
  await record(decision, true);
  assert.equal((await inbox(admin, detail)).notification.scheduleApproval.status, "pending");
  assert.equal((await notices(applicant)).length, 0);
  await record(decision);
  assert.equal((await inbox(admin, detail)).notification.canApprove, false);
  assert.equal((await inbox(admin)).unreadCount, 0);
  const receipts = await notices(applicant);
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].resolution, "approved");
  assert.equal((await inbox(applicant, "?countOnly=1")).unreadCount, 1);
  const receipt = (await inbox(applicant, "/detail?id=" + receipts[0].id)).notification;
  assert.equal(receipt.canApprove, false);
  assert.equal(receipt.scheduleApproval.reason, application.reason);
  const denied = example();
  await record(denied);
  await record({ ...denied, status: "rejected", reviewerId: "p0", reviewedAt: new Date().toISOString() });
  assert.deepEqual((await notices(applicant)).map(n => n.resolution).sort(), ["approved", "rejected"]);
});
