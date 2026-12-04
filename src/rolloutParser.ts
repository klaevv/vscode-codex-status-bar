import { RateLimits } from "./types";

export interface RateLimitEvent {
  rateLimits: RateLimits;
  capturedAt: Date;
}

export function parseEventTimestamp(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) ? timestamp : null;
}

/**
 * Parses one rollout JSONL line. Supports wrapped (`{timestamp, payload}`) and
 * flat events. Returns null for anything that is not a `token_count` event with
 * rate-limit windows. An invalid or missing timestamp falls back to
 * `fallbackCapturedAt`.
 */
export function extractRateLimitEvent(line: string, fallbackCapturedAt: Date): RateLimitEvent | null {
  let parsed: any;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  const payload = parsed?.payload ?? parsed;
  if (payload?.type !== "token_count") return null;
  const rl = payload?.rate_limits;
  if (!rl || (!rl.primary && !rl.secondary)) return null;
  return {
    rateLimits: { primary: rl.primary ?? null, secondary: rl.secondary ?? null },
    capturedAt: parseEventTimestamp(parsed?.timestamp) ?? fallbackCapturedAt,
  };
}

/** Keeps the candidate when it is at least as new as the current event (ties go to the later line). */
export function pickLatestEvent(current: RateLimitEvent | null, candidate: RateLimitEvent | null): RateLimitEvent | null {
  if (!candidate) return current;
  if (!current || candidate.capturedAt.getTime() >= current.capturedAt.getTime()) return candidate;
  return current;
}
