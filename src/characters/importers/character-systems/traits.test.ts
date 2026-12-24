// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * importTraits tests — a malformed `location` section must be recorded in
 * `result.errors` instead of throwing out of the importer.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../../db/schema";
import { createTestDb, } from "../../../test-utils/create-test-db";
import type { CharacterSystemsExport, } from "../../exporters/character-systems";
import { createTestActors, } from "../../services/test-helpers";
import { importTraits, } from "./traits";
import type { CharacterSystemsImportResult, } from "./types";

describe("importTraits", () => {
  let db: Kysely<DB>;
  let actorId: string;

  function emptyResult(): CharacterSystemsImportResult {
    return {
      traitsImported: 0,
      moodImported: false,
      relationshipsImported: 0,
      avatarsImported: 0,
      licensingImported: false,
      availabilityImported: false,
      worldSetupImported: false,
      errors: [],
    };
  }

  beforeAll(async () => {
    ({ db, } = await createTestDb());
    ({ actorId, } = await createTestActors(db, "traits-malformed-actor",));
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("records an error when location traits is not an array", async () => {
    const result = emptyResult();

    await importTraits(
      db,
      actorId,
      { location: { nope: true, }, } as unknown as CharacterSystemsExport["traits"],
      result,
    );

    expect(result.traitsImported,).toBe(0,);
    expect(result.errors,).toHaveLength(1,);
    expect(result.errors[0],).toContain("location",);
  });
});
