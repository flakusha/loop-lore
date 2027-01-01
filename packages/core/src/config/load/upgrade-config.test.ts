// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// packages/core/src/config/load/upgrade-config.test.ts — promotion-file upgrades.

import { describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Logger, } from "../../logger/types";
import { FIRST_BOOT_FILE, } from "./first-boot";
import {
  applyConfigUpgrade,
  createFsConfigUpgradeWriter,
  PROMOTED_SECRET_PATHS,
  upgradePromotedConfig,
} from "./upgrade-config";
import { readConfigPath, } from "./upgrade-merge";

const ORIGINAL = [
  "# operator note - keep",
  "nsfw:",
  '  piiSecret: "keep-me"',
  "  # nested note",
  "",
].join("\n",);

const SECRETS = {
  "nsfw.reporterHashSecret": "hash-1",
  "observability.telemetry.piiSecret": "telemetry-1",
  "byoKey.encryptionKey": "byo-1",
};

function scratch(): { dir: string; target: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(join(tmpdir(), "config-upgrade-",),);
  const target = join(dir, FIRST_BOOT_FILE,);
  return { dir, target, cleanup: () => fs.rmSync(dir, { recursive: true, force: true, },), };
}

function captureLogger(): { messages: string[]; warnings: string[]; logger: Pick<Logger, "info" | "warn"> } {
  const messages: string[] = [];
  const warnings: string[] = [];
  const logger = {
    info(message: string | Record<string, unknown>,): void {
      messages.push(String(message,),);
    },
    warn(message: string | Record<string, unknown>,): void {
      warnings.push(String(message,),);
    },
  };

  return { messages, warnings, logger, };
}

