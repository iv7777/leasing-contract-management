import fs from "node:fs";
import path from "node:path";

/** How long without a successful off-site backup before the Backups page
 * flags it as overdue (a daily job, plus a day of slack for a late run). */
export const OFFSITE_OVERDUE_HOURS = 36;

export type OffsiteState = "pending" | "running" | "succeeded" | "warning" | "failed";

export interface OffsiteStatusDto {
  /** false when the off-site job has never been set up on this server. */
  configured: boolean;
  provider: string | null;
  bucket: string | null;
  /** Structured schedule/retention so the web page can word them in the viewer's language. */
  scheduleTime: string | null;
  scheduleTimezone: string | null;
  keepDaily: number | null;
  keepWeekly: number | null;
  keepMonthly: number | null;
  state: OffsiteState | null;
  /** English fallback text; prefer messageCode (translated by the web page) when present. */
  message: string | null;
  messageCode: string | null;
  messageParam: string | null;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  snapshotCount: number | null;
  oldestSnapshotAt: string | null;
  newestSnapshotAt: string | null;
  repositorySizeBytes: number | null;
  /** True when the last success is older than OFFSITE_OVERDUE_HOURS (or there
   * has never been one for long enough) — i.e. the nightly job isn't running. */
  overdue: boolean;
}

export function offsiteStatusPath(): string {
  if (process.env.OFFSITE_STATUS_FILE) return process.env.OFFSITE_STATUS_FILE;
  const dbPath = process.env.DATABASE_PATH ?? "./data/app.db";
  return path.join(path.dirname(dbPath), "offsite-status.json");
}

const STATES: readonly string[] = ["pending", "running", "succeeded", "warning", "failed"];

const str = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Normalizes any parseable timestamp (restic emits nanosecond precision) to ISO. */
const iso = (v: unknown): string | null => {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Pure: turns the (untrusted, possibly absent) JSON written by
 * deploy/offsite-backup.sh into the DTO the Backups page renders. */
export function parseOffsiteStatus(raw: unknown, now: Date = new Date()): OffsiteStatusDto {
  if (!raw || typeof raw !== "object") {
    return {
      configured: false, provider: null, bucket: null, scheduleTime: null, scheduleTimezone: null, keepDaily: null,
      keepWeekly: null, keepMonthly: null, state: null, message: null, messageCode: null, messageParam: null,
      lastAttemptAt: null, lastSuccessAt: null, snapshotCount: null, oldestSnapshotAt: null, newestSnapshotAt: null,
      repositorySizeBytes: null, overdue: false,
    };
  }
  const r = raw as Record<string, unknown>;
  const lastSuccessAt = iso(r.lastSuccessAt);
  const configuredAt = iso(r.configuredAt);
  // Reference point for "overdue": the last success, or — if there never
  // was one — when it was set up, so a brand-new setup isn't flagged at once.
  const since = lastSuccessAt ?? configuredAt;
  const overdue = since ? now.getTime() - new Date(since).getTime() > OFFSITE_OVERDUE_HOURS * 3600 * 1000 : false;
  return {
    configured: true,
    provider: str(r.provider),
    bucket: str(r.bucket),
    scheduleTime: str(r.scheduleTime),
    scheduleTimezone: str(r.scheduleTimezone),
    keepDaily: num(r.keepDaily),
    keepWeekly: num(r.keepWeekly),
    keepMonthly: num(r.keepMonthly),
    state: typeof r.state === "string" && STATES.includes(r.state) ? (r.state as OffsiteState) : null,
    message: str(r.message),
    messageCode: str(r.messageCode),
    messageParam: str(r.messageParam),
    lastAttemptAt: iso(r.lastAttemptAt),
    lastSuccessAt,
    snapshotCount: num(r.snapshotCount),
    oldestSnapshotAt: iso(r.oldestSnapshotAt),
    newestSnapshotAt: iso(r.newestSnapshotAt),
    repositorySizeBytes: num(r.repositorySizeBytes),
    overdue,
  };
}

export function readOffsiteStatus(now: Date = new Date()): OffsiteStatusDto {
  let raw: unknown = null;
  try {
    raw = JSON.parse(fs.readFileSync(offsiteStatusPath(), "utf8"));
  } catch {
    // Missing or unreadable file == off-site backup not set up (or not yet reporting).
  }
  return parseOffsiteStatus(raw, now);
}
