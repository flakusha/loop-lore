// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { Database, } from "bun:sqlite";
import { afterEach, describe, expect, setDefaultTimeout, test, } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import {
  extractOpenWebUiModelPresets,
  extractOpenWebUiPersonaMappingCandidate,
  extractOpenWebUiPresetPersonaData,
  extractOpenWebUiPromptTemplates,
  readOpenWebUiPresetPersonaData,
  sanitizeModelIdRef,
} from "./preset-persona-extractor";

setDefaultTimeout(30_000,);

function makeTmpRoot(): string {
  const base = path.join(process.cwd(), ".tmp", "openwebui-import-tests",);
  fs.mkdirSync(base, { recursive: true, },);
  return fs.mkdtempSync(path.join(base, "case-",),);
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

function collectKeys(value: unknown, out: string[] = [],): string[] {
  if (Array.isArray(value,)) {
    for (const entry of value) { collectKeys(entry, out,); }
    return out;
  }

  if (value && typeof value === "object") {
    for (const [key, entry,] of Object.entries(value as Record<string, unknown>,)) {
      out.push(key,);
      collectKeys(entry, out,);
    }
  }

  return out;
}

function assertNoSecretsOrRawHome(value: unknown, homePath: string,): void {
  const strings = collectStrings(value,);
  const joined = strings.join("\n",);
  expect(joined.includes(homePath,),).toBe(false,);
  expect(joined,).not.toContain("api_key",);
  expect(joined,).not.toContain("password",);
  expect(joined.toLowerCase(),).not.toContain("bearer ",);
  expect(joined.toLowerCase(),).not.toContain("cookie",);

  const keys = collectKeys(value,).map((k,) => k.toLowerCase());
  for (const key of keys) {
    // manifest.skippedSecrets is a COUNT of denied rows, not a secret-bearing field.
    if (key === "skippedsecrets") { continue; }
    expect(key.includes("password",),).toBe(false,);
    expect(key.includes("api_key",),).toBe(false,);
    expect(key.includes("apikey",),).toBe(false,);
    expect(key === "token" || key.endsWith("_token",) || key.includes("token",),).toBe(false,);
    expect(key.includes("cookie",),).toBe(false,);
    expect(key.includes("secret",),).toBe(false,);
    expect(key.includes("session",),).toBe(false,);
  }
}

function makeFixtureDb(dbPath: string,): Database {
  const db = new Database(dbPath,);
  db.exec(`
    CREATE TABLE alembic_version (version_num VARCHAR(32) NOT NULL);
    INSERT INTO alembic_version (version_num) VALUES ('3b7e1c9a5f20');

    CREATE TABLE model (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      base_model_id TEXT,
      name TEXT,
      meta TEXT,
      params TEXT,
      created_at INTEGER,
      updated_at INTEGER,
      is_active INTEGER,
      version_id TEXT
    );

    CREATE TABLE prompt (
      command TEXT PRIMARY KEY,
      user_id TEXT,
      name TEXT,
      content TEXT,
      data TEXT,
      meta TEXT,
      tags TEXT,
      is_active INTEGER,
      version_id TEXT,
      created_at INTEGER,
      updated_at INTEGER
    );

    CREATE TABLE prompt_history (
      id TEXT PRIMARY KEY,
      command TEXT,
      user_id TEXT,
      name TEXT,
      content TEXT,
      snapshot TEXT,
      version_id TEXT,
      created_at INTEGER
    );

    CREATE TABLE user (
      id TEXT PRIMARY KEY,
      name TEXT,
      username TEXT,
      email TEXT,
      profile_image_url TEXT,
      password TEXT,
      api_key TEXT
    );
  `,);

  const models = [
    {
      id: "llama3:latest",
      base: "llama3:latest",
      name: "Llama 3",
      params: {
        temperature: 0.7,
        top_p: 0.9,
        top_k: 40,
        min_p: 0.05,
        frequency_penalty: 0.1,
        num_gpu: 99,
        keep_alive: "5m",
        custom_params: { foo: "bar", api_key: "sk-secret", },
        api_key: "nope",
      },
      meta: {
        description: "general",
        capabilities: { vision: true, },
        tags: ["chat", "local",],
        profile_image_url: "/home/tester/pic.png",
      },
    },
    {
      id: "mistral:instruct",
      base: "mistral:latest",
      name: "Mistral",
      params: { temperature: 0.2, top_p: 0.8, },
      meta: { description: "fast", tags: ["fast",], },
    },
    {
      id: "gemma2:9b",
      base: "gemma2:9b",
      name: "Gemma 2",
      params: { temperature: 1.0, min_p: 0.0, },
      meta: { description: "gemma", },
    },
    {
      id: "qwen2:7b",
      base: "qwen2:7b",
      name: "Qwen2",
      params: { top_k: 20, frequency_penalty: 0.0, num_gpu: 1, },
      meta: { description: "qwen", capabilities: { web_search: false, }, },
    },
    {
      id: "phi3:mini",
      base: "phi3:mini",
      name: "Phi 3",
      params: { temperature: 0.4, keep_alive: "1h", },
      meta: { description: "phi", },
    },
    {
      id: "openchat:latest",
      base: "openchat:latest",
      name: "OpenChat",
      params: { temperature: 0.5, top_p: 0.95, top_k: 50, min_p: 0.1, frequency_penalty: 0.2, },
      meta: { description: "open", },
    },
    {
      id: "hf.co/bartowski/model.gguf",
      base: "hf.co/bartowski/model.gguf",
      name: "HF GGUF ref",
      params: { temperature: 0.3, },
      meta: { description: "hf ref", },
    },
    {
      id: "/home/tester/models/My Local Model.Q4_K_M.gguf",
      base: "/home/tester/models/base-model.gguf",
      name: "/home/tester/models/My Local Model.Q4_K_M.gguf",
      params: { temperature: 0.6, num_gpu: 2, custom_params: { path: "/home/tester/secret", token: "abc", }, },
      meta: { description: "local path model at /home/tester/models", tags: ["/home/tester/tag",], },
    },
    {
      id: "C:\\Users\\tester\\models\\win.gguf",
      base: "C:\\Users\\tester\\models\\base.gguf",
      name: "Windows local",
      params: { top_p: 1, keep_alive: "0", },
      meta: { description: "windows", },
    },
  ];

  const insertModel = db.query(
    `INSERT INTO model (id, user_id, base_model_id, name, meta, params, created_at, updated_at, is_active, version_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  let i = 0;
  for (const m of models) {
    i += 1;
    insertModel.run(
      m.id,
      "user-1",
      m.base,
      m.name,
      JSON.stringify(m.meta,),
      JSON.stringify(m.params,),
      1710000000 + i,
      1710001000 + i,
      1,
      `v${i}`,
    );
  }

  db.query(
    `INSERT INTO prompt (command, user_id, name, content, data, meta, tags, is_active, version_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "/summarize",
    "user-1",
    "Summarize",
    "Summarize the chat: {{input}}",
    "{}",
    "{}",
    "[]",
    1,
    "pv1",
    1710000000,
    1710000100,
  );

  db.query(
    `INSERT INTO prompt (command, user_id, name, content, data, meta, tags, is_active, version_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "/translate",
    "user-1",
    "Translate",
    "Translate to English. Keep path /home/tester/private out? should redact.",
    "{}",
    "{}",
    "[]",
    1,
    "pv2",
    1710000200,
    1710000300,
  );

  db.query(
    `INSERT INTO prompt_history (id, command, user_id, name, content, snapshot, version_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "ph1",
    "/summarize",
    "user-1",
    "Summarize old",
    "Old summarize {{input}}",
    JSON.stringify({ command: "/summarize", name: "Summarize old", content: "Old summarize {{input}}", },),
    "pv0",
    1709999999,
  );

  db.query(
    `INSERT INTO user (id, name, username, email, profile_image_url, password, api_key)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    "user-1",
    "Tester",
    "tester",
    "tester@example.com",
    "https://example.com/avatar.png?token=secret&x=1",
    "bcrypt-hash",
    "sk-user-secret",
  );

  return db;
}

describe("openwebui preset/persona extractor", () => {
  let dir: string;

  afterEach(() => {
    if (dir) { fs.rmSync(dir, { recursive: true, force: true, },); }
  },);

  test("extracts 9 model presets with allowlisted params only and no credential/path leakage", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    try {
      const { modelPresets, warnings, } = extractOpenWebUiModelPresets(db, { homePath: "/home/tester", },);

      expect(warnings,).toEqual([],);
      expect(modelPresets.length,).toBe(9,);
      // Deterministic by sanitized sourceId, then name.
      expect(modelPresets.map((m,) => [m.sourceId, m.name, m.baseModelId?.kind ?? null,]),).toEqual([
        ["gemma2:9b", "Gemma 2", "ref",],
        ["hf.co/bartowski/model.gguf", "HF GGUF ref", "ref",],
        ["llama3:latest", "Llama 3", "ref",],
        ["local:My Local Model.Q4_K_M.gguf", "My Local Model.Q4_K_M.gguf", "local_path",],
        ["local:win.gguf", "Windows local", "local_path",],
        ["mistral:instruct", "Mistral", "ref",],
        ["openchat:latest", "OpenChat", "ref",],
        ["phi3:mini", "Phi 3", "ref",],
        ["qwen2:7b", "Qwen2", "ref",],
      ],);

      for (const preset of modelPresets) {
        const keys = Object.keys(preset.allowlistedParams,);
        for (const key of keys) {
          expect(["temperature", "top_p", "top_k", "min_p", "frequency_penalty",].includes(key,),).toBe(true,);
        }

        expect("num_gpu" in preset.allowlistedParams,).toBe(false,);
        expect("keep_alive" in preset.allowlistedParams,).toBe(false,);
        expect("custom_params" in preset.allowlistedParams,).toBe(false,);
        expect(preset.provenance.source,).toBe("openwebui",);
        expect(preset.provenance.table,).toBe("model",);
      }

      const llama = modelPresets.find((m,) => m.sourceId === "llama3:latest");
      expect(llama?.allowlistedParams,).toEqual({
        temperature: 0.7,
        top_p: 0.9,
        top_k: 40,
        min_p: 0.05,
        frequency_penalty: 0.1,
      },);

      expect(llama?.provenance.backendParams,).toEqual({
        num_gpu: 99,
        keep_alive: "5m",
        custom_params: { foo: "bar", },
      },);

      expect(JSON.stringify(llama,),).not.toContain("sk-secret",);
      expect(JSON.stringify(llama,),).not.toContain("api_key",);

      const local = modelPresets.find((m,) => m.sourceId === "local:My Local Model.Q4_K_M.gguf");
      expect(local?.name,).toBe("My Local Model.Q4_K_M.gguf",);
      expect(local?.baseModelId,).toEqual({
        original: "local:base-model.gguf",
        label: "base-model.gguf",
        kind: "local_path",
      },);

      expect(local?.provenance.backendParams,).toEqual({
        num_gpu: 2,
        custom_params: { path: "~/secret", },
      },);

      const win = modelPresets.find((m,) => m.sourceId === "local:win.gguf");
      expect(win?.baseModelId,).toEqual({
        original: "local:base.gguf",
        label: "base.gguf",
        kind: "local_path",
      },);

      const hf = modelPresets.find((m,) => m.sourceId === "hf.co/bartowski/model.gguf");
      expect(hf?.baseModelId,).toEqual({
        original: "hf.co/bartowski/model.gguf",
        label: "hf.co/bartowski/model.gguf",
        kind: "ref",
      },);

      assertNoSecretsOrRawHome(modelPresets, "/home/tester",);
    } finally {
      db.close();
    }
  });

  test("maps prompt/prompt_history templates deterministically (command/name/content)", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    try {
      const { promptTemplates, warnings, } = extractOpenWebUiPromptTemplates(db, { homePath: "/home/tester", },);

      expect(warnings,).toEqual([],);
      expect(promptTemplates.map((p,) => [p.command, p.name, p.provenance.table,]),).toEqual([
        ["/summarize", "Summarize", "prompt",],
        ["/summarize", "Summarize old", "prompt_history",],
        ["/translate", "Translate", "prompt",],
      ],);

      expect(promptTemplates[0]?.content,).toBe("Summarize the chat: {{input}}",);
      expect(promptTemplates[2]?.content,).toBe("Translate to English. Keep path ~/private out? should redact.",);
      for (const p of promptTemplates) {
        expect(p.requiresUserReviewBeforeActivation,).toBe(true,);
        expect(p.provenance.source,).toBe("openwebui",);
        expect(typeof p.provenance.userIdRedacted,).toBe("boolean",);
      }

      assertNoSecretsOrRawHome(promptTemplates, "/home/tester",);
    } finally {
      db.close();
    }
  });

  test("persona mapping is optional, non-auth, and excludes secrets", () => {
    dir = makeTmpRoot();
    const dbPath = path.join(dir, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    try {
      const { personaCandidate, warnings, } = extractOpenWebUiPersonaMappingCandidate(db, {
        homePath: "/home/tester",
      },);

      expect(warnings,).toEqual([],);
      expect(personaCandidate?.requiresExplicitUserChoice,).toBe(true,);
      expect(personaCandidate?.autoCreateAuthUser,).toBe(false,);
      expect(personaCandidate?.displayName,).toBe("Tester",);
      expect(personaCandidate?.avatar,).toEqual({ kind: "external_url", value: "https://example.com/avatar.png", },);

      const disabled = extractOpenWebUiPresetPersonaData(db, {
        homePath: "/home/tester",
        includePersonaCandidate: false,
      },);

      expect(disabled.personaCandidate,).toBeNull();

      const full = extractOpenWebUiPresetPersonaData(db, { homePath: "/home/tester", },);
      expect(full.personaCandidate?.requiresExplicitUserChoice,).toBe(true,);

      assertNoSecretsOrRawHome({ personaCandidate, full, }, "/home/tester",);
    } finally {
      db.close();
    }
  });

  test("readOpenWebUiPresetPersonaData snapshots source and returns deterministic non-secret records", () => {
    dir = makeTmpRoot();
    const sourceRoot = path.join(dir, "source",);
    fs.mkdirSync(sourceRoot, { recursive: true, },);
    const dbPath = path.join(sourceRoot, "webui.db",);
    const db = makeFixtureDb(dbPath,);
    db.close();

    const res = readOpenWebUiPresetPersonaData(sourceRoot, { redactHomePath: "/home/tester", },);
    try {
      expect(res.modelPresets.length,).toBe(9,);
      expect(res.promptTemplates.length,).toBe(3,);
      expect(res.personaCandidate?.autoCreateAuthUser,).toBe(false,);
      expect(res.manifest.tablesPresent.includes("model",),).toBe(true,);
      assertNoSecretsOrRawHome(res, "/home/tester",);
    } finally {
      res.cleanup();
    }
  });

  test("sanitizeModelIdRef redacts home paths and labels local model paths", () => {
    expect(sanitizeModelIdRef("llama3",),).toEqual({ original: "llama3", label: "llama3", kind: "ref", },);
    expect(sanitizeModelIdRef("  hf.co/org/model  ",),).toEqual({
      original: "hf.co/org/model",
      label: "hf.co/org/model",
      kind: "ref",
    },);

    expect(sanitizeModelIdRef("/home/alice/models/tiny.gguf", "/home/alice",),).toEqual({
      original: "local:tiny.gguf",
      label: "tiny.gguf",
      kind: "local_path",
    },);
  });
});
