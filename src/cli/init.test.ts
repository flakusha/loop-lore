// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/cli/init.test.ts — `bun run init` CLI: single-writer contract.

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, } from "node:fs";
import { join, resolve, } from "node:path";
import { ensureFirstBootPiiSecretsWithOutcome, FIRST_BOOT_FILE, } from "../config/load/first-boot";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import { createLogger, } from "../logger";
import { classifyPromotion, parseInitArgs, resolveVendorSyncRoot, runInit, } from "./init";

beforeEach(() => {
  createLogger({ level: "error", },);
  mkdirSync(".tmp", { recursive: true, },);
},);

const SECRET_ENV = [
  "NSFW_PII_SECRET",
  "NSFW_FLAG_REPORTER_HASH_SECRET",
  "NSFW_MODERATION_HMAC_SECRET",
  "TELEMETRY_PII_SECRET",
];

/** Prod-like empty env (no NODE_ENV, no secrets). Returns a restore fn. */
function emptyEnv(): () => void {
  const saved = new Map<string, string | undefined>();
  for (const key of [...SECRET_ENV, "NODE_ENV",]) {
    saved.set(key, process.env[key],);
    delete process.env[key];
  }

  return () => {
    for (const [key, value,] of saved) {
      if (value === undefined) { delete process.env[key]; }
      else { process.env[key] = value; }
    }
  };
}

/** Fixture dir INSIDE the worktree's .tmp/ (never a fixed shared path). */
function scratchDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(".tmp", "init-cli-",),);
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true, },), };
}

/** Defaults config, the same decision input a fresh clone's first boot sees. */
function defaults(): Config {
  return createConfigSchema().defaults;
}

/** Blank out generated secret values so two runs compare structurally. */
function normalize(content: string,): string {
  return content.replaceAll(/"[A-Za-z0-9+/=]{32,}"/g, `"<secret>"`,);
}

describe("parseInitArgs", () => {
  test("recognizes --force", () => {
    expect(parseInitArgs(["--force",],),).toEqual({ force: true, withVendor: false, },);
  });

  test("recognizes --with-vendor alone and combined with --force", () => {
    expect(parseInitArgs(["--with-vendor",],),).toEqual({ force: false, withVendor: true, },);
    expect(parseInitArgs(["--force", "--with-vendor",],),).toEqual({ force: true, withVendor: true, },);
  });

  test("defaults to no force and no vendor sync", () => {
    expect(parseInitArgs([],),).toEqual({ force: false, withVendor: false, },);
  });

  test("rejects unknown arguments", () => {
    expect(() => parseInitArgs(["--wat",],)).toThrow(/unknown argument/u,);
  });
});

describe("resolveVendorSyncRoot", () => {
  test("prefers the checkout holding scripts/vendor.ts, even from a nested directory", () => {
    const { dir, cleanup, } = scratchDir();
    try {
      mkdirSync(join(dir, "scripts",), { recursive: true, },);
      writeFileSync(join(dir, "scripts", "vendor.ts",), "// fixture\n",);
      writeFileSync(join(dir, ".git",), "gitdir: /nonexistent/main/.git/worktrees/fixture\n",);
      const nested = join(dir, "nested",);
      mkdirSync(nested,);
      expect(resolveVendorSyncRoot(dir,),).toBe(resolve(dir,),);
      expect(resolveVendorSyncRoot(nested,),).toBe(resolve(dir,),);
    } finally {
      cleanup();
    }
  });

  test("falls back to the init directory when its checkout has no vendor script", () => {
    const { dir, cleanup, } = scratchDir();
    try {
      mkdirSync(join(dir, ".git",),);
      expect(resolveVendorSyncRoot(dir,),).toBe(resolve(dir,),);
    } finally {
      cleanup();
    }
  });

  test("declines a main repo root that lacks scripts/vendor.ts", () => {
    const { dir, cleanup, } = scratchDir();
    try {
      const main = resolve(dir, "main",);
      const worktree = resolve(dir, "worktree",);
      mkdirSync(join(main, ".git",), { recursive: true, },);
      mkdirSync(worktree,);
      writeFileSync(join(worktree, ".git",), `gitdir: ${join(main, ".git", "worktrees", "fixture",)}\n`,);
      mkdirSync(join(main, "scripts",), { recursive: true, },);
      writeFileSync(join(main, "scripts", "vendor.ts",), "// fixture\n",);
      expect(resolveVendorSyncRoot(worktree,),).toBe(resolve(main,),);
      rmSync(join(main, "scripts", "vendor.ts",),);
      expect(resolveVendorSyncRoot(worktree,),).toBe(resolve(worktree,),);
    } finally {
      cleanup();
    }
  });
});

