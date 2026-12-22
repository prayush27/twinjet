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
