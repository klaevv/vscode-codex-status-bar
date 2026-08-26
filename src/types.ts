export interface RateLimitWindow {
  used_percent: number;
  window_minutes?: number | null;
  // Legacy field from older Codex releases (relative to capture time).
  resets_in_seconds?: number;
  // Current Codex releases: absolute Unix timestamp in seconds.
  resets_at?: number | null;
}

export interface RateLimits {
  primary?: RateLimitWindow | null;
  secondary?: RateLimitWindow | null;
}

export type WindowSlot = "primary" | "secondary";

export interface Snapshot {
  rateLimits: RateLimits;
  sourceFile: string;
  capturedAt: Date;
}
