// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeAll, describe, expect, spyOn, test, } from "bun:test";
import fs, {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createLogger, } from "../../logger";
import { migrateLegacyFirstBootFile, } from "./first-boot-migrate";

beforeAll(() => {
  createLogger({ level: "error", },);
},);

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0,)) {
    rmSync(root, { recursive: true, force: true, },);
  }
},);

/** Fresh checkout + state dirs under one scratch root. */
function scratch(): { root: string; configDir: string; promoDir: string } {
  const root = mkdtempSync(join(tmpdir(), "ll-fbm-",),);
  roots.push(root,);
  const configDir = join(root, "checkout",);
  const promoDir = join(root, "instance", "state",);
  mkdirSync(configDir, { recursive: true, },);
  return { root, configDir, promoDir, };
}

describe("migrateLegacyFirstBootFile", () => {
  test("is a no-op when checkout and state dirs coincide", () => {
    const { configDir, } = scratch();
    writeFileSync(join(configDir, "first-boot.yaml",), "secrets\n",);
    expect(migrateLegacyFirstBootFile(configDir, configDir, "first-boot.yaml",),).toBe("absent",);
    expect(readFileSync(join(configDir, "first-boot.yaml",), "utf8",),).toBe("secrets\n",);
  });

  test("reports absent when the legacy file is missing and creates nothing", () => {
    const { configDir, promoDir, } = scratch();
    expect(migrateLegacyFirstBootFile(configDir, promoDir, "first-boot.yaml",),).toBe("absent",);
    expect(existsSync(promoDir,),).toBe(false,);
  });

  test("reports absent when the legacy path is a directory", () => {
    const { configDir, promoDir, } = scratch();
    mkdirSync(join(configDir, "first-boot.yaml",),);
    expect(migrateLegacyFirstBootFile(configDir, promoDir, "first-boot.yaml",),).toBe("absent",);
    expect(existsSync(join(promoDir, "first-boot.yaml",),),).toBe(false,);
  });

  test("refuses to migrate through a symlinked source", () => {
    const { root, configDir, promoDir, } = scratch();
    writeFileSync(join(root, "real-secrets.yaml",), "target-secrets\n",);
    symlinkSync(join(root, "real-secrets.yaml",), join(configDir, "first-boot.yaml",),);
    expect(migrateLegacyFirstBootFile(configDir, promoDir, "first-boot.yaml",),).toBe("absent",);
    expect(existsSync(join(promoDir, "first-boot.yaml",),),).toBe(false,);
    expect(readFileSync(join(root, "real-secrets.yaml",), "utf8",),).toBe("target-secrets\n",);
  });

  test("keeps both files untouched when the destination is already claimed", () => {
    const { configDir, promoDir, } = scratch();
    mkdirSync(promoDir, { recursive: true, },);
    writeFileSync(join(configDir, "first-boot.yaml",), "legacy\n",);
    writeFileSync(join(promoDir, "first-boot.yaml",), "claimed\n",);
    expect(migrateLegacyFirstBootFile(configDir, promoDir, "first-boot.yaml",),).toBe("existed",);
    expect(readFileSync(join(configDir, "first-boot.yaml",), "utf8",),).toBe("legacy\n",);
    expect(readFileSync(join(promoDir, "first-boot.yaml",), "utf8",),).toBe("claimed\n",);
  });

  test("moves the file into a freshly created state dir with 0600 permissions", () => {
    const { configDir, promoDir, } = scratch();
    writeFileSync(join(configDir, "first-boot.yaml",), "moved-secrets\n",);
    expect(migrateLegacyFirstBootFile(configDir, promoDir, "first-boot.yaml",),).toBe("moved",);
    const target = join(promoDir, "first-boot.yaml",);
    expect(readFileSync(target, "utf8",),).toBe("moved-secrets\n",);
    expect(existsSync(join(configDir, "first-boot.yaml",),),).toBe(false,);
    expect(statSync(target,).mode & 0o777,).toBe(0o600,);
  });

  test("drops the claim and reports existed when the rename fails", () => {
    const { configDir, promoDir, } = scratch();
    writeFileSync(join(configDir, "first-boot.yaml",), "kept\n",);
    const rename = spyOn(fs, "renameSync",);
    rename.mockImplementationOnce(() => {
      throw new Error("EXDEV: cross-device link",);
    },);

    try {
      expect(migrateLegacyFirstBootFile(configDir, promoDir, "first-boot.yaml",),).toBe("existed",);
    } finally {
      rename.mockRestore();
    }

    expect(existsSync(join(promoDir, "first-boot.yaml",),),).toBe(false,);
    expect(readFileSync(join(configDir, "first-boot.yaml",), "utf8",),).toBe("kept\n",);
  });

  test("throws when the promotion path is an existing file", () => {
    const { root, configDir, } = scratch();
    writeFileSync(join(configDir, "first-boot.yaml",), "secrets\n",);
    const filePath = join(root, "not-a-dir",);
    writeFileSync(filePath, "occupied\n",);
    expect(() => migrateLegacyFirstBootFile(configDir, filePath, "first-boot.yaml",)).toThrow();
  });
});
