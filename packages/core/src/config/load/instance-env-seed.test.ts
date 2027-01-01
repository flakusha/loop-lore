// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/load/instance-env-seed.test.ts — first-boot seeding of the
// per-instance env file (<instanceDir>/env).

import { afterEach, beforeEach, expect, test, } from "bun:test";
import fs, { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import path from "node:path";
import { resetEffectiveServerBindForTests, } from "../state-dir";
import { parseInstanceEnvContent, } from "./instance-env";
import { seedInstanceEnvFile, } from "./instance-env-seed";

const INSTANCE = "inst";
let stateRoot = "";

beforeEach(() => {
  stateRoot = mkdtempSync(path.join(tmpdir(), "loop-lore-instance-env-seed-",),);
  resetEffectiveServerBindForTests();
},);

afterEach(() => {
  resetEffectiveServerBindForTests();
  rmSync(stateRoot, { recursive: true, force: true, },);
},);

function baseEnv(): Record<string, string | undefined> {
  return { LOOP_LORE_STATE_DIR: stateRoot, LOOP_LORE_INSTANCE: INSTANCE, };
}

function envFilePath(): string {
  return path.join(stateRoot, INSTANCE, "env",);
}

function writeEnvFile(content: string,): void {
  mkdirSync(path.dirname(envFilePath(),), { recursive: true, },);
  writeFileSync(envFilePath(), content, "utf8",);
}

function parsedMap(content: string,): Map<string, string> {
  return new Map(parseInstanceEnvContent(content,).map(({ key, value, },) => [key, value,]),);
}

const SERVER = { host: "localhost", port: 3000, };

const PROD_SECRETS = [
  "NSFW_PII_SECRET",
  "NSFW_FLAG_REPORTER_HASH_SECRET",
  "TELEMETRY_PII_SECRET",
  "BYO_KEY_ENCRYPTION_KEY",
] as const;

test("production seeder writes all PII/BYOK secrets with 0600 file and 0700 dir", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), };
  const seeded = seedInstanceEnvFile(env, SERVER, { auth: { required: true, }, }, { seedProdSecrets: true, },);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
    ...PROD_SECRETS,
  ],);

  expect(statSync(envFilePath(),).mode & 0o777,).toBe(0o600,);
  expect(statSync(path.dirname(envFilePath(),),).mode & 0o777,).toBe(0o700,);
  const entries = parsedMap(readFileSync(envFilePath(), "utf8",),);
  for (const key of PROD_SECRETS) {
    expect(entries.get(key,)?.length ?? 0,).toBeGreaterThanOrEqual(32,);
    expect(env[key],).toBe(entries.get(key,),);
  }
});

test("explicit process env and config PII secrets are preserved without regeneration", () => {
  const envPii = "env-nsfw-pii-0123456789abcdef0123456789abcdef";
  const cfgReporter = "cfg-reporter-hash-0123456789abcdef0123456789";
  const cfgTelemetry = "cfg-telemetry-pii-0123456789abcdef0123456789";
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", NSFW_PII_SECRET: envPii, };
  const seeded = seedInstanceEnvFile(env, SERVER, {
    auth: { required: true, },
    nsfw: { reporterHashSecret: cfgReporter, },
    observability: { telemetry: { piiSecret: cfgTelemetry, }, },
  }, { seedProdSecrets: true, },);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
    "BYO_KEY_ENCRYPTION_KEY",
  ],);

  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.includes("NSFW_PII_SECRET",),).toBe(false,);
  expect(content.includes("NSFW_FLAG_REPORTER_HASH_SECRET",),).toBe(false,);
  expect(content.includes("TELEMETRY_PII_SECRET",),).toBe(false,);
  expect(env["NSFW_PII_SECRET"],).toBe(envPii,);
});

