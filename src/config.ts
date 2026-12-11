import fs from "node:fs";
import { ensureDirs, paths } from "./paths.ts";

export type Config = { threshold: number };
const DEFAULT = 95;
const valid = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 90 && (n as number) <= 99;

export function loadConfig(): Config {
  try {
    const t = JSON.parse(fs.readFileSync(paths().config, "utf8")).threshold;
    if (valid(t)) return { threshold: t };
  } catch {}
  return { threshold: DEFAULT };
}

export function setThreshold(n: number): void {
  if (!valid(n)) throw new RangeError("threshold must be a whole number from 90 to 99");
  ensureDirs();
  const file = paths().config;
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify({ ...loadConfig(), threshold: n }, null, 2) + "\n");
  fs.renameSync(tmp, file); // atomic: concurrent readers never see a partial file
}
