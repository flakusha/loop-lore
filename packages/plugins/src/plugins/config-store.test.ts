// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Stored plugin config read/write against a real in-memory `plugin_state`.
 *
 * `writeStoredPluginConfig` is reachable for a name the loader has never
 * persisted (the loader's own insert can fail), so the row it creates must not
 * carry approval. Reads/writes are scoped by (name, origin), so a row earned
 * by another origin is invisible and its approval never carries over.
 * @module plugin-config-store-test
 */

import { beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../../src/db/schema";
import { createTestDb, } from "../../../../src/test-utils/create-test-db";
import { REDACTED_MARKER, } from "../../../../src/integrations/secrets";
import { mergePluginConfig, } from "./config-merge";
import {
  defaultPluginStatus,
  preserveStoredWriteOnlyConfig,
  readStoredPluginConfig,
  redactSecretConfigValues,
  resolveStoredPluginConfig,
  writeStoredPluginConfig,
} from "./config-store";
import type { PluginConfigSchema, } from "./types";

describe("config-store", () => {
  let db: Kysely<DB>;

  beforeAll(async () => {
    db = (await createTestDb()).db;
  });

  /**
   * Every origin row for a name — the composite key lets them coexist.
   * @param name
   */
  async function rowsFor(name: string,) {
    return await db
      .selectFrom("plugin_state",)
      .select(["status", "origin", "config_json",],)
      .where("name", "=", name,)
      .execute();
  }

  test("the origin default approves core and nothing else", () => {
    expect(defaultPluginStatus("core",),).toBe("active",);
    expect(defaultPluginStatus("community",),).toBe("disabled",);
    expect(defaultPluginStatus("local",),).toBe("disabled",);
  });

  test("a stored config round-trips", async () => {
    await writeStoredPluginConfig(db, "cfg-round-trip", { mode: "stored", }, "community",);

    expect(await readStoredPluginConfig(db, "cfg-round-trip", "community",),).toEqual({ mode: "stored" });
    expect(await readStoredPluginConfig(db, "cfg-round-trip", "local",),).toEqual({});
  });

  test("an absent row reads as no override", async () => {
    expect(await readStoredPluginConfig(db, "cfg-absent", "core",),).toEqual({});
  });

  test("a first write for an unknown name does not approve it", async () => {
    await writeStoredPluginConfig(db, "cfg-unapproved", { mode: "x", }, "community",);

    const [row,] = await rowsFor("cfg-unapproved",);

    expect(row?.status,).toBe("disabled",);
    expect(row?.config_json,).toBe(`{"mode":"x"}`);
  });

  test("a first write for a core plugin does not demote it", async () => {
    await writeStoredPluginConfig(db, "cfg-core", { mode: "z", }, "core",);

    const [row,] = await rowsFor("cfg-core",);

    expect(row?.status,).toBe("active",);
  });

  test("a later write preserves the row's existing status", async () => {
    await db
      .insertInto("plugin_state",)
      .values({ name: "cfg-approved", origin: "core", status: "active", },)
      .execute();

    await writeStoredPluginConfig(db, "cfg-approved", { mode: "y", }, "core",);

    const [row,] = await rowsFor("cfg-approved",);

    expect(row?.status,).toBe("active",);
    expect(await readStoredPluginConfig(db, "cfg-approved", "core",),).toEqual({ mode: "y" });
  });

  test("a community write cannot touch a same-name core row", async () => {
    await db
      .insertInto("plugin_state",)
      .values({
        name: "cfg-core-collision",
        origin: "core",
        status: "disabled",
        config_json: `{"mode":"core"}`,
      },)
      .execute();

    expect(await readStoredPluginConfig(db, "cfg-core-collision", "community",),).toEqual({});
    expect(await readStoredPluginConfig(db, "cfg-core-collision", "core",),).toEqual({ mode: "core" },);

    await writeStoredPluginConfig(db, "cfg-core-collision", { mode: "community", }, "community",);

    const rows = await rowsFor("cfg-core-collision",);
    expect(rows,).toHaveLength(2,);
    expect(rows.find((r,) => r.origin === "core",),).toMatchObject({ status: "disabled", config_json: `{"mode":"core"}` },);
    expect(rows.find((r,) => r.origin === "community",),).toMatchObject({ status: "disabled", config_json: `{"mode":"community"}` },);
    expect(await readStoredPluginConfig(db, "cfg-core-collision", "core",),).toEqual({ mode: "core" },);
  });

  test("a NULL-origin backfill row transfers no approval to community/local", async () => {
    for (const origin of ["community", "local",] as const) {
      const name = `cfg-null-${origin}`;
      await db
        .insertInto("plugin_state",)
        .values({ name, status: "active", },)
        .execute();

      await writeStoredPluginConfig(db, name, { mode: "new", }, origin,);

      const rows = await rowsFor(name,);
      expect(rows,).toHaveLength(2,);
      expect(rows.find((r,) => r.origin === null,),).toMatchObject({ status: "active", },);
      expect(rows.find((r,) => r.origin === origin,),).toMatchObject({ status: "disabled", },);
      expect(await readStoredPluginConfig(db, name, origin,),).toEqual({ mode: "new" },);
    }
  });

  test("a core write with no row lands active and reads back", async () => {
    await writeStoredPluginConfig(db, "cfg-fresh-core", { mode: "fresh", }, "core",);

    const [row,] = await rowsFor("cfg-fresh-core",);
    expect(row,).toMatchObject({ origin: "core", status: "active", },);
    expect(await readStoredPluginConfig(db, "cfg-fresh-core", "core",),).toEqual({ mode: "fresh" },);
  });

  test("write-only fields are sealed at rest and never echoed", async () => {
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256, },
      true,
      ["encrypt", "decrypt",],
    );
    const schema: PluginConfigSchema = {
      type: "object",
      properties: { apiKey: { type: "string", writeOnly: true, }, mode: { type: "string", }, },
    };
    const name = "cfg-secret";
    await writeStoredPluginConfig(
      db, name, { apiKey: "plain-secret", mode: "x", }, "community", schema, { smk: () => key, },
    );

    const raw = await readStoredPluginConfig(db, name, "community",);
    expect(String(raw.apiKey,),).toContain("secret:v1:");
    expect(JSON.stringify(raw,),).not.toContain("plain-secret");

    const resolved = await resolveStoredPluginConfig(raw, { smk: () => key, },);
    expect(resolved.apiKey,).toBe("plain-secret");
    expect(redactSecretConfigValues(resolved, schema,),).toEqual({
      apiKey: REDACTED_MARKER,
      mode: "x",
    });
  });

  describe("preserveStoredWriteOnlyConfig", () => {
    const schema: PluginConfigSchema = {
      type: "object",
      properties: {
        apiKey: { type: "string", writeOnly: true, },
        endpoint: { type: "string", },
      },
    };

    test("an untouched stored secret survives an unrelated save", () => {
      const effective = preserveStoredWriteOnlyConfig(
        { endpoint: "https://new", },
        { apiKey: "secret:v1:stored", endpoint: "https://old", },
        schema,
      );

      expect(effective,).toEqual({ endpoint: "https://new", apiKey: "secret:v1:stored" });
    });

    test("a newly entered secret replaces the stored one", () => {
      const effective = preserveStoredWriteOnlyConfig(
        { apiKey: "fresh-secret", },
        { apiKey: "secret:v1:stored", },
        schema,
      );

      expect(effective.apiKey,).toBe("fresh-secret");
    });

    test("an explicitly submitted empty value still clears", () => {
      const effective = preserveStoredWriteOnlyConfig(
        { apiKey: "", },
        { apiKey: "secret:v1:stored", },
        schema,
      );

      expect(effective.apiKey,).toBe("",);
    });

    test("non-secret keys are still removed by omission", () => {
      const effective = preserveStoredWriteOnlyConfig(
        {},
        { endpoint: "https://old", legacyFlag: true, },
        schema,
      );

      expect(effective,).toEqual({});
    });

    test("an omitted but stored required secret passes validation", () => {
      const required: PluginConfigSchema = { ...schema, required: ["apiKey",], };
      const effective = preserveStoredWriteOnlyConfig(
        {},
        { apiKey: "secret:v1:stored", },
        required,
      );

      expect(() => mergePluginConfig({}, effective, required,),).not.toThrow();
      expect(() => mergePluginConfig({}, {}, required,),).toThrow(
        `Plugin config missing required key: "apiKey"`,
      );
    });

    test("a required secret with a default omitted passes validation", () => {
      const required: PluginConfigSchema = { ...schema, required: ["apiKey",], };
      const effective = preserveStoredWriteOnlyConfig({}, {}, required,);

      expect(() => mergePluginConfig({ apiKey: "default-secret", }, effective, required,),).not.toThrow();
    });

    test("redaction markers are never preserved or stored", () => {
      const fromStored = preserveStoredWriteOnlyConfig(
        { apiKey: REDACTED_MARKER, },
        { apiKey: "secret:v1:stored", },
        schema,
      );
      expect(fromStored.apiKey,).toBe("secret:v1:stored");

      const withoutStored = preserveStoredWriteOnlyConfig(
        { apiKey: REDACTED_MARKER, endpoint: "https://x", },
        {},
        schema,
      );
      expect(Object.hasOwn(withoutStored, "apiKey",),).toBe(false);

      const storedMarker = preserveStoredWriteOnlyConfig(
        {},
        { apiKey: REDACTED_MARKER, },
        schema,
      );
      expect(Object.hasOwn(storedMarker, "apiKey",),).toBe(false);
    });

    test("a nested marker inside a write-only value is treated as absent", () => {
      const nestedSchema: PluginConfigSchema = {
        type: "object",
        properties: { bundle: { type: "object", writeOnly: true, }, },
      };
      const submitted = { bundle: { list: ["ok", REDACTED_MARKER,], }, };

      const replaced = preserveStoredWriteOnlyConfig(
        submitted,
        { bundle: "secret:v1:stored", },
        nestedSchema,
      );
      expect(replaced.bundle,).toBe("secret:v1:stored");

      const dropped = preserveStoredWriteOnlyConfig(submitted, {}, nestedSchema,);
      expect(Object.hasOwn(dropped, "bundle",),).toBe(false);

      const arrayMarker = preserveStoredWriteOnlyConfig(
        { bundle: ["x", { deep: REDACTED_MARKER, },], },
        {},
        nestedSchema,
      );
      expect(Object.hasOwn(arrayMarker, "bundle",),).toBe(false);
    });
  });
});
