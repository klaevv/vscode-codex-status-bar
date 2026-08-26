import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as readline from "readline";
import { RateLimits, Snapshot } from "./types";

export interface ReaderOptions {
  codexHome?: string;
  lookbackDays?: number;
}

export function resolveCodexHome(codexHome?: string): string {
  if (codexHome && codexHome.trim().length > 0) {
    if (codexHome.startsWith("~")) {
      return path.join(os.homedir(), codexHome.slice(1));
    }
    return codexHome;
  }
  return path.join(os.homedir(), ".codex");
}

interface RolloutFile {
  fullPath: string;
  mtimeMs: number;
}

function listRolloutFiles(sessionsDir: string, lookbackDays: number): RolloutFile[] {
  const out: RolloutFile[] = [];
  const now = new Date();
  for (let i = 0; i < lookbackDays; i++) {
    const d = new Date(now.getTime() - i * 86400 * 1000);
    const dayDir = path.join(
      sessionsDir,
      String(d.getUTCFullYear()),
      String(d.getUTCMonth() + 1).padStart(2, "0"),
      String(d.getUTCDate()).padStart(2, "0"),
    );
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dayDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.startsWith("rollout-") || !entry.name.endsWith(".jsonl")) {
        continue;
      }
      const fullPath = path.join(dayDir, entry.name);
      try {
        out.push({ fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs });
      } catch {
        // file disappeared between readdir and stat
      }
    }
  }
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

function extractRateLimits(line: string): RateLimits | null {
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
  return { primary: rl.primary ?? null, secondary: rl.secondary ?? null };
}

async function lastRateLimitsInFile(filePath: string): Promise<RateLimits | null> {
  // Sessions can be long; scan line-by-line and keep the last hit instead of
  // loading the whole file into memory.
  return new Promise((resolve, reject) => {
    let latest: RateLimits | null = null;
    const stream = fs.createReadStream(filePath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const extracted = extractRateLimits(line);
      if (extracted) latest = extracted;
    });
    rl.on("close", () => resolve(latest));
    rl.on("error", reject);
    stream.on("error", reject);
  });
}

export async function readLatestSnapshot(opts: ReaderOptions = {}): Promise<Snapshot | null> {
  const home = resolveCodexHome(opts.codexHome);
  const sessionsDir = path.join(home, "sessions");
  const lookbackDays = Math.max(1, opts.lookbackDays ?? 7);

  for (const file of listRolloutFiles(sessionsDir, lookbackDays)) {
    const rateLimits = await lastRateLimitsInFile(file.fullPath);
    if (rateLimits) {
      return { rateLimits, sourceFile: file.fullPath, capturedAt: new Date(file.mtimeMs) };
    }
  }
  return null;
}
