import { CronExpressionParser } from 'cron-parser';

const PREDEFINED = new Set(['@yearly', '@monthly', '@weekly', '@daily', '@hourly']);

function parseCron(cron, options) {
  if (/H/.test(cron.replace(/thu/gi, ''))) throw new Error(`Unsupported hashed cron field: ${cron}`);
  const trimmed = cron.trim();
  if (trimmed.startsWith('@') && !PREDEFINED.has(trimmed)) throw new Error(`Unsupported cron alias: ${cron}`);
  return CronExpressionParser.parse(cron, options);
}

// The ONLY import site for `cron-parser` — every other module (store, tests)
// depends on this `nextRunAt` surface, not on the dep directly, so the cron-parser
// API (v5 `CronExpressionParser.parse`) is isolated to one file and the rest of
// the server stays testable without it.
//
// Compute the next firing instant (epoch ms) for a schedule's `when`, evaluated
// from `fromMs`:
//   - `once`: a fixed absolute instant — `Date.parse(when.runAt)` regardless of
//     `fromMs` (firing is gated by the store's `due()`, not by recomputation).
//   - `cron`: the next occurrence STRICTLY AFTER `fromMs`, evaluated in `when.tz`
//     (so "09:00" stays 09:00 across DST). Returns null on an unparseable cron —
//     callers persist null and the schedule simply never becomes due.
// Returns null for an unknown `kind` or an unparseable `once.runAt`.
export function nextRunAt(when, fromMs) {
  if (!when || typeof when !== 'object') return null;
  if (when.kind === 'once') {
    const ms = Date.parse(when.runAt);
    return Number.isNaN(ms) ? null : ms;
  }
  if (when.kind === 'cron') {
    try {
      const interval = parseCron(when.cron, {
        currentDate: new Date(fromMs),
        tz: when.tz || undefined,
      });
      return interval.next().getTime();
    } catch {
      return null; // a cron we can't parse never fires (validateSchedule rejects it on create)
    }
  }
  return null;
}

// True iff `cron` is a non-empty string cron-parser accepts. Used by
// validateSchedule so a malformed cron is rejected at create/edit time rather
// than silently never firing.
export function isValidCron(cron) {
  if (typeof cron !== 'string' || !cron.trim()) return false;
  try {
    parseCron(cron);
    return true;
  } catch {
    return false;
  }
}
