// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { backupStateBeforeSlugChange, LAST_SLUG_MARKER, } from "./state-backup-trigger";

const roots: string[] = [];

function tempRoot(): string {
  fs.mkdirSync(".tmp", { recursive: true, },);
  const root = fs.mkdtempSync(path.join(".tmp", "slug-backup-",),);
  roots.push(root,);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0,)) {
    fs.rmSync(root, { recursive: true, force: true, },);
  }
},);

describe("backupStateBeforeSlugChange", () => {
  test("first boot writes the marker and takes no backup", () => {
    const root = tempRoot();
    const backup = backupStateBeforeSlugChange({ LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "alpha", },);
    expect(backup,).toBeNull();
    const marker = path.join(root, LAST_SLUG_MARKER,);
    expect(fs.readFileSync(marker, "utf8",).trim(),).toBe("alpha",);
    expect(fs.statSync(marker,).mode & 0o777,).toBe(0o600,);
    expect(fs.existsSync(path.join(root, "backups",),),).toBe(false,);
  });

  test("slug change snapshots the old instance dir and updates the marker", () => {
    const root = tempRoot();
    const oldDir = path.join(root, "alpha",);
    fs.mkdirSync(oldDir, { recursive: true, },);
    fs.writeFileSync(path.join(oldDir, "loop-lore.db",), "db-bytes",);
    fs.writeFileSync(path.join(root, LAST_SLUG_MARKER,), "alpha\n",);

    const backup = backupStateBeforeSlugChange({ LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "beta", },);

    expect(backup,).not.toBeNull();
    expect(path.dirname(backup!,),).toBe(path.join(root, "backups",),);
    expect(path.basename(backup!,).startsWith("alpha-",),).toBe(true,);
    expect(fs.readFileSync(path.join(backup!, "loop-lore.db",), "utf8",),).toBe("db-bytes",);
    expect(fs.readFileSync(path.join(root, LAST_SLUG_MARKER,), "utf8",).trim(),).toBe("beta",);
  });

  test("same slug does nothing", () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, LAST_SLUG_MARKER,), "alpha\n",);
    const backup = backupStateBeforeSlugChange({ LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "alpha", },);
    expect(backup,).toBeNull();
    expect(fs.existsSync(path.join(root, "backups",),),).toBe(false,);
    expect(fs.readFileSync(path.join(root, LAST_SLUG_MARKER,), "utf8",).trim(),).toBe("alpha",);
  });

  test("snapshot failure still updates the marker and does not throw", () => {
    const root = tempRoot();
    fs.writeFileSync(path.join(root, LAST_SLUG_MARKER,), "missing\n",);
    let backup: string | null = "unset" as unknown as string;
    expect(() => {
      backup = backupStateBeforeSlugChange({ LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "beta", },);
    },).not.toThrow();

    expect(backup,).toBeNull();
    expect(fs.readFileSync(path.join(root, LAST_SLUG_MARKER,), "utf8",).trim(),).toBe("beta",);
  });

  test("read-only caller writes nothing", () => {
    const root = tempRoot();
    const backup = backupStateBeforeSlugChange(
      { LOOP_LORE_STATE_DIR: root, LOOP_LORE_INSTANCE: "alpha", },
      undefined,
      { skipFirstBootPromotion: true, },
    );

    expect(backup,).toBeNull();
    expect(fs.existsSync(path.join(root, LAST_SLUG_MARKER,),),).toBe(false,);
  });

  test("ephemeral port 0 does nothing", () => {
    const root = tempRoot();
    const backup = backupStateBeforeSlugChange(
      { LOOP_LORE_STATE_DIR: root, },
      { host: "localhost", port: 0, },
    );

    expect(backup,).toBeNull();
    expect(fs.existsSync(path.join(root, LAST_SLUG_MARKER,),),).toBe(false,);
  });
});
