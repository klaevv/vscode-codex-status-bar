import * as vscode from "vscode";
import { RateLimitWindow, RateLimits, Snapshot, WindowSlot } from "./types";

const STATUS_BAR_PRIORITY = 100;
const WARNING_THRESHOLD = 75;
const ERROR_THRESHOLD = 90;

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

function formatPercent(percent: number): string {
  if (!Number.isFinite(percent)) return "?%";
  return `${Math.round(Math.min(100, Math.max(0, percent)))}%`;
}

function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds) || totalSeconds <= 0) return "0m";
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

interface ResetInfo {
  secondsRemaining: number;
  resetAt: Date;
}

function getReset(window: RateLimitWindow, capturedAt: Date): ResetInfo | null {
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
    secondsRemaining: Math.max(0, Math.floor((resetAt.getTime() - Date.now()) / 1000)),
    resetAt,
  };
}

interface LabeledWindow {
  label: string;
  window: RateLimitWindow;
}

function collectWindows(rateLimits: RateLimits): LabeledWindow[] {
  const out: LabeledWindow[] = [];
  const slots: WindowSlot[] = ["primary", "secondary"];
  for (const slot of slots) {
    const window = rateLimits[slot];
    if (window) out.push({ label: windowLabel(window, slot), window });
  }
  return out;
}

export class StatusBar {
  private item: vscode.StatusBarItem;

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, STATUS_BAR_PRIORITY);
    this.item.command = "codexStatusBar.showUsage";
  }

  dispose() {
    this.item.dispose();
  }

  update(snapshot: Snapshot | null) {
    if (!snapshot) {
      this.item.text = "$(pulse) Codex —";
      this.item.tooltip = "No Codex usage data. Start a Codex session to populate usage.";
      this.item.backgroundColor = undefined;
      this.item.show();
      return;
    }

    const windows = collectWindows(snapshot.rateLimits);
    if (windows.length === 0) {
      this.item.text = "$(pulse) Codex —";
    } else {
      const segments = windows.map((w) => formatSegment(w, snapshot.capturedAt));
      this.item.text = `$(pulse) Codex ${segments.join(" | ")}`;
    }
    this.item.tooltip = renderTooltip(snapshot, windows);

    const highest = windows.reduce((max, w) => Math.max(max, w.window.used_percent ?? 0), 0);
    if (highest >= ERROR_THRESHOLD) {
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.errorBackground");
    } else if (highest >= WARNING_THRESHOLD) {
      this.item.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else {
      this.item.backgroundColor = undefined;
    }
    this.item.show();
  }
}

function formatSegment(labeled: LabeledWindow, capturedAt: Date): string {
  const reset = getReset(labeled.window, capturedAt);
  const resetText = reset ? formatDuration(reset.secondsRemaining) : "unknown";
  return `${labeled.label} ${formatPercent(labeled.window.used_percent)} · ${resetText}`;
}

function renderTooltip(snapshot: Snapshot, windows: LabeledWindow[]): vscode.MarkdownString {
  const md = new vscode.MarkdownString(undefined, true);
  md.appendMarkdown("**Codex usage**\n\n");
  if (windows.length === 0) {
    md.appendMarkdown("No rate-limit windows reported\n");
  } else {
    for (const w of windows) {
      const reset = getReset(w.window, snapshot.capturedAt);
      const resetText = reset ? reset.resetAt.toLocaleString() : "unknown";
      md.appendMarkdown(`**${w.label}**: ${formatPercent(w.window.used_percent)} · resets ${resetText}\n\n`);
    }
  }
  md.appendMarkdown(`*Source: ${snapshot.sourceFile}*`);
  return md;
}

export function createUsageQuickPickItems(snapshot: Snapshot): vscode.QuickPickItem[] {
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
