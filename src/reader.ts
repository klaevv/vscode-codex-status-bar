import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import * as readline from "readline";
import { normalizeLookbackDays } from "./limits";
import { extractRateLimitEvent, pickLatestEvent, RateLimitEvent } from "./rolloutParser";
import { Snapshot } from "./types";

export interface ReaderOptions {
  codexHome?: unknown;
  lookbackDays?: number;
  /** Internal clock override for deterministic tests. */
  now?: Date;
}

// Check path syntax before any I/O; this is a syntax check, not a locality
// check. Accept only a POSIX "/x" or a Windows "X:\" / "X:/" prefix, so UNC,
// URL, relative and drive-relative values are rejected. The prefix is tested
// again on the joined result because normalising ".." can re-form a UNC prefix
// (for example "/dir/../\\host/share"). ".." segments are otherwise allowed.
// null and undefined mean "use the default".
export function resolveSessionsDir(
  codexHome?: unknown,
  pathApi = path,
  userHome = os.homedir(),
): string | undefined {
  if (codexHome != null && typeof codexHome !== "string") return undefined;
  const trimmed = codexHome?.trim();
  const configured = trimmed ? trimmed : "~/.codex";
  const windows = pathApi.sep === "\\";
  const homeRelative = configured === "~" || configured.startsWith("~/") ||
    (windows && configured.startsWith("~\\"));
  const root = homeRelative ? userHome : configured;
  const localPrefix = windows ? /^[a-z]:[\\/]/i : /^\/(?![\\/])/;
  if (configured.includes("\0") || root.includes("\0") || !localPrefix.test(root)) return undefined;

  const homeSuffix = homeRelative ? configured.slice(1) : "";
  const sessionsDir = pathApi.join(root, homeSuffix, "sessions");
  return localPrefix.test(sessionsDir) ? sessionsDir : undefined;
}

interface RolloutFile {
  fullPath: string;
  mtimeMs: number;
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

async function lastRateLimitsInFile(file: RolloutFile): Promise<Snapshot | null> {
  // Sessions can be long; scan line-by-line and keep the last hit instead of
  // loading the whole file into memory.
  return new Promise((resolve, reject) => {
    let latest: RateLimitEvent | null = null;
    const fallbackCapturedAt = new Date(file.mtimeMs);
    const stream = fs.createReadStream(file.fullPath, { encoding: "utf8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    rl.on("line", (line) => {
      latest = pickLatestEvent(latest, extractRateLimitEvent(line, fallbackCapturedAt));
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
  const sessionsDir = resolveSessionsDir(opts.codexHome);
  if (!sessionsDir) return null;
  const lookbackDays = normalizeLookbackDays(opts.lookbackDays);
  const now = opts.now && Number.isFinite(opts.now.getTime()) ? opts.now : new Date();
  let latest: Snapshot | null = null;

  for (const file of listRolloutFiles(sessionsDir, lookbackDays, now)) {
    // Every file in the lookback window is scanned: a copied or restored file
    // can have an mtime older than the events it contains, so mtime does not
    // bound event time. Ties on event time keep the first file in scan order
    // (mtime descending, then path ascending).
    let candidate: Snapshot | null;
    try {
      candidate = await lastRateLimitsInFile(file);
    } catch {
      // Unreadable (permissions, vanished before open, I/O error): skip the whole
      // file, partial lines included, so it cannot hide the others. Silent on
      // purpose: the error can carry the rollout path, and redacted
      // observability belongs to #11. If every file is skipped the result is
      // null, shown like "no data".
      continue;
    }
    if (candidate && (!latest || candidate.capturedAt.getTime() > latest.capturedAt.getTime())) {
      latest = candidate;
    }
  }
  return latest;
}
