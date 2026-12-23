// Works by pattern, so an unusual secret can slip through. When in doubt it hides too much, except where that would damage plain code.
const PEM = String.raw`-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----`;
const PATTERNS: [RegExp, string][] = [
  [new RegExp(`${PEM}[\\s\\S]*?-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----`, "g"), "[REDACTED PRIVATE KEY]"],
  [new RegExp(`${PEM}(?:(?:\\s|\\\\n)*[+-]?[A-Za-z0-9+/=]{40,})+`, "g"), "[REDACTED PRIVATE KEY]"], // the END line was cut off
  [/\b(sk-(?:ant-|proj-)?[A-Za-z0-9_\-]{20,})/g, "[REDACTED API KEY]"],
  [/\b(gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,})/g, "[REDACTED GITHUB TOKEN]"],
  [/\bglpat-[A-Za-z0-9_\-]{16,}/g, "[REDACTED GITLAB TOKEN]"],
  [/\bnpm_[A-Za-z0-9]{30,}/g, "[REDACTED NPM TOKEN]"],
  [/\b(xox[abposr]-[A-Za-z0-9\-]{10,})/g, "[REDACTED SLACK TOKEN]"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED AWS KEY]"],
  [/\bAIza[0-9A-Za-z_\-]{35}\b/g, "[REDACTED GOOGLE KEY]"],
  [/\b(sk|rk|pk)_(live|test)_[A-Za-z0-9]{16,}/g, "[REDACTED STRIPE KEY]"],
  [/\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}/g, "[REDACTED JWT]"],
  [/\b(bearer)\s+[A-Za-z0-9._\-~+/]{16,}=*/gi, "$1 [REDACTED]"],
  [/(authorization["']?\s*[:=]\s*["']?basic)\s+[A-Za-z0-9._\-~+/]{6,}=*/gi, "$1 [REDACTED]"],
  // passwords typed inside commands
  [/(--(?:password|passwd|token|api-key|secret)[ =])(?!\[REDACTED)(\S{4,})/gi, "$1[REDACTED]"],
  [/\b((?:mysql|mysqldump|mariadb)\b[^\n]{0,300}?\s-p)(?!\s)(\S{3,})/gi, "$1[REDACTED]"],
  [/\b(sshpass\s+-p\s*)(\S{3,})/g, "$1[REDACTED]"],
  [/(\bcurl\b[^\n]{0,300}?\s(?:-u|--user)[ =]?["']?[^\s:"']+:)(?!\[REDACTED)([^\s"']{3,})/g, "$1[REDACTED]"],
  [/(:\/\/[^/\s:@]*:)([^@\s/]{3,})(@)/g, "$1[REDACTED]$3"],
];

const PART = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g;
const SECRET = new Set(["secret", "secrets", "token", "password", "passwd", "pwd", "passphrase", "credential", "credentials", "dsn", "pass", "auth"]);
const NOT_THE_SECRET = new Set(["limit", "count", "length", "size", "type", "url", "uri", "endpoint", "file", "path", "field", "label", "ttl", "expiry", "expires", "min", "max", "name"]);
// Is this the name of something secret? DB_PASSWORD, clientSecret and X-Api-Key are; author, tokens and TOKEN_LIMIT are not.
function secretName(name: string): boolean {
  const words = (name.match(PART) ?? []).map((w) => w.toLowerCase());
  if (NOT_THE_SECRET.has(words.at(-1) ?? "")) return false;
  return words.some((w) => SECRET.has(w) || /(password|passwd|secret|apikey)$|^(access|auth|refresh|id|api)token$/.test(w)) || /(api|private|access)[_-]?key/i.test(name);
}
const TYPES = /^(string|number|boolean|bool|str|bytes|text|any|unknown|object|null|none|nil|undefined|true|false|required|optional|varchar|include|same-origin|omit)\b/i;
// An unquoted value: a literal, or a piece of code or prose?
function literal(name: string, sep: string, v: string, after: string): boolean {
  if (/^\$|^[<{]|^process\.env\b|^os\.(environ|getenv)\b|^\[/.test(v)) return false;
  if (!/\s/.test(sep) && sep.includes("=") && /^[A-Z][A-Z0-9_]*$/.test(name)) return true; // NAME=value, as in a .env file
  const words = (name.match(PART) ?? []).map((w) => w.toLowerCase());
  if (words.length === 1 && (words[0] === "auth" || words[0] === "pass")) return false; // "Auth: implement the login"
  if (/^[=>]/.test(v) || TYPES.test(v) || /[()[\]{}]/.test(v)) return false;
  if (/^[A-Za-z_$][\w$]*(\??\.[A-Za-z_$][\w$]*)+[;,]?$/.test(v) && !/\d/.test(v)) return false; // req.user.name
  return !(/^[a-z]+$/.test(v) && /^ +[A-Za-z]/.test(after)); // "token: implement the ..."
}
const KEY = String.raw`(?<![\w$])([A-Za-z_][\w-]{1,80})`;
const QUOTED = new RegExp(KEY + String.raw`(\\*["'\x60]?\]?\s*(?:=>|:=|[:=])\s*)(\\*["'\x60])((?:(?!\3)[^\n]){4,}?)\3`, "g");
const BARE = new RegExp(KEY + String.raw`(["'\x60]?\]?[ \t]*(?:=>|:=|[:=])[ \t]*)([^\s"'\x60\\][^\s"'\x60]{5,})([^\n]{0,3})`, "g");
const PAIR = /((?:define|putenv|setenv)\(\s*["']([\w-]+)["']\s*,\s*["'])([^"'\n]{4,})/g; // define('DB_PASSWORD', 'x')
const YAML_PAIR = /(\bname:\s*["']?([\w-]+)["']?\s*\n[ \t+-]*value:\s*)([^\n]{4,})/g;
const YAML_BLOCK = /^([ \t+-]*["']?([\w-]+)["']?:\s*[|>][-+]?[ \t]*\n)((?:[+-]?[ \t]+\S[^\n]*(?:\n|$))+)/gm;
const TERRAFORM = /(\bvariable\s+"([\w-]+)"\s*\{[^}]{0,300}?\bdefault\s*=\s*")([^"\n]{4,})/g;
const XML = /(<([\w-]+)>)([^<\n]{4,})(?=<\/\2>)/g;

export function redact(text: string): string {
  if (!text) return text;
  for (const [re, repl] of PATTERNS) text = text.replace(re, repl);
  const hide = (all: string, head: string, name: string, v: string) => (secretName(name) && !v.startsWith("[REDACTED") ? `${head}[REDACTED]` : all);
  for (const re of [PAIR, YAML_PAIR, TERRAFORM, XML]) text = text.replace(re, hide);
  text = text.replace(YAML_BLOCK, (all, head, name) => (secretName(name) ? `${head}  [REDACTED]\n` : all));
  text = text.replace(QUOTED, (all, name, sep, q, v) => (secretName(name) && !/^(\[REDACTED|\$\{?\w|Bearer |Basic )/i.test(v) && !(v.length < 6 && !/\d/.test(v)) && !TYPES.test(v) ? `${name}${sep}${q}[REDACTED]${q}` : all));
  return text.replace(BARE, (all, name, sep, v, after) => (secretName(name) && !/^(\[REDACTED|Bearer$|Basic$)/i.test(v) && literal(name, sep, v, after) ? `${name}${sep}[REDACTED]${/[;,]$/.exec(v)?.[0] ?? ""}${after}` : all));
}
