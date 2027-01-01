// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure behavioural tests for the stored-ack and credential-shape guards in
 * `admin-settings-validation.ts`: legacy vs composite acknowledgement
 * resolution, composite key round-trip, and boolean/taxonomy validation.
 * No I/O, no globals, no fakes.
 */
import { describe, expect, it, } from "bun:test";
import { TOS_USE_CLASSES, type TosUseClass, } from "../../generation/routing/task-signal";
import {
  ackedUsesFromMap,
  freeTierAckAuditTags,
  isBooleanRecord,
  isTosUseClass,
  LEGACY_NONPROGRAMMING_USES,
  normalizeAcks,
  parsePerUseAckKey,
  type PerUseAckKey,
  perUseAckKey,
  rewriteLegacyAck,
} from "./admin-settings-validation";
import { TOS_MATRIX_VERSION, } from "./provider-tos-matrix";

const sortedUses = (uses: ReadonlySet<string>,): string[] => [...uses,].sort();

const compositeKey = (profile: string, use: TosUseClass, version = TOS_MATRIX_VERSION,): string =>
  perUseAckKey({ matrixVersion: version, profile, use, },);

describe("LEGACY_NONPROGRAMMING_USES", () => {
  it("lists the five legacy-covered uses and excludes coding and image generation", () => {
    expect(LEGACY_NONPROGRAMMING_USES,).toEqual([
      "chat",
      "roleplay",
      "assistant",
      "background-aux",
      "agentic-tool-use",
    ],);

    expect(LEGACY_NONPROGRAMMING_USES,).not.toContain("coding",);
    expect(LEGACY_NONPROGRAMMING_USES,).not.toContain("image-generation",);
  });
});

describe("ackedUsesFromMap", () => {
  it("maps a legacy grant onto the five legacy-covered uses", () => {
    const uses = ackedUsesFromMap({ "profile-a": true, }, "profile-a",);
    expect(sortedUses(uses,),).toEqual([
      "agentic-tool-use",
      "assistant",
      "background-aux",
      "chat",
      "roleplay",
    ],);
  });

  it("returns no uses for an unacknowledged or unrelated profile", () => {
    expect(ackedUsesFromMap({ "profile-a": false, }, "profile-a",).size,).toBe(0,);
    expect(ackedUsesFromMap({ "profile-b": true, }, "profile-a",).size,).toBe(0,);
    expect(ackedUsesFromMap({}, "profile-a",).size,).toBe(0,);
  });

  it("grants coding and image generation only via exact composite true entries", () => {
    const acks = {
      [compositeKey("profile-a", "coding",)]: true,
      [compositeKey("profile-a", "image-generation",)]: true,
    };

    const uses = ackedUsesFromMap(acks, "profile-a",);
    expect(sortedUses(uses,),).toEqual(["coding", "image-generation",],);
  });

  it("lets an exact composite false remove a legacy-covered use", () => {
    const acks = {
      "profile-a": true,
      [compositeKey("profile-a", "chat",)]: false,
    };

    const uses = ackedUsesFromMap(acks, "profile-a",);
    expect(sortedUses(uses,),).toEqual([
      "agentic-tool-use",
      "assistant",
      "background-aux",
      "roleplay",
    ],);

    expect(uses.has("chat",),).toBe(false,);
  });

  it("lets an exact composite true override a revoked legacy entry", () => {
    const acks = {
      "profile-a": false,
      [compositeKey("profile-a", "chat",)]: true,
    };

    expect(sortedUses(ackedUsesFromMap(acks, "profile-a",),),).toEqual(["chat",],);
  });

  it("ignores composite keys from another matrix version", () => {
    const acks = {
      [compositeKey("profile-a", "chat", TOS_MATRIX_VERSION + 1,)]: true,
    };

    expect(ackedUsesFromMap(acks, "profile-a",).size,).toBe(0,);
  });
});

describe("normalizeAcks", () => {
  it("keeps only boolean-valued entries and leaves the input untouched", () => {
    const input = {
      "profile-a": true,
      "profile-b": false,
      "profile-c": "true",
      "profile-d": 1,
      "profile-e": null,
      "profile-f": undefined,
      "profile-g": {},
    };

    expect(normalizeAcks(input,),).toEqual({ "profile-a": true, "profile-b": false, },);
    expect(input,).toEqual({
      "profile-a": true,
      "profile-b": false,
      "profile-c": "true",
      "profile-d": 1,
      "profile-e": null,
      "profile-f": undefined,
      "profile-g": {},
    },);
  });

  it("returns an empty record for empty input", () => {
    expect(normalizeAcks({},),).toEqual({},);
  });
});

describe("freeTierAckAuditTags", () => {
  it("emits the structured audit tags in order", () => {
    const tags = freeTierAckAuditTags({
      version: 3,
      flavor: "opencode",
      model: "opencode/free",
      acknowledged: true,
    },);

    expect(tags,).toEqual([
      "free-tier-tos-ack",
      "version=3",
      "flavor=opencode",
      "model=opencode/free",
      "ack=true",
    ],);
  });

  it("records a revoked acknowledgement as ack=false", () => {
    const tags = freeTierAckAuditTags({
      version: 1,
      flavor: "omp",
      model: "provider/model",
      acknowledged: false,
    },);

    expect(tags.at(-1,),).toBe("ack=false",);
  });
});

