import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as readline from "readline";
import { RateLimits, Snapshot } from "./types";

export interface ReaderOptions {
  codexHome?: string;
  lookbackDays?: number;
  /** Internal clock override for deterministic tests. */
  now?: Date;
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

interface RateLimitEvent {
  rateLimits: RateLimits;
  capturedAt: Date;
}

function listRolloutFiles(sessionsDir: string, lookbackDays: number, now: Date): RolloutFile[] {
  const out: RolloutFile[] = [];
  const localNoon = new Date(now);
  localNoon.setHours(12, 0, 0, 0);

  for (let i = 0; i < lookbackDays; i++) {
    const d = new Date(localNoon);
    d.setDate(localNoon.getDate() - i);
    const dayDir = path.join(
      sessionsDir,
      String(d.getFullYear()),
      String(d.getMonth() + 1).padStart(2, "0"),
      String(d.getDate()).padStart(2, "0"),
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
  out.sort((a, b) => b.mtimeMs - a.mtimeMs || (a.fullPath < b.fullPath ? -1 : a.fullPath > b.fullPath ? 1 : 0));
  return out;
}

function parseEventTimestamp(value: unknown): Date | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const timestamp = new Date(value);
  return Number.isFinite(timestamp.getTime()) ? timestamp : null;
}

function extractRateLimitEvent(line: string, fallbackCapturedAt: Date): RateLimitEvent | null {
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
  return {
    rateLimits: { primary: rl.primary ?? null, secondary: rl.secondary ?? null },
    capturedAt: parseEventTimestamp(parsed?.timestamp) ?? fallbackCapturedAt,
  };
}

async function lastRateLimitsInFile(file: RolloutFile): Promise<Snapshot | null> {
  // Sessions can be long; scan line-by-line and keep the last hit instead of
  // loading the whole file into memory.
  return new Promise((resolve, reject) => {
    let latest: RateLimitEvent | null = null;
    const fallbackCapturedAt = new Date(file.mtimeMs);
    const stream = fs.createReadStream(file.fullPath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on("line", (line) => {
      const event = extractRateLimitEvent(line, fallbackCapturedAt);
      if (event && (!latest || event.capturedAt.getTime() >= latest.capturedAt.getTime())) {
        latest = event;
      }
    });
    rl.on("close", () => {
      resolve(
        latest
          ? {
              rateLimits: latest.rateLimits,
              sourceFile: file.fullPath,
              capturedAt: latest.capturedAt,
            }
          : null,
      );
    });
    rl.on("error", reject);
    stream.on("error", reject);
  });
}

export async function readLatestSnapshot(opts: ReaderOptions = {}): Promise<Snapshot | null> {
  const home = resolveCodexHome(opts.codexHome);
  const sessionsDir = path.join(home, "sessions");
  const configuredLookback = opts.lookbackDays ?? 7;
  const lookbackDays = Number.isFinite(configuredLookback)
    ? Math.max(1, Math.floor(configuredLookback))
    : 7;
  const now = opts.now && Number.isFinite(opts.now.getTime()) ? opts.now : new Date();
  let latest: Snapshot | null = null;

  for (const file of listRolloutFiles(sessionsDir, lookbackDays, now)) {
    // Every file in the lookback window is scanned: a copied or restored file
    // can have an mtime older than the events it contains, so mtime does not
    // bound event time. Ties on event time keep the first file in scan order
    // (mtime descending, then path ascending).
    const candidate = await lastRateLimitsInFile(file);
    if (candidate && (!latest || candidate.capturedAt.getTime() > latest.capturedAt.getTime())) {
      latest = candidate;
    }
  }
  return latest;
}