test("reporter-hash fallback env wins over a generated reporter secret", () => {
  const legacy = "legacy-hmac-0123456789abcdef0123456789abcdef";
  const env: Record<string, string | undefined> = { ...baseEnv(), NSFW_MODERATION_HMAC_SECRET: legacy, };
  const seeded = seedInstanceEnvFile(env, SERVER, { auth: { required: true, }, }, { seedProdSecrets: true, },);

  expect(seeded,).not.toContain("NSFW_FLAG_REPORTER_HASH_SECRET",);
  expect(readFileSync(envFilePath(), "utf8",).includes("NSFW_FLAG_REPORTER_HASH_SECRET",),).toBe(false,);
  expect(env["NSFW_MODERATION_HMAC_SECRET"],).toBe(legacy,);
  expect(env["NSFW_FLAG_REPORTER_HASH_SECRET"],).toBeUndefined();

  const viaPii: Record<string, string | undefined> = {
    ...baseEnv(),
    LOOP_LORE_INSTANCE: "inst-pii",
    NSFW_PII_SECRET: "pii-env-secret-0123456789abcdef0123456789",
  };

  const seededPii = seedInstanceEnvFile(viaPii, SERVER, { auth: { required: true, }, }, { seedProdSecrets: true, },);
  expect(seededPii,).not.toContain("NSFW_FLAG_REPORTER_HASH_SECRET",);
  expect(viaPii["NSFW_FLAG_REPORTER_HASH_SECRET"],).toBeUndefined();
});

test("re-boot reuses every seeded secret without rewriting the env file", () => {
  const first: Record<string, string | undefined> = { ...baseEnv(), };
  seedInstanceEnvFile(first, SERVER, { auth: { required: true, }, }, { seedProdSecrets: true, },);
  const before = readFileSync(envFilePath(), "utf8",);
  const fileValues = parsedMap(before,);

  const second: Record<string, string | undefined> = { ...baseEnv(), };
  expect(seedInstanceEnvFile(second, SERVER, { auth: { required: true, }, }, { seedProdSecrets: true, },),).toEqual(
    [],
  );

  expect(readFileSync(envFilePath(), "utf8",),).toBe(before,);
  for (
    const key of [
      "AUTH_JWT_SECRET",
      "AUTH_CSRF_SECRET",
      "AUTH_ADMIN_USERNAME",
      "AUTH_ADMIN_PASSWORD",
      "SERVER_ENCRYPTION_KEY",
      ...PROD_SECRETS,
    ]
  ) {
    expect(second[key],).toBe(fileValues.get(key,),);
  }
});

test("fresh instance seeds auth secrets and admin credentials mode 0600", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
  ],);

  expect(fs.existsSync(envFilePath(),),).toBe(true,);
  expect(statSync(envFilePath(),).mode & 0o777,).toBe(0o600,);

  const content = readFileSync(envFilePath(), "utf8",);
  const entries = parsedMap(content,);
  for (const key of seeded) {
    expect(entries.has(key,),).toBe(true,);
  }

  expect(entries.get("AUTH_ADMIN_USERNAME",),).toBe("admin",);
  expect((entries.get("AUTH_JWT_SECRET",) ?? "").length,).toBeGreaterThanOrEqual(32,);
  expect((entries.get("AUTH_CSRF_SECRET",) ?? "").length,).toBeGreaterThanOrEqual(32,);
  expect((entries.get("AUTH_ADMIN_PASSWORD",) ?? "").length,).toBeGreaterThan(0,);
  expect(entries.get("SERVER_ENCRYPTION_KEY",),).toMatch(/^[0-9a-f]{64}$/,);

  for (const key of seeded) {
    expect(env[key],).toBe(entries.get(key,),);
  }

  expect(env["AUTH_REQUIRED"],).toBe("true",);
});

test("re-boot adopts the seeded values without rewriting the file", () => {
  seedInstanceEnvFile({ ...baseEnv(), AUTH_REQUIRED: "true", }, SERVER,);
  const before = readFileSync(envFilePath(), "utf8",);
  const fileValues = parsedMap(before,);

  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([],);
  expect(readFileSync(envFilePath(), "utf8",),).toBe(before,);
  for (
    const key of [
      "AUTH_JWT_SECRET",
      "AUTH_CSRF_SECRET",
      "AUTH_ADMIN_USERNAME",
      "AUTH_ADMIN_PASSWORD",
      "SERVER_ENCRYPTION_KEY",
    ]
  ) {
    expect(env[key],).toBe(fileValues.get(key,),);
  }
});

