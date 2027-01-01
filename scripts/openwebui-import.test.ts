// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";

setDefaultTimeout(30_000,);

const ROOT = path.join(import.meta.dir, "..",);
const tmpRoots: string[] = [];

function spawnCli(...args: string[]) {
  return Bun.spawnSync(
    [process.execPath, path.join(ROOT, "scripts", "openwebui-import.ts",), ...args,],
    { cwd: ROOT, },
  );
}

function makeSourceDir(prefix: string,): string {
  const base = path.join(ROOT, ".tmp", "openwebui-import-cli-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  const dir = fs.mkdtempSync(path.join(base, prefix,),);
  tmpRoots.push(dir,);
  return dir;
}

afterEach(() => {
  for (const dir of tmpRoots.splice(0,)) {
    fs.rmSync(dir, { recursive: true, force: true, },);
  }
},);

describe("scripts/openwebui-import.ts", () => {
  test("--help exits 0 with the generated brief", () => {
    const proc = spawnCli("--help",);
    expect(proc.exitCode,).toBe(0,);
    expect(proc.stdout.toString(),).toContain("Plan or run an ordered, safe OpenWebUI import into loop-lore.",);
  });

  test("an unknown option exits 1", () => {
    expect(spawnCli("--no-such-flag",).exitCode,).toBe(1,);
  });

  test("--commit without --owner refuses safely before touching a source", () => {
    const proc = spawnCli(".tmp/no-such-source", "--commit",);
    expect(proc.exitCode,).toBe(1,);
    expect(proc.stderr.toString(),).toContain("--commit requires --owner",);
  });

  test("dry-run default prints a JSON plan without writing the source", () => {
    const sourceDir = makeSourceDir("dry-",);
    const dbPath = path.join(sourceDir, "webui.db",);
    const db = new Database(dbPath,);
    db.exec(`
      CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
      INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');
      CREATE TABLE chat (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        title TEXT,
        chat TEXT,
        current_message_id TEXT,
        created_at INTEGER,
        updated_at INTEGER
      );
      INSERT INTO chat (id, user_id, title, chat, current_message_id, created_at, updated_at)
      VALUES ('cli-chat', 'u1', 'CLI chat', '{"id":"cli-chat","title":"CLI chat","models":[],"tags":[]}', 'cli-m1', 1710000000, 1710000001);
      CREATE TABLE chat_message (
        id TEXT PRIMARY KEY,
        chat_id TEXT,
        role TEXT,
        parent_id TEXT,
        content TEXT,
        output TEXT,
        model_id TEXT,
        created_at INTEGER
      );
      INSERT INTO chat_message (id, chat_id, role, parent_id, content, output, model_id, created_at)
      VALUES ('cli-m1', 'cli-chat', 'user', NULL, '"hello cli"', NULL, NULL, 1710000000);
    `,);
    db.close(false,);
    const bytesBefore = fs.readFileSync(dbPath,);

    const proc = spawnCli(sourceDir,);
    expect(proc.exitCode,).toBe(0,);
    const plan = JSON.parse(proc.stdout.toString(),) as {
      kind: string;
      mode: string;
      steps: Array<{ id: string; counts: Record<string, number> }>;
    };
    expect(plan.kind,).toBe("openwebui-import-plan",);
    expect(plan.mode,).toBe("dry-run",);
    const chatsStep = plan.steps.find((step,) => step.id === "S2-chats");
    expect(chatsStep?.counts,).toEqual({ chats: 1, messages: 1, },);
    expect(fs.readFileSync(dbPath,),).toEqual(bytesBefore,);
  });
});
