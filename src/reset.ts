import { RateLimitWindow } from "./types";

export interface ResetInfo {
  secondsRemaining: number;
  resetAt: Date;
}

export function getReset(
  window: RateLimitWindow,
  capturedAt: Date,
  now: Date = new Date(),
): ResetInfo | null {
  let resetAt: Date | null = null;
  if (typeof window.resets_at === "number" && Number.isFinite(window.resets_at)) {
    resetAt = new Date(window.resets_at * 1000);
  } else if (
    typeof window.resets_in_seconds === "number" &&
    Number.isFinite(window.resets_in_seconds)
  ) {
    resetAt = new Date(capturedAt.getTime() + window.resets_in_seconds * 1000);
  }
  if (!resetAt || !Number.isFinite(resetAt.getTime())) return null;
  return {
    secondsRemaining: Math.max(0, Math.floor((resetAt.getTime() - now.getTime()) / 1000)),
    resetAt,
  };
}
