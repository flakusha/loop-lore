// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  decodeRankingOverrides,
  EMPTY_RANKING_OVERRIDES,
  getRankingOverrides,
  loadRankingOverrides,
  parseRankingOverrides,
  saveRankingOverrides,
  setRankingOverrides,
} from "./ranking-overrides";

const VALID = {
  version: 1,
  disabledSources: ["lmarena",],
  disabledMetrics: ["quality_score",],
  pins: [{ subject: "openai/gpt-5", capability: "coding", },],
  excludes: [{ subject: "acme/bad-model", },],
  bans: [{ subject: "acme/banned", },],
};

describe("parseRankingOverrides", () => {
  test("normalizes legacy metric aliases to canonical names", () => {
    const parsed = parseRankingOverrides(VALID,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { return; }
    expect(parsed.value.disabledMetrics,).toEqual(["general/quality_score",],);
    expect(parsed.value.pins[0]?.capability,).toBe("coding",);
  });

  test("rejects unknown sources, metrics, and capabilities", () => {
    expect(parseRankingOverrides({ ...VALID, disabledSources: ["nope",], },).ok,).toBe(false,);
    expect(parseRankingOverrides({ ...VALID, disabledMetrics: ["nope/nope",], },).ok,).toBe(false,);
    expect(parseRankingOverrides({ ...VALID, pins: [{ subject: "x", capability: "nope", },], },).ok,).toBe(false,);
  });

  test("rejects a non-object and a wrong version", () => {
    expect(parseRankingOverrides(null,).ok,).toBe(false,);
    expect(parseRankingOverrides({ ...VALID, version: 2, },).ok,).toBe(false,);
  });

  test("a missing field means an empty list", () => {
    const parsed = parseRankingOverrides({ version: 1, },);
    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) { expect(parsed.value,).toEqual(EMPTY_RANKING_OVERRIDES,); }
  });
});

describe("decodeRankingOverrides", () => {
  test("malformed JSON and invalid content degrade to empty", () => {
    expect(decodeRankingOverrides("{not json",),).toEqual(EMPTY_RANKING_OVERRIDES,);
    expect(decodeRankingOverrides(JSON.stringify({ version: 1, bans: [{},], },),),).toEqual(
      EMPTY_RANKING_OVERRIDES,
    );
  });

  test("round-trips a valid document", () => {
    const parsed = parseRankingOverrides(VALID,);
    if (!parsed.ok) { throw new Error("fixture should parse",); }
    expect(decodeRankingOverrides(JSON.stringify(parsed.value,),),).toEqual(parsed.value,);
  });
});

describe("ranking override store", () => {
  let fixture: TestDb;
  beforeEach(async () => {
    fixture = await createTestDb();
    setRankingOverrides(EMPTY_RANKING_OVERRIDES,);
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
    setRankingOverrides(EMPTY_RANKING_OVERRIDES,);
  },);

  test("save then load round-trips through system_config", async () => {
    const parsed = parseRankingOverrides(VALID,);
    if (!parsed.ok) { throw new Error("fixture should parse",); }
    await saveRankingOverrides(fixture.db, parsed.value,);
    setRankingOverrides(EMPTY_RANKING_OVERRIDES,);
    expect(await loadRankingOverrides(fixture.db,),).toEqual(parsed.value,);
    expect(getRankingOverrides(),).toEqual(parsed.value,);
  });

  test("an unwritten key loads as empty", async () => {
    expect(await loadRankingOverrides(fixture.db,),).toEqual(EMPTY_RANKING_OVERRIDES,);
  });
});