test("a later blank duplicate does not replace the first non-blank value", () => {
  const original = "AUTH_JWT_SECRET=real\nAUTH_JWT_SECRET=\n";
  writeEnvFile(original,);
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).not.toContain("AUTH_JWT_SECRET",);
  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.startsWith(original,),).toBe(true,);
  const jwtEntries = parseInstanceEnvContent(content,).filter(({ key, },) => key === "AUTH_JWT_SECRET");
  expect(jwtEntries[0]?.value,).toBe("real",);
  expect(env["AUTH_JWT_SECRET"],).toBe("real",);
});

test("process env key is skipped and wins over generated value", () => {
  const env: Record<string, string | undefined> = {
    ...baseEnv(),
    AUTH_REQUIRED: "true",
    AUTH_JWT_SECRET: "operator-secret",
  };

  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
  ],);

  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.includes("AUTH_JWT_SECRET",),).toBe(false,);
  expect(env["AUTH_JWT_SECRET"],).toBe("operator-secret",);
});

test("partial file keeps existing line and appends only missing keys", () => {
  const original = "AUTH_JWT_SECRET=existing-secret\n";
  writeEnvFile(original,);
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
  ],);

  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.startsWith(original,),).toBe(true,);
  const appended = content.slice(original.length,);
  expect(appended.startsWith("\n# auto-seeded\n",),).toBe(true,);
  const entries = parsedMap(content,);
  expect(entries.get("AUTH_JWT_SECRET",),).toBe("existing-secret",);
  for (const key of seeded) {
    expect(entries.get(key,),).toBe(env[key],);
  }
});

test("ephemeral port 0 without pinned instance is a no-op", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  delete env["LOOP_LORE_INSTANCE"];
  const seeded = seedInstanceEnvFile(env, { host: "localhost", port: 0, },);

  expect(seeded,).toEqual([],);
  expect(fs.readdirSync(stateRoot,),).toEqual([],);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
});

test("read-only caller with skipFirstBootPromotion writes nothing", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER, undefined, { skipFirstBootPromotion: true, },);

  expect(seeded,).toEqual([],);
  expect(fs.existsSync(envFilePath(),),).toBe(false,);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
});

test("solo mode seeds only SERVER_ENCRYPTION_KEY and never AUTH_REQUIRED", () => {
  const env = baseEnv();
  expect(seedInstanceEnvFile(env, SERVER, { auth: { required: false, }, },),).toEqual(["SERVER_ENCRYPTION_KEY",],);
  expect(env["AUTH_REQUIRED"],).toBeUndefined();
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
  expect(env["SERVER_ENCRYPTION_KEY"],).toMatch(/^[0-9a-f]{64}$/,);
  expect(fs.existsSync(envFilePath(),),).toBe(true,);

  const envDefault: Record<string, string | undefined> = { ...baseEnv(), LOOP_LORE_INSTANCE: "inst-default", };
  expect(seedInstanceEnvFile(envDefault, SERVER,),).toEqual(["SERVER_ENCRYPTION_KEY",],);
  expect(envDefault["AUTH_REQUIRED"],).toBeUndefined();
  expect(envDefault["AUTH_JWT_SECRET"],).toBeUndefined();
  expect(envDefault["SERVER_ENCRYPTION_KEY"],).toMatch(/^[0-9a-f]{64}$/,);
});

test("existing unrelated key is preserved when seeding", () => {
  writeEnvFile("HONKBOX_API_KEY=keep-me\n",);
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
  ],);

  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.startsWith("HONKBOX_API_KEY=keep-me\n",),).toBe(true,);
  expect(parsedMap(content,).get("HONKBOX_API_KEY",),).toBe("keep-me",);
});

test("blank required value is replaced in place", () => {
  writeEnvFile("AUTH_JWT_SECRET=\n",);
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toContain("AUTH_JWT_SECRET",);
  const content = readFileSync(envFilePath(), "utf8",);
  const jwtLines = content.split("\n",).filter((line,) => line.startsWith("AUTH_JWT_SECRET=",));
  expect(jwtLines.length,).toBe(1,);
  const value = jwtLines[0]!.slice("AUTH_JWT_SECRET=".length,);
  expect(value.length,).toBeGreaterThanOrEqual(32,);
  expect(env["AUTH_JWT_SECRET"],).toBe(value,);
});