describe("isBooleanRecord", () => {
  it("accepts objects whose values are all booleans", () => {
    expect(isBooleanRecord({},),).toBe(true,);
    expect(isBooleanRecord({ a: true, b: false, },),).toBe(true,);
  });

  it("rejects non-records, arrays, and non-boolean values", () => {
    const invalid = [
      null,
      undefined,
      true,
      false,
      "true",
      0,
      [true,],
      [true, false,],
      { a: true, b: "false", },
      { a: 1, },
    ];

    for (const value of invalid) {
      expect(isBooleanRecord(value,),).toBe(false,);
    }
  });
});

describe("isTosUseClass", () => {
  it("accepts every member of the closed use taxonomy", () => {
    for (const use of TOS_USE_CLASSES) {
      expect(isTosUseClass(use,),).toBe(true,);
    }
  });

  it("rejects unknown strings and non-string values", () => {
    for (const value of ["unknown", "Coding", "", null, undefined, 1, true, {}, ["chat",],]) {
      expect(isTosUseClass(value,),).toBe(false,);
    }
  });
});

describe("perUseAckKey and parsePerUseAckKey", () => {
  it("formats keys as matrixVersion:profile:use", () => {
    const input: PerUseAckKey = { matrixVersion: 1, profile: "profile-a", use: "chat", };
    expect(perUseAckKey(input,),).toBe("1:profile-a:chat",);
    expect(perUseAckKey({ matrixVersion: 2, profile: "profile-a", use: "coding", },),).toBe("2:profile-a:coding",);
  });

  it("round-trips profiles containing colons", () => {
    const input: PerUseAckKey = { matrixVersion: 4, profile: "team:profile-a", use: "agentic-tool-use", };
    const key = "4:team:profile-a:agentic-tool-use";
    expect(perUseAckKey(input,),).toBe(key,);
    expect(parsePerUseAckKey(key,),).toEqual(input,);
    expect(parsePerUseAckKey(perUseAckKey(input,),),).toEqual(input,);
  });

  it("accepts version 0 at the lower bound", () => {
    expect(parsePerUseAckKey("0:profile-a:chat",),).toEqual({
      matrixVersion: 0,
      profile: "profile-a",
      use: "chat",
    },);
  });

  it("returns null for legacy and malformed keys", () => {
    const invalid = [
      "profile-a",
      "1:profile-a",
      "1:profile-a:not-a-use",
      "1:profile-a:",
      "v1:profile-a:chat",
      "1.5:profile-a:chat",
      "-1:profile-a:chat",
      "",
    ];

    for (const key of invalid) {
      expect(parsePerUseAckKey(key,),).toBeNull();
    }
  });
});

describe("rewriteLegacyAck", () => {
  it("expands a granted legacy entry into explicit true entries and removes the legacy key", () => {
    const acks = { "profile-a": true, "profile-b": true, };
    const out = rewriteLegacyAck(acks, "profile-a", 1,);
    const expected = Object.fromEntries(
      LEGACY_NONPROGRAMMING_USES.map((use,) => [`1:profile-a:${use}`, true,]),
    );

    expect(out,).toEqual({ "profile-b": true, ...expected, },);
    expect(acks,).toEqual({ "profile-a": true, "profile-b": true, },);
  });

  it("expands a revoked legacy entry into explicit false entries", () => {
    const out = rewriteLegacyAck({ "profile-a": false, }, "profile-a", 2,);
    const expected = Object.fromEntries(
      LEGACY_NONPROGRAMMING_USES.map((use,) => [`2:profile-a:${use}`, false,]),
    );

    expect(out,).toEqual(expected,);
    expect(Object.hasOwn(out, "profile-a",),).toBe(false,);
  });

  it("never overwrites an already-explicit per-use value", () => {
    const granted = rewriteLegacyAck(
      {
        "profile-a": true,
        "1:profile-a:chat": false,
        "1:profile-a:coding": true,
      },
      "profile-a",
      1,
    );

    expect(granted["1:profile-a:chat"],).toBe(false,);
    expect(granted["1:profile-a:roleplay"],).toBe(true,);
    expect(granted["1:profile-a:coding"],).toBe(true,);

    const revoked = rewriteLegacyAck(
      {
        "profile-a": false,
        "1:profile-a:chat": true,
      },
      "profile-a",
      1,
    );

    expect(revoked["1:profile-a:chat"],).toBe(true,);
    expect(revoked["1:profile-a:roleplay"],).toBe(false,);
  });

  it("keeps composite keys from other matrix versions untouched", () => {
    const out = rewriteLegacyAck({ "profile-a": true, "1:profile-a:chat": false, }, "profile-a", 2,);
    expect(out["1:profile-a:chat"],).toBe(false,);
    expect(out["2:profile-a:chat"],).toBe(true,);
  });

  it("leaves maps without the legacy key intact", () => {
    const acks = { "profile-b": true, "1:profile-a:chat": true, };
    expect(rewriteLegacyAck(acks, "profile-a", 1,),).toEqual(acks,);
  });
});