describe("upgradePromotedConfig", () => {
  test("appends missing promoted secrets, preserving comments, values and mode", () => {
    const { dir, target, cleanup, } = scratch();
    try {
      fs.writeFileSync(target, ORIGINAL, { mode: 0o600, },);
      const captured = captureLogger();
      const result = upgradePromotedConfig({ directory: dir, secrets: SECRETS, logger: captured.logger, },);

      expect(result.addedKeys,).toEqual([
        "nsfw.reporterHashSecret",
        "observability.telemetry.piiSecret",
        "byoKey.encryptionKey",
      ],);

      const written = fs.readFileSync(target, "utf8",);
      for (const line of ORIGINAL.split("\n",)) {
        if (line !== "") { expect(written,).toContain(line,); }
      }

      expect(written,).toContain("  reporterHashSecret: hash-1",);
      expect(written,).toContain("    piiSecret: telemetry-1",);
      expect(written,).toContain("byoKey:",);
      expect(written,).toContain("  encryptionKey: byo-1",);
      expect(captured.messages,).toContain("config upgraded: 3 keys added",);
      expect(fs.statSync(target,).mode & 0o777,).toBe(0o600,);
    } finally {
      cleanup();
    }
  });

  test("no-ops on a current promotion file without calling the writer", () => {
    const { dir, target, cleanup, } = scratch();
    const current = [
      "nsfw:",
      '  piiSecret: "a"',
      '  reporterHashSecret: "b"',
      "observability:",
      "  telemetry:",
      '    piiSecret: "c"',
      "byoKey:",
      '  encryptionKey: "d"',
      "",
    ].join("\n",);

    try {
      fs.writeFileSync(target, current, { mode: 0o600, },);
      const captured = captureLogger();
      const result = upgradePromotedConfig({
        directory: dir,
        secrets: SECRETS,
        logger: captured.logger,
        writer: {
          write(): void {
            throw new Error("writer must not be called",);
          },
        },
      },);

      expect(result.addedKeys,).toEqual([],);
      expect(fs.readFileSync(target, "utf8",),).toBe(current,);
      expect(captured.messages,).toEqual([],);
    } finally {
      cleanup();
    }
  });

  test("a failed atomic write leaves the original file byte-identical and logs a warning", () => {
    const { dir, target, cleanup, } = scratch();
    try {
      fs.writeFileSync(target, ORIGINAL, { mode: 0o600, },);
      const before = fs.readFileSync(target,);
      const captured = captureLogger();
      const result = upgradePromotedConfig({
        directory: dir,
        secrets: SECRETS,
        logger: captured.logger,
        writer: {
          write(): void {
            throw new Error("simulated rename failure",);
          },
        },
      },);

      expect(result.addedKeys,).toEqual([],);
      expect(fs.readFileSync(target,),).toEqual(before,);
      expect(captured.warnings.join(" ",),).toContain("config upgrade failed; original config kept",);
      expect(captured.messages,).toEqual([],);
    } finally {
      cleanup();
    }
  });

  test("an unparsable promotion file is left untouched", () => {
    const { dir, target, cleanup, } = scratch();
    const malformed = "nsfw: [unterminated\n";
    try {
      fs.writeFileSync(target, malformed, { mode: 0o600, },);
      const captured = captureLogger();
      const result = upgradePromotedConfig({ directory: dir, secrets: SECRETS, logger: captured.logger, },);
      expect(result.addedKeys,).toEqual([],);
      expect(fs.readFileSync(target, "utf8",),).toBe(malformed,);
      expect(captured.warnings.join(" ",),).toContain("not valid YAML",);
    } finally {
      cleanup();
    }
  });

  test("skips promoted keys already supplied by env or an operator config", () => {
    const { dir, target, cleanup, } = scratch();
    const inMemoryConfig = {
      nsfw: { reporterHashSecret: SECRETS["nsfw.reporterHashSecret"], },
      observability: { telemetry: { piiSecret: SECRETS["observability.telemetry.piiSecret"], }, },
      byoKey: { encryptionKey: SECRETS["byoKey.encryptionKey"], },
    };

    try {
      fs.writeFileSync(target, ORIGINAL, { mode: 0o600, },);
      const captured = captureLogger();
      const result = upgradePromotedConfig({
        directory: dir,
        inMemoryConfig,
        logger: captured.logger,
        writer: {
          write(): void {
            throw new Error("writer must not be called",);
          },
        },
      },);

      expect(result.addedKeys,).toEqual([],);
      expect(fs.readFileSync(target, "utf8",),).toBe(ORIGINAL,);
      expect(captured.messages,).toEqual([],);
    } finally {
      cleanup();
    }
  });
});

describe("createFsConfigUpgradeWriter", () => {
  test("replaces the target atomically and preserves its mode", () => {
    const { target, cleanup, } = scratch();
    try {
      fs.writeFileSync(target, ORIGINAL, { mode: 0o640, },);
      const content = 'nsfw:\n  piiSecret: "replaced"\n';
      createFsConfigUpgradeWriter().write({ target, content, mode: 0o640, },);
      expect(fs.readFileSync(target, "utf8",),).toBe(content,);
      expect(fs.statSync(target,).mode & 0o777,).toBe(0o640,);
    } finally {
      cleanup();
    }
  });
});

describe("applyConfigUpgrade", () => {
  test("promotion contract is the generated secret subset", () => {
    expect(PROMOTED_SECRET_PATHS,).toEqual([
      "nsfw.piiSecret",
      "nsfw.reporterHashSecret",
      "observability.telemetry.piiSecret",
      "byoKey.encryptionKey",
    ],);
  });

  test("fills only in-memory paths that are absent", () => {
    const config = { nsfw: { piiSecret: "env-value", }, };
    const upgraded = {
      addedKeys: ["nsfw.reporterHashSecret",],
      merged: { nsfw: { reporterHashSecret: "generated", }, },
    };

    const applied = applyConfigUpgrade({ config, upgraded, },);
    expect(readConfigPath(applied, "nsfw.piiSecret",).value,).toBe("env-value",);
    expect(readConfigPath(applied, "nsfw.reporterHashSecret",).value,).toBe("generated",);
    expect(readConfigPath(config, "nsfw.reporterHashSecret",).found,).toBe(false,);
  });
});