test("blank repair recognizes export and quoted forms", () => {
  writeEnvFile('export AUTH_JWT_SECRET=\nAUTH_CSRF_SECRET=""\n',);
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toContain("AUTH_JWT_SECRET",);
  expect(seeded,).toContain("AUTH_CSRF_SECRET",);
  const entries = parseInstanceEnvContent(readFileSync(envFilePath(), "utf8",),);
  const jwt = entries.filter(({ key, },) => key === "AUTH_JWT_SECRET");
  const csrf = entries.filter(({ key, },) => key === "AUTH_CSRF_SECRET");
  expect(jwt.length,).toBe(1,);
  expect(csrf.length,).toBe(1,);
  expect(jwt[0]!.value.length,).toBeGreaterThanOrEqual(32,);
  expect(csrf[0]!.value.length,).toBeGreaterThanOrEqual(32,);
  expect(env["AUTH_JWT_SECRET"],).toBe(jwt[0]!.value,);
  expect(env["AUTH_CSRF_SECRET"],).toBe(csrf[0]!.value,);
});

test("config-provided auth value is skipped", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const seeded = seedInstanceEnvFile(env, SERVER, {
    auth: { required: true, jwtSecret: "cfg-jwt", adminUsername: "operator", },
  },);

  expect(seeded,).toEqual(["AUTH_CSRF_SECRET", "AUTH_ADMIN_PASSWORD", "SERVER_ENCRYPTION_KEY",],);
  const content = readFileSync(envFilePath(), "utf8",);
  expect(content.includes("AUTH_JWT_SECRET",),).toBe(false,);
  expect(content.includes("AUTH_ADMIN_USERNAME",),).toBe(false,);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
  expect(env["AUTH_ADMIN_USERNAME"],).toBeUndefined();
});

test("SERVER_ENCRYPTION_KEY is seeded even when encryption is disabled", () => {
  const off: Record<string, string | undefined> = baseEnv();
  const seededOff = seedInstanceEnvFile(off, SERVER, { encryption: { required: false, }, },);
  expect(seededOff,).toEqual(["SERVER_ENCRYPTION_KEY",],);
  const value = parsedMap(readFileSync(envFilePath(), "utf8",),).get("SERVER_ENCRYPTION_KEY",);
  expect(value,).toMatch(/^[0-9a-f]{64}$/,);
  expect(off["SERVER_ENCRYPTION_KEY"],).toBe(value,);
  expect(off["AUTH_JWT_SECRET"],).toBeUndefined();

  const viaConfig: Record<string, string | undefined> = { ...baseEnv(), LOOP_LORE_INSTANCE: "inst2", };
  expect(seedInstanceEnvFile(viaConfig, SERVER, { encryption: { enabled: true, }, },),).toEqual([
    "SERVER_ENCRYPTION_KEY",
  ],);

  expect(viaConfig["AUTH_JWT_SECRET"],).toBeUndefined();
});

test("AUTH_REQUIRED=1 seeds the required auth secrets", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "1", };
  const seeded = seedInstanceEnvFile(env, SERVER,);

  expect(seeded,).toEqual([
    "AUTH_JWT_SECRET",
    "AUTH_CSRF_SECRET",
    "AUTH_ADMIN_USERNAME",
    "AUTH_ADMIN_PASSWORD",
    "SERVER_ENCRYPTION_KEY",
  ],);
});

test("configured server encryption key is never regenerated", () => {
  const env: Record<string, string | undefined> = { ...baseEnv(), ENCRYPTION_REQUIRED: "true", };
  const config = { encryption: { required: true, serverEncryptionKey: "operator-encryption-key", }, };
  const seeded = seedInstanceEnvFile(env, SERVER, config,);

  expect(seeded,).toEqual([],);
  expect(fs.existsSync(envFilePath(),),).toBe(false,);
  expect(env["SERVER_ENCRYPTION_KEY"],).toBeUndefined();
  expect(config.encryption.serverEncryptionKey,).toBe("operator-encryption-key",);
});

