import fs from "node:fs";
import path from "node:path";
import { paths } from "./paths.ts";

export function rolloutFiles(dir: string): { f: string; m: number }[] {
  const out: { f: string; m: number }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name.startsWith("rollout-") && e.name.endsWith(".jsonl")) {
        try { out.push({ f: p, m: fs.statSync(p).mtimeMs }); } catch {} // vanished file: skip
      }
    }
  };
  try { walk(dir); } catch {}
  return out.sort((a, b) => b.m - a.m);
}

// Last token_count with non-null rate_limits in the newest rollouts (at most 5 checked).
export function codexBudget(): { pct: number; resetsAt?: number } | undefined {
  for (const { f } of rolloutFiles(path.join(paths().codexHome, "sessions")).slice(0, 5)) {
    let found: { pct: number; resetsAt?: number } | undefined;
    let text: string;
    try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
    for (const line of text.split("\n")) {
      if (!line.includes("token_count")) continue;
      try {
        const p = JSON.parse(line).payload;
        if (p?.type !== "token_count" || !p.rate_limits) continue;
        let best: { used_percent: number; resets_at?: number } | undefined;
        for (const w of [p.rate_limits.primary, p.rate_limits.secondary])
          if (w && typeof w.used_percent === "number" && (!best || w.used_percent > best.used_percent)) best = w;
        if (best) found = { pct: best.used_percent, resetsAt: best.resets_at };
      } catch {}
    }
    if (found) return found;
  }
}
