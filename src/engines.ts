export type Engine = "claude" | "codex";
export const ENGINES: Engine[] = ["claude", "codex"];
export const label = (e: Engine) => (e === "claude" ? "Claude Code" : "Codex");