describe("classifyPromotion", () => {
  test("existed-adopted reports adoption, not a write", () => {
    const result = classifyPromotion("existed-adopted", "/proj",);
    expect(result.code,).toBe(0,);
    expect(result.message,).toContain("adopted",);
    expect(result.message,).not.toContain("written",);
  });

  test("operator-owned config without force names the real file and omits --force", () => {
    const { dir, cleanup, } = scratchDir();
    try {
      writeFileSync(join(dir, "config.yaml",), "server:\n  port: 9\n",);
      const result = classifyPromotion("skipped-operator-config", dir,);
      expect(result.code,).toBe(1,);
      expect(result.message,).toContain("config.yaml",);
      expect(result.message,).not.toContain("--force",);
    } finally {
      cleanup();
    }
  });
});

describe("runInit", () => {
  test("fresh clone writes the promoted file, prints its path, mode 0600", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const result = runInit({ directory: dir, force: false, },);
      expect(result.code,).toBe(0,);
      expect(result.filePath,).toBe(join(dir, FIRST_BOOT_FILE,),);
      expect(existsSync(result.filePath ?? "",),).toBe(true,);
      expect(statSync(result.filePath ?? "",).mode & 0o777,).toBe(0o600,);
      const content = readFileSync(result.filePath ?? "", "utf8",);
      for (const match of content.matchAll(/"([A-Za-z0-9+/=]{32,})"/g,)) {
        const secret = match[1];
        expect(secret === undefined ? 0 : secret.length,).toBeGreaterThanOrEqual(32,);
      }

      expect(content,).toContain("nsfw:",);
      expect(content,).toContain("observability:",);
    } finally {
      restore();
      cleanup();
    }
  });

  test("refuses a pre-existing config file and leaves files untouched", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      writeFileSync(join(dir, "config.yaml",), "server:\n  port: 1\n",);
      const before = readFileSync(join(dir, "config.yaml",), "utf8",);
      const result = runInit({ directory: dir, force: false, },);
      expect(result.code,).toBe(1,);
      expect(result.message,).toMatch(/Refusing/u,);
      expect(readFileSync(join(dir, "config.yaml",), "utf8",),).toBe(before,);
      expect(existsSync(join(dir, FIRST_BOOT_FILE,),),).toBe(false,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("refuses an existing promoted file without --force, overwrites with it", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const promoted = join(dir, FIRST_BOOT_FILE,);
      writeFileSync(promoted, 'nsfw:\n  piiSecret: "stale-value-not-a-real-secret!!"\n', { mode: 0o600, },);
      const stale = readFileSync(promoted, "utf8",);
      const refused = runInit({ directory: dir, force: false, },);
      expect(refused.code,).toBe(1,);
      expect(readFileSync(promoted, "utf8",),).toBe(stale,);
      const forced = runInit({ directory: dir, force: true, },);
      expect(forced.code,).toBe(0,);
      const fresh = readFileSync(promoted, "utf8",);
      expect(fresh,).not.toBe(stale,);
      expect(statSync(promoted,).mode & 0o777,).toBe(0o600,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("--force with an operator config refuses and restores the promoted file byte-identical", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      writeFileSync(join(dir, "config.yaml",), "server:\n  port: 7\n",);
      const promoted = join(dir, FIRST_BOOT_FILE,);
      writeFileSync(promoted, 'nsfw:\n  piiSecret: "operator-stale-value-not-a-secret!!"\n', { mode: 0o600, },);
      const before = readFileSync(promoted,);
      const result = runInit({ directory: dir, force: true, },);
      expect(result.code,).toBe(1,);
      expect(result.message,).toContain("config.yaml",);
      expect(result.message,).not.toContain("--force",);
      expect(readFileSync(promoted,),).toEqual(before,);
      expect(statSync(promoted,).mode & 0o777,).toBe(0o600,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("--force restores the promoted file when the writer throws", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const promoted = join(dir, FIRST_BOOT_FILE,);
      writeFileSync(promoted, 'nsfw:\n  piiSecret: "operator-value-not-a-real-secret!!"\n', { mode: 0o600, },);
      // writeFirstBootFile opens `${target}.${pid}.tmp` with O_EXCL; a planted
      // stub makes the publish throw AFTER the aside rename, exercising the
      // restore path.
      const tmpStub = join(dir, `${FIRST_BOOT_FILE}.${process.pid}.tmp`,);
      writeFileSync(tmpStub, "x",);
      const before = readFileSync(promoted,);
      expect(() => runInit({ directory: dir, force: true, },)).toThrow();
      expect(readFileSync(promoted,),).toEqual(before,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("only an env config present, no force: names the env file, no --force", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      mkdirSync(join(dir, "configs",), { recursive: true, },);
      writeFileSync(join(dir, "configs", "env.toml",), "PORT = 1\n",);
      const result = runInit({ directory: dir, force: false, },);
      expect(result.code,).toBe(1,);
      expect(result.message,).toContain("env.toml",);
      expect(result.message,).not.toContain("--force",);
      expect(existsSync(join(dir, FIRST_BOOT_FILE,),),).toBe(false,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("only the promoted file present, no force: suggests --force", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      writeFileSync(join(dir, FIRST_BOOT_FILE,), "# promoted\n", { mode: 0o600, },);
      const result = runInit({ directory: dir, force: false, },);
      expect(result.code,).toBe(1,);
      expect(result.message,).toContain("--force",);
    } finally {
      restore();
      cleanup();
    }
  });

  test("refuses with a --force hint when only env secrets exist beside the file", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      process.env["NSFW_PII_SECRET"] = "a".repeat(40,);
      process.env["TELEMETRY_PII_SECRET"] = "b".repeat(40,);
      writeFileSync(join(dir, FIRST_BOOT_FILE,), "# pre-existing\n", { mode: 0o600, },);
      const result = runInit({ directory: dir, force: false, },);
      expect(result.code,).toBe(1,);
      expect(result.message,).toMatch(/--force/u,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("single writer: CLI output matches first boot for the same defaults", () => {
    const restore = emptyEnv();
    const bootDir = scratchDir();
    const cliDir = scratchDir();
    try {
      const boot = ensureFirstBootPiiSecretsWithOutcome(bootDir.dir, defaults(),);
      expect(boot.promotion,).toBe("created",);
      const cli = runInit({ directory: cliDir.dir, force: false, },);
      expect(cli.code,).toBe(0,);
      const bootContent = normalize(readFileSync(join(bootDir.dir, FIRST_BOOT_FILE,), "utf8",),);
      const cliContent = normalize(readFileSync(join(cliDir.dir, FIRST_BOOT_FILE,), "utf8",),);
      expect(cliContent,).toBe(bootContent,);
    } finally {
      restore();
      bootDir.cleanup();
      cliDir.cleanup();
    }
  });

  test("--with-vendor calls the injected seam once after a successful promotion", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    let calls = 0;
    try {
      const result = runInit({
        directory: dir,
        force: false,
        withVendor: true,
        syncVendor: () => {
          calls++;
          return { ok: true, };
        },
      },);

      expect(result.code,).toBe(0,);
      expect(result.message,).toContain("Promoted config written",);
      expect(existsSync(join(dir, FIRST_BOOT_FILE,),),).toBe(true,);
      expect(calls,).toBe(1,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("--with-vendor failure exits 2, keeps the promotion outcome, and names retry commands", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    let calls = 0;
    try {
      const result = runInit({
        directory: dir,
        force: false,
        withVendor: true,
        syncVendor: () => {
          calls++;
          return { ok: false, error: "manifest pin unreachable", };
        },
      },);

      expect(result.code,).toBe(2,);
      expect(result.message,).toContain("Promoted config written",);
      expect(result.message,).toContain("manifest pin unreachable",);
      expect(result.message,).toContain("bun run vendor:sync",);
      expect(result.message,).toContain("bun run vendor:sync -- --dry-run",);
      expect(existsSync(join(dir, FIRST_BOOT_FILE,),),).toBe(true,);
      expect(readFileSync(join(dir, FIRST_BOOT_FILE,), "utf8",),).not.toContain("binaryPath",);
      expect(calls,).toBe(1,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("a refused promotion never invokes the vendor seam", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    let calls = 0;
    try {
      writeFileSync(join(dir, "config.yaml",), "server:\n  port: 1\n",);
      const result = runInit({
        directory: dir,
        force: false,
        withVendor: true,
        syncVendor: () => {
          calls++;
          return { ok: true, };
        },
      },);

      expect(result.code,).toBe(1,);
      expect(calls,).toBe(0,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("--with-vendor forwards the sync-reported llama-swap binaryPath into the promoted config", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const binaryPath = "vendor/llama-swap/bin/llama-swap";
      const result = runInit({
        directory: dir,
        force: false,
        withVendor: true,
        syncVendor: () => ({ ok: true, binaryPaths: { "llama-swap": binaryPath, }, }),
      },);

      expect(result.code,).toBe(0,);
      expect(result.message,).toContain(binaryPath,);
      const content = readFileSync(join(dir, FIRST_BOOT_FILE,), "utf8",);
      expect(Bun.YAML.parse(content,),).toMatchObject({
        generation: { autoStart: { llamaSwap: { binaryPath, }, }, },
      },);
    } finally {
      restore();
      cleanup();
    }
  });

  test("--with-vendor keeps an operator-set binaryPath when the sync reports another", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const operatorPath = "/opt/custom/llama-swap";
      const promoted = join(dir, FIRST_BOOT_FILE,);
      const result = runInit({
        directory: dir,
        force: false,
        withVendor: true,
        syncVendor: () => {
          const original = readFileSync(promoted, "utf8",);
          writeFileSync(
            promoted,
            `${original}generation:\n  autoStart:\n    llamaSwap:\n      binaryPath: ${operatorPath}\n`,
            { mode: 0o600, },
          );

          return { ok: true, binaryPaths: { "llama-swap": "vendor/llama-swap/bin/llama-swap", }, };
        },
      },);

      expect(result.code,).toBe(0,);
      expect(result.message,).toContain(operatorPath,);
      const parsed = Bun.YAML.parse(readFileSync(promoted, "utf8",),) as {
        generation: { autoStart: { llamaSwap: { binaryPath: string } } };
      };

      expect(parsed.generation.autoStart.llamaSwap.binaryPath,).toBe(operatorPath,);
    } finally {
      restore();
      cleanup();
    }
  });

  test("--with-vendor success without binaryPaths leaves the promoted config untouched", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const result = runInit({
        directory: dir,
        force: false,
        withVendor: true,
        syncVendor: () => ({ ok: true, }),
      },);

      expect(result.code,).toBe(0,);
      expect(result.message,).not.toContain("binaryPath",);
      expect(readFileSync(join(dir, FIRST_BOOT_FILE,), "utf8",),).not.toContain("binaryPath",);
    } finally {
      restore();
      cleanup();
    }
  });
});

type SpawnSync = typeof Bun.spawnSync;

let originalSpawnSync: SpawnSync;

beforeEach(() => {
  originalSpawnSync = Bun.spawnSync;
},);

afterEach(() => {
  Bun.spawnSync = originalSpawnSync;
},);

/** Run the real default vendor-sync seam against stubbed spawn output. */
function runWithVendorOutput(stdout: string, exitCode = 0,) {
  const restore = emptyEnv();
  const { dir, cleanup, } = scratchDir();
  const cwds: string[] = [];
  Bun.spawnSync = ((cmd: string[], options: { cwd?: string },) => {
    expect(cmd,).toEqual([process.execPath, "run", "scripts/vendor.ts", "sync", "--json",],);
    cwds.push(options.cwd ?? "",);
    return {
      success: exitCode === 0,
      stdout: Buffer.from(stdout,),
      stderr: Buffer.from("",),
      exitCode,
    };
  }) as SpawnSync;

  const result = runInit({ directory: dir, force: false, withVendor: true, },);
  const promoted = join(dir, FIRST_BOOT_FILE,);
  return {
    result,
    dir,
    content: existsSync(promoted,) ? readFileSync(promoted, "utf8",) : "",
    cwds,
    cleanup: () => {
      restore();
      cleanup();
    },
  };
}

describe("defaultVendorSync", () => {
  test("fails closed on a nonzero sync exit and keeps the promotion", () => {
    const run = runWithVendorOutput("partial report\n", 3,);
    try {
      expect(run.result.code,).toBe(2,);
      expect(run.result.message,).toContain("exit code 3",);
      expect(run.result.message,).toContain("bun run vendor:sync",);
      expect(run.content,).not.toContain("binaryPath",);
      expect(run.cwds,).toHaveLength(1,);
    } finally {
      run.cleanup();
    }
  });

  test("rejects malformed sync output with the canonical error result", () => {
    const run = runWithVendorOutput("not json",);
    try {
      expect(run.result.code,).toBe(2,);
      expect(run.result.message,).toContain("malformed vendor sync JSON output",);
      expect(run.result.message,).not.toContain("missing data.sources",);
      expect(run.content,).not.toContain("binaryPath",);
    } finally {
      run.cleanup();
    }
  });

  test("rejects valid JSON without data.sources", () => {
    const run = runWithVendorOutput('{"data":{}}',);
    try {
      expect(run.result.code,).toBe(2,);
      expect(run.result.message,).toContain("malformed vendor sync JSON output: missing data.sources",);
    } finally {
      run.cleanup();
    }
  });

  test("rejects a null source entry", () => {
    const run = runWithVendorOutput('{"data":{"sources":[null]}}',);
    try {
      expect(run.result.code,).toBe(2,);
      expect(run.result.message,).toContain("malformed vendor sync JSON output: invalid source",);
    } finally {
      run.cleanup();
    }
  });

  test("skips invalid source entries and writes no binaryPath", () => {
    const run = runWithVendorOutput(
      '{"data":{"sources":[{"name":7,"binaryPath":"/x"},{"name":"llama-swap","binaryPath":""},{}]}}',
    );

    try {
      expect(run.result.code,).toBe(0,);
      expect(run.result.message,).not.toContain("binaryPath",);
      expect(run.content,).not.toContain("binaryPath",);
    } finally {
      run.cleanup();
    }
  });

  test("writes a valid sync-reported llama-swap binaryPath", () => {
    const run = runWithVendorOutput(
      '{"data":{"sources":[{"name":"llama-swap","binaryPath":"vendor/bin/llama-swap"}]}}',
    );

    try {
      expect(run.result.code,).toBe(0,);
      expect(Bun.YAML.parse(run.content,),).toMatchObject({
        generation: { autoStart: { llamaSwap: { binaryPath: "vendor/bin/llama-swap", }, }, },
      },);
    } finally {
      run.cleanup();
    }
  });
});

describe("configureLlamaSwapBinaryPath", () => {
  test("refuses an operator-set non-string binaryPath without overwriting it", () => {
    const restore = emptyEnv();
    const { dir, cleanup, } = scratchDir();
    try {
      const promoted = join(dir, FIRST_BOOT_FILE,);
      expect(() =>
        runInit({
          directory: dir,
          force: false,
          withVendor: true,
          syncVendor: () => {
            const original = readFileSync(promoted, "utf8",);
            writeFileSync(
              promoted,
              `${original}generation:\n  autoStart:\n    llamaSwap:\n      binaryPath: 42\n`,
              { mode: 0o600, },
            );

            return { ok: true, binaryPaths: { "llama-swap": "vendor/bin/llama-swap", }, };
          },
        },)
      ).toThrow(/Refusing to overwrite invalid generation\.autoStart\.llamaSwap\.binaryPath/u,);

      expect(readFileSync(promoted, "utf8",),).toContain("binaryPath: 42",);
    } finally {
      restore();
      cleanup();
    }
  });
});
