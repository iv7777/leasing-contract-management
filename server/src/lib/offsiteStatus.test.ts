import { test } from "node:test";
import assert from "node:assert/strict";
import { parseOffsiteStatus, OFFSITE_OVERDUE_HOURS } from "./offsiteStatus.js";

const NOW = new Date("2026-11-28T12:00:00.000Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3600 * 1000).toISOString();

test("no status file means off-site backup is not configured (and not 'overdue')", () => {
  for (const raw of [null, undefined, "garbage", 42]) {
    const s = parseOffsiteStatus(raw, NOW);
    assert.equal(s.configured, false);
    assert.equal(s.overdue, false);
    assert.equal(s.state, null);
  }
});

test("a healthy recent success is configured and not overdue", () => {
  const s = parseOffsiteStatus(
    {
      provider: "Cloudflare R2", bucket: "lcm-backups", state: "succeeded", configuredAt: hoursAgo(500),
      lastAttemptAt: hoursAgo(9), lastSuccessAt: hoursAgo(9), snapshotCount: 12, repositorySizeBytes: 5528,
      newestSnapshotAt: "2026-11-28T02:00:03.123456789Z",
    },
    NOW,
  );
  assert.equal(s.configured, true);
  assert.equal(s.state, "succeeded");
  assert.equal(s.overdue, false);
  assert.equal(s.snapshotCount, 12);
  assert.equal(s.newestSnapshotAt, "2026-11-28T02:00:03.123Z"); // nanoseconds normalized
});

test("a last success older than the threshold is overdue even if the last attempt 'succeeded' long ago", () => {
  const s = parseOffsiteStatus({ state: "succeeded", configuredAt: hoursAgo(900), lastSuccessAt: hoursAgo(OFFSITE_OVERDUE_HOURS + 1) }, NOW);
  assert.equal(s.overdue, true);
});

test("a failed run after a recent success is not yet overdue, and keeps its message", () => {
  const s = parseOffsiteStatus({ state: "failed", message: "Failed while uploading", configuredAt: hoursAgo(900), lastSuccessAt: hoursAgo(20) }, NOW);
  assert.equal(s.state, "failed");
  assert.equal(s.message, "Failed while uploading");
  assert.equal(s.overdue, false);
});

test("a fresh setup that has never succeeded is only overdue once the grace period passes", () => {
  assert.equal(parseOffsiteStatus({ state: "pending", configuredAt: hoursAgo(2) }, NOW).overdue, false);
  assert.equal(parseOffsiteStatus({ state: "pending", configuredAt: hoursAgo(50) }, NOW).overdue, true);
});

test("unknown states and malformed fields are dropped rather than trusted", () => {
  const s = parseOffsiteStatus({ state: "exploded", snapshotCount: "many", lastSuccessAt: "not a date", bucket: 7 }, NOW);
  assert.equal(s.state, null);
  assert.equal(s.snapshotCount, null);
  assert.equal(s.lastSuccessAt, null);
  assert.equal(s.bucket, null);
});
