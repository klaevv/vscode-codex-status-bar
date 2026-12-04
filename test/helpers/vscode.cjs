// Shared in-process stand-in for the `vscode` module so host modules
// (out/extension, out/statusBar) load under node:test without an editor.
// Each createVscodeStub() call is fully independent. install() hooks the module
// loader and records timers; restore() undoes both and drops cached modules.
const Module = require("node:module");
const path = require("node:path");

const OUT_DIR = path.join(__dirname, "..", "..", "out");

class MarkdownString {
  constructor(value = "", supportThemeIcons = false) {
    this.value = value;
    this.supportThemeIcons = supportThemeIcons;
  }
  appendMarkdown(text) {
    this.value += text;
    return this;
  }
}

class ThemeColor {
  constructor(id) {
    this.id = id;
  }
}

function createVscodeStub({ config = {}, workspaceConfig = {} } = {}) {
  const state = {
    config: { ...config },
    commands: new Map(),
    commandCalls: [],
    statusBarItems: [],
    configListeners: [],
    messages: [],
    quickPicks: [],
    timers: new Set(),
  };

  const vscode = {
    StatusBarAlignment: { Left: 1, Right: 2 },
    MarkdownString,
    ThemeColor,
    Uri: { file: (fsPath) => ({ scheme: "file", fsPath }) },
    window: {
      createStatusBarItem(alignment, priority) {
        const item = {
          alignment,
          priority,
          text: "",
          tooltip: undefined,
          command: undefined,
          backgroundColor: undefined,
          visible: false,
          disposed: false,
          show() {
            item.visible = true;
          },
          hide() {
            item.visible = false;
          },
          dispose() {
            item.disposed = true;
            item.visible = false;
          },
        };
        state.statusBarItems.push(item);
        return item;
      },
      async showInformationMessage(message) {
        state.messages.push(message);
      },
      async showQuickPick(items, options) {
        state.quickPicks.push({ items, options });
      },
    },
    commands: {
      registerCommand(id, handler) {
        state.commands.set(id, handler);
        return { dispose: () => state.commands.delete(id) };
      },
      async executeCommand(id, ...args) {
        state.commandCalls.push({ id, args });
        const handler = state.commands.get(id);
        return handler ? handler(...args) : undefined;
      },
    },
    workspace: {
      getConfiguration(section) {
        return {
          get: (key, fallback) => {
            const full = `${section}.${key}`;
            if (full in workspaceConfig) return workspaceConfig[full];
            return full in state.config ? state.config[full] : fallback;
          },
          inspect: (key) => {
            const full = `${section}.${key}`;
            return {
              key: full,
              globalValue: state.config[full],
              workspaceValue: workspaceConfig[full],
            };
          },
        };
      },
      onDidChangeConfiguration(listener) {
        state.configListeners.push(listener);
        return { dispose: () => state.configListeners.splice(state.configListeners.indexOf(listener), 1) };
      },
    },
  };

  let originalLoad;
  let originalSetInterval;
  let originalClearInterval;
  let installed = false;

  function dropCachedOutModules() {
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(OUT_DIR + path.sep)) delete require.cache[key];
    }
  }

  return {
    vscode,
    state,
    /** Context passed to activate(); disposables are collected for inspection. */
    createContext() {
      return { subscriptions: [] };
    },
    /** Simulates the user changing settings; notifies listeners. */
    changeConfig(values, section = "codexStatusBar") {
      Object.assign(state.config, values);
      const event = { affectsConfiguration: (s) => s === section || section.startsWith(`${s}.`) };
      for (const listener of [...state.configListeners]) listener(event);
    },
    install() {
      if (installed) throw new Error("stub already installed");
      installed = true;
      originalLoad = Module._load;
      Module._load = function (request, parent, isMain) {
        if (request === "vscode") return vscode;
        return originalLoad.call(this, request, parent, isMain);
      };
      originalSetInterval = global.setInterval;
      originalClearInterval = global.clearInterval;
      global.setInterval = (fn, ms, ...rest) => {
        const handle = originalSetInterval(fn, ms, ...rest);
        state.timers.add({ handle, ms });
        return handle;
      };
      global.clearInterval = (handle) => {
        for (const t of state.timers) if (t.handle === handle) state.timers.delete(t);
        originalClearInterval(handle);
      };
      dropCachedOutModules();
    },
    /** Loads a compiled module from out/ through the stubbed loader. */
    load(name) {
      if (!installed) throw new Error("call install() first");
      return require(path.join(OUT_DIR, name));
    },
    restore() {
      if (!installed) return;
      installed = false;
      for (const t of state.timers) originalClearInterval(t.handle);
      state.timers.clear();
      global.setInterval = originalSetInterval;
      global.clearInterval = originalClearInterval;
      Module._load = originalLoad;
      dropCachedOutModules();
    },
  };
}

module.exports = { createVscodeStub };
