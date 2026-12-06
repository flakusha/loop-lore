// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createTestDb, destroyTestDb, } from "../test-utils/create-test-db";
import {
  admitAliasDispatch,
  ALIAS_CONFIG_PREFIX,
  ALIAS_EVIDENCE_TTL_MS,
  type AliasAdmissionInput,
  type AliasAdmissionVerdict,
  aliasAuditText,
  aliasConfigKey,
  type AliasDenyReason,
  type AliasEntry,
  aliasFreshness,
  createAliasRegistry,
  identityKey,
  loadAliasAudit,
  type ModelIdentity,
  parseAliasConfigRows,
} from "./free-to-paid-alias";

const now = "2026-12-05T12:00:00.000Z";
const observedAt = "2026-12-05T11:00:00.000Z";
const requested: ModelIdentity = {
  provider: "openrouter",
  model: "vendor:free",
  flavor: "generic-acp",
  profile: "free",
};

const paid: ModelIdentity = {
  provider: "openrouter",
  model: "vendor:pro",
  flavor: "generic-acp",
  profile: "paid",
};

const evidenceUrl = "https://openrouter.ai/models/vendor/free";
const witness = "sk-secret-PROMPT-WITNESS-12345678";

/** Build one approved alias entry with overrides. */
function entry(overrides: Partial<AliasEntry> = {},): AliasEntry {
  return {
    from: requested,
    to: paid,
    targetCost: "paid",
    evidenceUrl,
    observedAt,
    optIn: "opted-in",
    tosAck: "acknowledged",
    cap: { kind: "bounded", limitUsd: 10, spentUsd: 2, },
    ...overrides,
  };
}

/** Build one admission input with overrides. */
function input(overrides: Partial<AliasAdmissionInput> = {},): AliasAdmissionInput {
  return { requested, candidate: paid, candidateCost: "paid", now, ...overrides, };
}

/** Collapse a verdict to its observable outcome. */
function outcome(verdict: AliasAdmissionVerdict,): AliasDenyReason | "admitted" {
  return verdict.admitted ? "admitted" : verdict.reason;
}

describe("free-to-paid alias admission", () => {
  test("same-id dispatch keeps today's behavior", () => {
    const verdict = admitAliasDispatch(
      createAliasRegistry([],),
      input({ candidate: requested, candidateCost: "free", },),
    );

    expect(outcome(verdict,),).toBe("admitted",);
    expect(verdict.admitted && verdict.inheritance,).toBe("fresh-grades",);
  });

  test("missing opt-in, cap, ToS ack or evidence each deny", () => {
    const cases: [string, Partial<AliasEntry>, AliasDenyReason,][] = [
      ["no opt-in", { optIn: "not-opted-in", }, "opt-in-missing",],
      ["no cap", { cap: { kind: "missing", }, }, "cap-missing",],
      ["no ToS ack", { tosAck: "unacknowledged", }, "tos-unacknowledged",],
      ["exhausted cap", { cap: { kind: "bounded", limitUsd: 10, spentUsd: 10, }, }, "cap-exhausted",],
      ["stale evidence", { observedAt: "2026-11-01T00:00:00.000Z", }, "free-source-stale",],
      ["missing evidence", { evidenceUrl: "", }, "free-source-stale",],
    ];

    for (const [name, overrides, reason,] of cases) {
      expect(outcome(admitAliasDispatch(createAliasRegistry([entry(overrides,),],), input(),),), name,).toBe(reason,);
    }
  });

  test("no implicit alias: unlisted or different paid target denies", () => {
    expect(outcome(admitAliasDispatch(createAliasRegistry([],), input(),),),).toBe("unlisted-paid-fallback",);
    const other = { ...paid, model: "vendor:other", };
    expect(outcome(admitAliasDispatch(createAliasRegistry([entry(),],), input({ candidate: other, },),),),)
      .toBe("unlisted-paid-fallback",);
  });

  test("paid aliases inherit no retired free grade history", () => {
    const listed = entry();
    const before = JSON.stringify(listed,);
    const verdict = admitAliasDispatch(createAliasRegistry([listed,],), input(),);

    expect(verdict.admitted && verdict.inheritance,).toBe("fresh-grades",);
    expect(JSON.stringify(verdict,),).not.toContain("inherit-retired-grades",);
    expect(JSON.stringify(listed,),).toBe(before,);
  });

  test("identity key includes flavor and profile, not only provider|model", () => {
    expect(identityKey(requested,),).not.toBe(identityKey({ ...requested, profile: "other", },),);
    expect(identityKey(requested,),).not.toBe(identityKey({ ...requested, flavor: "other", },),);
    expect(outcome(admitAliasDispatch(
      createAliasRegistry([entry(),],),
      input({ candidate: { ...paid, flavor: "other", }, },),
    ),),).toBe("unlisted-paid-fallback",);
  });

  test("freshness derives from observed_at and the injected clock", () => {
    expect(aliasFreshness({ observedAt, }, now,),).toBe("fresh",);
    expect(aliasFreshness({ observedAt, }, "2027-01-06T12:00:00.000Z",),).toBe("stale",);
    expect(aliasFreshness({ observedAt, }, "not-a-date",),).toBe("unknown",);
    expect(outcome(admitAliasDispatch(createAliasRegistry([entry(),],), input({ now: undefined, },),),),)
      .toBe("free-source-stale",);
  });

  test("system_config approval rows parse fail-closed and carry audit text", () => {
    const rows = [
      { key: aliasConfigKey(requested,), value: JSON.stringify(entry(),), },
      { key: "other.key", value: JSON.stringify(entry(),), },
      { key: "model_alias.bad", value: "not-json", },
      { key: "model_alias.bad-url", value: JSON.stringify(entry({ evidenceUrl: "http://insecure", },),), },
    ];

    const parsed = parseAliasConfigRows(rows,);
    expect(parsed.length,).toBe(1,);
    expect(identityKey(parsed[0]!.from,),).toBe(identityKey(requested,),);
    expect(aliasAuditText("operator", now,),).toBe(`alias-approved:operator:${now}`,);
  });

  test("redaction witness never appears in a verdict", () => {
    const admitted = JSON.stringify(admitAliasDispatch(
      createAliasRegistry([entry({ evidenceUrl: witness, },),],),
      input(),
    ),);

    expect(admitted,).not.toContain(witness,);

    const denied = JSON.stringify(admitAliasDispatch(
      createAliasRegistry([],),
      input({ requested: { ...requested, model: witness, }, },),
    ),);

    expect(denied,).not.toContain(witness,);
    expect(denied,).toContain("invalid-identity",);
  });
});

describe("alias approval storage constants", () => {
  test("config prefix and evidence window are stable", () => {
    expect(ALIAS_CONFIG_PREFIX,).toBe("model_alias.",);
    expect(ALIAS_EVIDENCE_TTL_MS,).toBe(180 * 24 * 60 * 60 * 1000,);
  });

  test("an empty store reads an empty audit trail", async () => {
    const fixture = await createTestDb();
    try {
      expect(await loadAliasAudit(fixture.db,),).toEqual([],);
    } finally {
      await destroyTestDb(fixture,);
    }
  });
});
