import * as vscode from "vscode";
import {
  buildUsagePickItems,
  collectWindows,
  EMPTY_STATUS_TEXT,
  EMPTY_TOOLTIP,
  formatStatusText,
  renderTooltipMarkdown,
  Severity,
  usageSeverity,
} from "./usageFormat";
import { Snapshot } from "./types";

const STATUS_BAR_PRIORITY = 100;

const SEVERITY_COLOR: Partial<Record<Severity, string>> = {
  error: "statusBarItem.errorBackground",
  warning: "statusBarItem.warningBackground",
};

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
      this.item.text = EMPTY_STATUS_TEXT;
      this.item.tooltip = EMPTY_TOOLTIP;
      this.item.backgroundColor = undefined;
      this.item.show();
      return;
    }

    const windows = collectWindows(snapshot.rateLimits);
    this.item.text = formatStatusText(windows, snapshot.capturedAt);
    const tooltip = new vscode.MarkdownString(undefined, true);
    tooltip.appendMarkdown(renderTooltipMarkdown(snapshot, windows));
    this.item.tooltip = tooltip;

    const color = SEVERITY_COLOR[usageSeverity(windows)];
    this.item.backgroundColor = color ? new vscode.ThemeColor(color) : undefined;
    this.item.show();
  }
}

// Host seam: extension.ts imports the picker items from the UI module; the
// content itself comes from the pure usageFormat module.
export function createUsageQuickPickItems(snapshot: Snapshot): vscode.QuickPickItem[] {
  return buildUsagePickItems(snapshot);
}
