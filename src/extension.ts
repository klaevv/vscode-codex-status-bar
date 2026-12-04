import * as vscode from "vscode";
import { createCoalescedRunner } from "./coalescedTask";
import { normalizeRefreshIntervalSeconds } from "./limits";
import { readLatestSnapshot, resolveSessionsDir } from "./reader";
import { createUsageQuickPickItems, StatusBar } from "./statusBar";
import { Snapshot } from "./types";

const INVALID_HOME_MESSAGE =
  "Set Codex home to an absolute path on this machine in User Settings (or Remote Settings in a remote window).";

let current: Activation | undefined;

function getConfig() {
  const c = vscode.workspace.getConfiguration("codexStatusBar");
  return {
    // Read only the user value even if VS Code supplies a workspace override.
    codexHome: c.inspect<unknown>("codexHome")?.globalValue,
    refreshIntervalSeconds: c.get<number>("refreshIntervalSeconds", 60),
    lookbackDays: c.get<number>("lookbackDays", 7),
  };
}

// All mutable state belongs to one activation. Reads that finish after the
// activation is disposed, or after the source settings changed, are discarded.
class Activation {
  private readonly statusBar = new StatusBar();
  private timer: NodeJS.Timeout | undefined;
  private lastSnapshot: Snapshot | null = null;
  private generation = 0;
  private disposed = false;

  readonly refresh = createCoalescedRunner(async () => {
    if (this.disposed) return;
    const generation = this.generation;
    let snapshot: Snapshot | null;
    try {
      snapshot = await readLatestSnapshot(getConfig());
    } catch (err) {
      if (this.isStale(generation)) return;
      // TODO(#11): redact the error; it can include the rollout path.
      console.error("[codex-status-bar] read failed:", err);
      snapshot = null;
    }
    if (this.isStale(generation)) return;
    this.lastSnapshot = snapshot;
    this.statusBar.update(snapshot);
  });

  private isStale(generation: number): boolean {
    return this.disposed || generation !== this.generation;
  }

  restartTimer() {
    if (this.timer) clearInterval(this.timer);
    const cfg = getConfig();
    this.timer = setInterval(
      () => void this.refresh(),
      normalizeRefreshIntervalSeconds(cfg.refreshIntervalSeconds) * 1000,
    );
  }

  /** Settings changed: invalidate in-flight reads and the cached snapshot. */
  onConfigChanged() {
    this.generation++;
    this.lastSnapshot = null;
    this.restartTimer();
    void this.refresh();
  }

  async showUsage() {
    if (!this.lastSnapshot) {
      const message = resolveSessionsDir(getConfig().codexHome)
        ? "No Codex rollout files found. Start a Codex session to populate usage."
        : INVALID_HOME_MESSAGE;
      await vscode.window.showInformationMessage(message);
      return;
    }
    await vscode.window.showQuickPick(createUsageQuickPickItems(this.lastSnapshot), {
      title: "Codex Usage",
      placeHolder: "Rate-limit windows and reset times",
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.lastSnapshot = null;
    this.statusBar.dispose();
  }
}

export function activate(context: vscode.ExtensionContext) {
  current?.dispose();
  const activation = new Activation();
  current = activation;
  context.subscriptions.push(activation);

  context.subscriptions.push(
    vscode.commands.registerCommand("codexStatusBar.refresh", () => activation.refresh()),
    vscode.commands.registerCommand("codexStatusBar.showUsage", () => activation.showUsage()),
    vscode.commands.registerCommand("codexStatusBar.openSessionsFolder", async () => {
      const sessionsDir = resolveSessionsDir(getConfig().codexHome);
      if (!sessionsDir) {
        void vscode.window.showInformationMessage(INVALID_HOME_MESSAGE);
        return;
      }
      await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(sessionsDir));
    }),
  );

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration("codexStatusBar")) return;
      activation.onConfigChanged();
    }),
  );

  activation.restartTimer();
  void activation.refresh();
}

export function deactivate() {
  current?.dispose();
  current = undefined;
}
