import { getReset } from "./reset";
import { RateLimitWindow, RateLimits, Snapshot, WindowSlot } from "./types";

export const WARNING_THRESHOLD = 75;
export const ERROR_THRESHOLD = 90;

export type Severity = "none" | "warning" | "error";

export interface UsagePickItem {
  label: string;
  detail: string;
}

const MINUTES_5H = 5 * 60;
const MINUTES_DAY = 24 * 60;
const MINUTES_WEEK = 7 * MINUTES_DAY;
const MINUTES_MONTH = 30 * MINUTES_DAY;
const MINUTES_YEAR = 365 * MINUTES_DAY;

function isApproximateWindow(minutes: number, expected: number): boolean {
  return minutes >= expected * 0.95 && minutes <= expected * 1.05;
}

// Codex labels windows by their reported duration, not by primary/secondary
// slot, since different plans report different window pairs.
function windowLabel(window: RateLimitWindow, slot: WindowSlot): string {
  const minutes = window.window_minutes;
  if (typeof minutes === "number" && Number.isFinite(minutes)) {
    const m = Math.max(0, minutes);
    if (isApproximateWindow(m, MINUTES_5H)) return "5h";
    if (isApproximateWindow(m, MINUTES_DAY)) return "Day";
    if (isApproximateWindow(m, MINUTES_WEEK)) return "Week";
    if (isApproximateWindow(m, MINUTES_MONTH)) return "Month";
    if (isApproximateWindow(m, MINUTES_YEAR)) return "Year";
  }
  return slot === "secondary" ? "Secondary" : "Usage";
}

export function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "?%";
  return `${Math.round(Math.min(100, Math.max(0, percent)))}%`;
}

export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return "0m";
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export interface LabeledWindow {
  label: string;
  window: RateLimitWindow;
}

export function collectWindows(rateLimits: RateLimits): LabeledWindow[] {
  const out: LabeledWindow[] = [];
  const slots: WindowSlot[] = ["primary", "secondary"];
  for (const slot of slots) {
    const window = rateLimits[slot];
    if (window) out.push({ label: windowLabel(window, slot), window });
  }
  return out;
}

export function formatSegment(labeled: LabeledWindow, capturedAt: Date): string {
  const reset = getReset(labeled.window, capturedAt);
  const resetText = reset ? formatDuration(reset.secondsRemaining) : "unknown";
  return `${labeled.label} ${formatPercent(labeled.window.used_percent)} · ${resetText}`;
}

export const EMPTY_STATUS_TEXT = "$(pulse) Codex —";
export const EMPTY_TOOLTIP = "No Codex usage data. Start a Codex session to populate usage.";

export function formatStatusText(windows: LabeledWindow[], capturedAt: Date): string {
  if (windows.length === 0) return EMPTY_STATUS_TEXT;
  return `$(pulse) Codex ${windows.map((w) => formatSegment(w, capturedAt)).join(" | ")}`;
}

export function usageSeverity(windows: LabeledWindow[]): Severity {
  const highest = windows.reduce((max, w) => Math.max(max, w.window.used_percent ?? 0), 0);
  if (highest >= ERROR_THRESHOLD) return "error";
  if (highest >= WARNING_THRESHOLD) return "warning";
  return "none";
}

export function renderTooltipMarkdown(snapshot: Snapshot, windows: LabeledWindow[]): string {
  let md = "";
  md += "**Codex usage**\n\n";
  if (windows.length === 0) {
    md += "No rate-limit windows reported\n";
  } else {
    for (const w of windows) {
      const reset = getReset(w.window, snapshot.capturedAt);
      const resetText = reset ? reset.resetAt.toLocaleString() : "unknown";
      md += `**${w.label}**: ${formatPercent(w.window.used_percent)} · resets ${resetText}\n\n`;
    }
  }
  md += `*Source: ${snapshot.sourceFile}*`;
  return md;
}

export function buildUsagePickItems(snapshot: Snapshot): UsagePickItem[] {
  const windows = collectWindows(snapshot.rateLimits);
  if (windows.length === 0) {
    return [{ label: "$(pulse) Rate limits", detail: "No rate-limit windows reported by Codex." }];
  }
  return windows.map((w) => {
    const reset = getReset(w.window, snapshot.capturedAt);
    const resetText = reset ? reset.resetAt.toLocaleString() : "unknown";
    return {
      label: `$(pulse) ${w.label} — ${formatPercent(w.window.used_percent)}`,
      detail: `Resets ${resetText} · captured ${snapshot.capturedAt.toLocaleString()}`,
    };
  });
}
