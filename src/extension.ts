import * as vscode from "vscode";
import { createCoalescedRunner } from "./coalescedTask";
import { normalizeRefreshIntervalSeconds } from "./limits";
import { readLatestSnapshot, resolveCodexHome } from "./reader";
import { createUsageQuickPickItems, StatusBar } from "./statusBar";
import { Snapshot } from "./types";

let timer: NodeJS.Timeout | undefined;
let statusBar: StatusBar | undefined;
let lastSnapshot: Snapshot | null = null;

function getConfig() {
  const c = vscode.workspace.getConfiguration("codexStatusBar");
  return {
    codexHome: c.get<string>("codexHome", ""),
    refreshIntervalSeconds: c.get<number>("refreshIntervalSeconds", 60),
    lookbackDays: c.get<number>("lookbackDays", 7),
  };
}

const refresh = createCoalescedRunner(async () => {
  if (!statusBar) return;
  try {
    lastSnapshot = await readLatestSnapshot(getConfig());
  } catch (err) {
    lastSnapshot = null;
    console.error("[codex-status-bar] read failed:", err);
  }
  statusBar?.update(lastSnapshot);
});

function restartTimer() {
  if (timer) clearInterval(timer);
  const cfg = getConfig();
  timer = setInterval(refresh, normalizeRefreshIntervalSeconds(cfg.refreshIntervalSeconds) * 1000);
}

async function showUsage() {
  if (!lastSnapshot) {
    await vscode.window.showInformationMessage(
      "No Codex rollout files found. Start a Codex session to populate usage.",
    );
    return;
  }
  await vscode.window.showQuickPick(createUsageQuickPickItems(lastSnapshot), {
    title: "Codex Usage",
    placeHolder: "Rate-limit windows and reset times",
  });
}

export function activate(context: vscode.ExtensionContext) {
  statusBar = new StatusBar();
  context.subscriptions.push(statusBar);

  context.subscriptions.push(
    vscode.commands.registerCommand("codexStatusBar.refresh", refresh),
    vscode.commands.registerCommand("codexStatusBar.showUsage", showUsage),
    vscode.commands.registerCommand("codexStatusBar.openSessionsFolder", async () => {
      const home = resolveCodexHome(getConfig().codexHome);
      await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(`${home}/sessions`));
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("codexStatusBar")) return;
      restartTimer();
      void refresh();
    }),
  );

  restartTimer();
  void refresh();
}

export function deactivate() {
  if (timer) clearInterval(timer);
  statusBar?.dispose();
  statusBar = undefined;
}
