// Bounds for user-configurable numbers. The manifest in package.json publishes
// the same values; a test keeps the two in sync.
export const REFRESH_INTERVAL = { default: 60, min: 5, max: 86_400 } as const;
export const LOOKBACK_DAYS = { default: 7, min: 1, max: 365 } as const;

interface Bounds {
  default: number;
  min: number;
  max: number;
}

// Non-numbers and non-finite values fall back to the default; fractions are
// floored; finite values outside the range are clamped.
function normalizeInteger(value: unknown, bounds: Bounds): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return bounds.default;
  return Math.min(bounds.max, Math.max(bounds.min, Math.floor(value)));
}

export function normalizeRefreshIntervalSeconds(value: unknown): number {
  return normalizeInteger(value, REFRESH_INTERVAL);
}

export function normalizeLookbackDays(value: unknown): number {
  return normalizeInteger(value, LOOKBACK_DAYS);
}
