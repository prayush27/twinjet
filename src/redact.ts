// Works by pattern, so an unusual secret can slip through.
const PATTERNS: [RegExp, string][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[REDACTED PRIVATE KEY]"],
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_\-]{20,})/g, "[REDACTED API KEY]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, "[REDACTED GITHUB TOKEN]"],
  [/\b(xox[abposr]-[A-Za-z0-9\-]{10,})/g, "[REDACTED SLACK TOKEN]"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED AWS KEY]"],
  [/\bAIza[0-9A-Za-z_\-]{35}\b/g, "[REDACTED GOOGLE KEY]"],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{16,}/g, "[REDACTED STRIPE KEY]"],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/g, "[REDACTED JWT]"],
  [/\b(bearer)\s+[A-Za-z0-9._\-~+/]{16,}=*/gi, "$1 [REDACTED]"],
  // KEY=value where the name looks secret; value >= 6 chars so TOKEN_LIMIT=4 survives
  [/\b([A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|PWD|API_?KEY|PRIVATE_?KEY|ACCESS_?KEY|AUTH)[A-Z0-9_]*)(["']?\s*[=:]\s*)(['"]?)(?!\[REDACTED|Bearer\b|\d+\b)[^\s'"]{6,}\3/gi, "$1$2$3[REDACTED]$3"],
  [/\b((?:[A-Z0-9]+_)*(?:PASS|CREDENTIALS?|DSN))(\s*[=:]\s*)(['"]?)(?!\[REDACTED)[^\s'"]{6,}\3/g, "$1$2$3[REDACTED]$3"],
  // passwords typed inside commands
  [/(--(?:password|passwd|token|api-key|secret)[ =])(?!\[REDACTED)(\S{4,})/gi, "$1[REDACTED]"],
  [/\b((?:mysql|mysqldump|mariadb)\b[^\n]*?\s-p)(?!\s)(\S{3,})/gi, "$1[REDACTED]"],
  [/(:\/\/[^/\s:@]+:)([^@\s]{3,})(@)/g, "$1[REDACTED]$3"],
];

export function redact(text: string): string {
  if (!text) return text;
  for (const [re, repl] of PATTERNS) text = text.replace(re, repl);
  return text;
}
