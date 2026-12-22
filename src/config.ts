import fs from "node:fs";
import path from "node:path";
import { ensureDirs, paths } from "./paths.ts";
import { real } from "./util.ts";

export type Config = { threshold: number; neverHandoff: string[] };
const DEFAULT = 95;
const valid = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 90 && (n as number) <= 99;

export function loadConfig(): Config {
  let c: any = {};
  try { c = JSON.parse(fs.readFileSync(paths().config, "utf8")); } catch {}
  return {
    threshold: valid(c?.threshold) ? c.threshold : DEFAULT,
    neverHandoff: Array.isArray(c?.neverHandoff) ? c.neverHandoff.filter((x: unknown) => typeof x === "string") : [],
  };
}

function save(c: Config): void {
  ensureDirs();
  const file = paths().config;
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(c, null, 2) + "\n");
  fs.renameSync(tmp, file); // atomic: concurrent readers never see a partial file
}

export function setThreshold(n: number): void {
  if (!valid(n)) throw new RangeError("threshold must be a whole number from 90 to 99");
  save({ ...loadConfig(), threshold: n });
}

// Returns true when dir is now set to never hand off.
export function toggleNeverHandoff(dir: string): boolean {
  const c = loadConfig();
  const on = !c.neverHandoff.includes(dir);
  save({ ...c, neverHandoff: on ? [...c.neverHandoff, dir] : c.neverHandoff.filter((d) => d !== dir) });
  return on;
}

// A folder set to never hand off covers everything inside it.
export const neverHere = (dir: string) => loadConfig().neverHandoff.some((d) => (real(dir) + path.sep).startsWith(real(d) + path.sep));
