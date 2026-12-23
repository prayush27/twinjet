import { test } from "node:test";
import assert from "node:assert/strict";
import { redact } from "../src/redact.ts";

const secrets: Record<string, [string, string]> = {
  anthropic: ["key sk-ant-" + "a".repeat(24), "sk-ant-"],
  github: ["t ghp_" + "A".repeat(36), "ghp_"],
  aws: ["AKIA" + "A".repeat(16), "AKIA"],
  jwt: ["eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop", "eyJ"],
  bearer: ["Authorization: Bearer abcdefghijklmnop1234", "abcdefghijklmnop1234"],
  env: ["DB_PASSWORD=hunter22", "hunter22"],
  flag: ["run --password hunter22", "hunter22"],
  mysql: ["mysql -u root -phunter22", "hunter22"],
  url: ["postgres://u:hunter22@host", "hunter22"],
  pem: ["-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----", "MIIabc"],
};
for (const [name, [input, secret]] of Object.entries(secrets)) {
  test(`redacts ${name}`, () => {
    const out = redact(input);
    assert.ok(!out.includes(secret), out);
    assert.match(out, /REDACTED/);
  });
}
for (const s of ["mkdir -p src/x", "ls -p", "password_reset_view.py", "TOKEN_LIMIT=4"]) {
  test(`leaves ${s}`, () => assert.equal(redact(s), s));
}

test("secrets inside JSON are redacted, plain numbers are not", () => {
  assert.doesNotMatch(redact('{"password": "hunter2hunter2", "api_key":"abcdef123456"}'), /hunter2|abcdef123456/);
  assert.match(redact('{"max_tokens": 100000}'), /100000/);
});

const S = ["Zx9", "qLm77Ty"].join("");
const formats = [
  `curl -d "{\\"password\\": \\"${S}\\"}" https://x`, `curl -H "X-Api-Key: ${S}" https://x`, `curl -H "Authorization: Basic ${S}${S}" https://x`, `curl -u admin:${S} https://x`,
  `REDIS_URL=redis://:${S}@cache:6379/0`, `'password' => '${S}',`, `define( 'DB_PASSWORD', '${S}' );`, `password := "${S}"`, `auth: { user: "me", pass: "${S}" }`,
  `password: "${S} horse battery"`, `DB_PASSWORD=2024-${S}`, `- name: DB_PASSWORD\n  value: ${S}`, `password: |\n  ${S}`, `password: >-\n  ${S}`,
  `variable "db_password" {\n  default = "${S}"\n}`, `<password>${S}</password>`, `db_password = "${S}"`, `"db": {"PASSWORD": "${S}"}`, `SECRET_KEY = 'django-insecure-${S}(x)'`,
  `secret_key_base: ${S}`, `Server=x;User Id=a;Password=${S};`, `glpat-${S}${S}`, `npm_${S}${S}${S}${S}`, `sshpass -p ${S} ssh x`, `clientSecret: '${S}'`, `DB_PASS=a(b${S}`, `password = ${S}`,
  `-----BEGIN PGP PRIVATE KEY BLOCK-----\n${S}\n-----END PGP PRIVATE KEY BLOCK-----`, `+-----BEGIN PRIVATE KEY-----\n+${S.repeat(6)}\n+${S.repeat(6)}`, `//registry.npmjs.org/:_authToken=${S}`,
];
test("secrets are hidden in every common format", () => {
  for (const x of formats) assert.ok(!redact(x).includes(S), redact(x));
  assert.doesNotMatch(redact("password=8675309123"), /8675309/);
});
test("ordinary code and prose stay word for word", () => {
  for (const x of ["const token = await refreshToken(user);", "  password: string;", "  token: string", "author: req.user.name,", "tokens = tokenizer.encode(text)", "Auth: implement the login flow",
    "maxTokens: options.limit", "return { accessToken: session.accessToken }", "authorId: number;", "authors = Author.objects.all()", "if (token==undefined) return", "const isAuthenticated = computeAuth()",
    "password: z.string().min(8)", "credentials: 'include'", "DB_PASSWORD=$DB_PASSWORD", "password: ${{ secrets.DB }}", "token: implement the refresh", "MAX_TOKENS=200000", "TOKEN_FILE=/run/secrets/token"]) assert.equal(redact(x), x);
});
test("redacting twice changes nothing more, and long input stays fast", () => {
  for (const x of formats) assert.equal(redact(redact(x)), redact(x));
  const t = Date.now();
  redact("a_".repeat(1e5)); redact("A".repeat(1e6)); redact("name: x\n".repeat(5e4)); redact("password: ".repeat(5e4)); redact('variable "password" { '.repeat(2e4)); redact("<a>b".repeat(1e5));
  assert.ok(Date.now() - t < 5000, `${Date.now() - t} ms`);
});
