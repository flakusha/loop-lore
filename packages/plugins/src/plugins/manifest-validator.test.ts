// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { buildConfigForm, validatePluginManifest, warnOnInvalidManifest, } from "./manifest-validator";

function validManifest(): Record<string, unknown> {
  return {
    name: "test-plugin",
    version: "1.0.0",
    description: "A test plugin",
    author: "Tester",
    tools: [{ name: "t", description: "d", parameters: {}, handler: async () => ({ content: "ok", }), },],
    agentRoles: [{ id: "r", name: "R", description: "d", systemPrompt: "p", tools: [], },],
    apiRoutes: [{ method: "GET", path: "/x", handler: async () => null, permissions: ["admin.settings",], },],
  };
}

describe("validatePluginManifest", () => {
  test("accepts a valid manifest", () => {
    expect(validatePluginManifest(validManifest(),),).toEqual([],);
  });

  test("ignores unknown fields (no closed schema)", () => {
    expect(validatePluginManifest({ ...validManifest(), future: 1, },),).toEqual([],);
  });

  test("rejects non-objects", () => {
    expect(validatePluginManifest(null,),).toEqual(["manifest must be an object",],);
    expect(validatePluginManifest("x",),).toEqual(["manifest must be an object",],);
  });

  test("requires name/version/description/author", () => {
    const errors = validatePluginManifest({},);
    expect(errors,).toContain("name is required",);
    expect(errors,).toContain("version is required",);
    expect(errors,).toContain("description is required",);
    expect(errors,).toContain("author is required",);
  });

  test("rejects empty strings and misshapen sections", () => {
    const errors = validatePluginManifest({
      name: "",
      version: "1",
      description: "d",
      author: "a",
      tools: [{ name: "", },],
      agentRoles: "nope",
      apiRoutes: [{ method: "BREW", path: "", handler: "x", permissions: [1,], },],
      migrations: [{ version: "1", },],
      onLoad: "now",
    },);

    expect(errors.length,).toBeGreaterThan(5,);
    expect(errors.join("\n",),).toContain("tools[0].name",);
    expect(errors.join("\n",),).toContain("agentRoles must be an array",);
    expect(errors.join("\n",),).toContain("apiRoutes[0].method",);
    expect(errors.join("\n",),).toContain("migrations[0].version",);
    expect(errors.join("\n",),).toContain("onLoad must be a function",);
  });

  test("event handlers need a callable handler; UI components need name and type", () => {
    const errors = validatePluginManifest({
      ...validManifest(),
      eventHandlers: [{ event: "x", name: "stray", },],
      uiComponents: [{ location: "panel", handler: async () => {}, },],
    },);

    expect(errors,).toContain("eventHandlers[0].handler must be a function",);
    expect(errors,).toContain("uiComponents[0].name must be a non-empty string",);
    expect(errors,).toContain("uiComponents[0].type must be web, tui or both",);
  });

  test("migrations need a name", () => {
    const errors = validatePluginManifest({ ...validManifest(), migrations: [{ version: 1, up: async () => {}, },], },);

    expect(errors,).toContain("migrations[0].name must be a non-empty string",);
  });

  test("accepts a minimal manifest with no optional sections", () => {
    expect(validatePluginManifest({ name: "n", version: "1", description: "d", author: "a", },),).toEqual([],);
  });

  test("warnOnInvalidManifest warns once and reports skip", () => {
    const seen: string[][] = [];
    expect(warnOnInvalidManifest({ name: "n", version: "1", description: "d", author: "a", }, () => {},),).toBe(false,);
    expect(warnOnInvalidManifest({ name: "n", }, (msg, meta,) => {
      seen.push([msg, JSON.stringify(meta,),],);
    }, { origin: "core", },),).toBe(true,);

    expect(seen.length,).toBe(1,);
    expect(seen[0]?.[0],).toBe("Invalid plugin manifest — skipping",);
    expect(seen[0]?.[1],).toContain(`"origin":"core"`,);
  });
});

describe("manifest contract additions", () => {
  test("entrypoints, install source and update notice are validated", () => {
    expect(
      validatePluginManifest({
        ...validManifest(),
        entrypoints: [{ capability: "tools", path: "tools.ts", },],
        installSource: { origin: "core", source: "builtin", },
        updateNotice: { version: "1.1.0", },
      },),
    ).toEqual([],);

    const errors = validatePluginManifest({
      ...validManifest(),
      entrypoints: [{ capability: "bogus", path: "", },],
      installSource: { origin: "x", source: "", },
      updateNotice: {},
    },);

    const joined = errors.join("\n",);
    expect(joined,).toContain("entrypoints[0].capability",);
    expect(joined,).toContain("entrypoints[0].path",);
    expect(joined,).toContain("installSource.origin",);
    expect(joined,).toContain("updateNotice.version",);
  });

  test("a delete tool needs its destructive contract in the manifest", () => {
    const errors = validatePluginManifest({
      ...validManifest(),
      tools: [{
        name: "wipe",
        description: "d",
        parameters: {},
        handler: async () => ({ content: "x", }),
        writeAuthority: "delete",
      },],
    },);

    expect(errors.join("\n",),).toContain("destructive needs changeLog, dryRun and undo",);
  });

  test("buildConfigForm marks secrets write-only from keys and schema flags", () => {
    const form = buildConfigForm({
      type: "object",
      properties: {
        mode: { type: "string", },
        apiKey: { type: "string", writeOnly: true, },
        pin: { type: "string", format: "password", },
        botToken: { type: "string", },
      },
      required: ["apiKey",],
    },);

    expect(form,).toEqual([
      { key: "mode", type: "string", required: false, writeOnly: false, hasDefault: false, },
      { key: "apiKey", type: "string", required: true, writeOnly: true, hasDefault: false, },
      { key: "pin", type: "string", required: false, writeOnly: true, hasDefault: false, },
      { key: "botToken", type: "string", required: false, writeOnly: true, hasDefault: false, },
    ],);
  });

  test("buildConfigForm marks manifest defaults without exposing secret values", () => {
    const schema = {
      type: "object" as const,
      properties: {
        endpoint: { type: "string", },
        apiKey: { type: "string", writeOnly: true, },
        optional: { type: "string", },
      },
      required: ["endpoint", "apiKey",],
    };

    const form = buildConfigForm(schema, { endpoint: "https://default.example", apiKey: "manifest-secret", },);

    expect(form,).toEqual([{ key: "endpoint", type: "string", required: true, writeOnly: false, hasDefault: true, }, {
      key: "apiKey",
      type: "string",
      required: true,
      writeOnly: true,
      hasDefault: true,
    }, { key: "optional", type: "string", required: false, writeOnly: false, hasDefault: false, },],);

    expect(JSON.stringify(form,),).not.toContain("https://default.example",);
    expect(JSON.stringify(form,),).not.toContain("manifest-secret",);
  });
});