test("unwritable instance dir warns and returns without throwing", () => {
  if (typeof process.getuid === "function" && process.getuid() === 0) { return; }
  const instanceDir = path.join(stateRoot, INSTANCE,);
  mkdirSync(instanceDir, { recursive: true, },);
  chmodSync(instanceDir, 0o500,);
  const env: Record<string, string | undefined> = { ...baseEnv(), AUTH_REQUIRED: "true", };
  const originalWrite = process.stderr.write;
  const warnings: string[] = [];
  process.stderr.write = ((chunk: unknown,) => {
    warnings.push(String(chunk,),);
    return true;
  }) as typeof process.stderr.write;

  let seeded: string[] = [];
  try {
    expect(() => {
      seeded = seedInstanceEnvFile(env, SERVER,);
    },).not.toThrow();
  } finally {
    process.stderr.write = originalWrite;
    chmodSync(instanceDir, 0o700,);
  }

  expect(seeded,).toEqual([],);
  expect(warnings.length,).toBeGreaterThan(0,);
  expect(env["AUTH_JWT_SECRET"],).toBeUndefined();
  expect(fs.existsSync(envFilePath(),),).toBe(false,);
});

test("concurrent seeds keep one intact file and every caller agrees with it", async () => {
  const implUrl = new URL("./instance-env-seed.ts", import.meta.url,).href;
  const envUrl = new URL("./instance-env.ts", import.meta.url,).href;
  const scriptPath = path.join(stateRoot, "seed-child.ts",);
  writeFileSync(
    scriptPath,
    [
      `import fs from "node:fs";`,
      `import { seedInstanceEnvFile } from ${JSON.stringify(implUrl,)};`,
      `import { loadInstanceEnvFile } from ${JSON.stringify(envUrl,)};`,
      `const [outPath] = process.argv.slice(2);`,
      `await Bun.stdin.text();`,
      `const server = { host: "localhost", port: 3000 };`,
      `const env: Record<string, string | undefined> = ${
        JSON.stringify({ LOOP_LORE_STATE_DIR: stateRoot, LOOP_LORE_INSTANCE: INSTANCE, AUTH_REQUIRED: "true", },)
      };`,
      `const seeded = seedInstanceEnvFile(env, server);`,
      `const loaded = loadInstanceEnvFile(env, server);`,
      `fs.writeFileSync(outPath!, JSON.stringify({ seeded, loaded, env: { AUTH_JWT_SECRET: env.AUTH_JWT_SECRET, AUTH_CSRF_SECRET: env.AUTH_CSRF_SECRET, AUTH_ADMIN_USERNAME: env.AUTH_ADMIN_USERNAME, AUTH_ADMIN_PASSWORD: env.AUTH_ADMIN_PASSWORD } }));`,
    ].join("\n",),
  );

  const outs = [0, 1, 2,].map((i,) => path.join(stateRoot, `out-${i}.json`,));
  const procs = outs.map((out,) =>
    Bun.spawn(["bun", scriptPath, out,], {
      env: { PATH: process.env["PATH"] ?? "", },
      stdin: "pipe",
      stdout: "ignore",
      stderr: "pipe",
    },)
  );

  // Release all children together so their seed calls overlap.
  for (const proc of procs) {
    proc.stdin?.write("go\n",);
    proc.stdin?.end();
  }

  for (const proc of procs) {
    const code = await proc.exited;
    const stderr = code === 0 ? "" : await new Response(proc.stderr,).text();
    expect(code, stderr,).toBe(0,);
  }

  const content = readFileSync(envFilePath(), "utf8",);
  for (const line of content.split("\n",)) {
    if (line === "" || line.startsWith("#",)) { continue; }
    expect(line,).toMatch(/^[A-Za-z_][A-Za-z0-9_]*=.*$/,);
  }

  const keys = content.split("\n",).filter((line,) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(line,))
    .map((line,) => line.slice(0, line.indexOf("=",),));

  expect(keys.length,).toBeGreaterThan(0,);
  expect(new Set(keys,).size,).toBe(keys.length,);
  expect(content.endsWith("\n",),).toBe(true,);

  const fileMap = parsedMap(content,);
  for (const out of outs) {
    const result = JSON.parse(readFileSync(out, "utf8",),) as { env: Record<string, string | undefined> };
    for (const key of ["AUTH_JWT_SECRET", "AUTH_CSRF_SECRET", "AUTH_ADMIN_USERNAME", "AUTH_ADMIN_PASSWORD",]) {
      expect(result.env[key],).toBe(fileMap.get(key,),);
    }
  }
}, 15_000,);
