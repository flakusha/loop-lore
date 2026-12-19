// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { CanonicalCharacter, } from "../../characters/spec";
import {
  buildApplyUpdate,
  computeTextDiff,
  normalizeApplyFields,
  settingsSource,
  sourceUpdateStatus,
} from "./source-update-diff";

function remote(partial: Record<string, unknown>,): CanonicalCharacter {
  return partial as unknown as CanonicalCharacter;
}

describe("computeTextDiff", () => {
  test("reports only differing fields, mapping first_mes to welcome_message", () => {
    const diff = computeTextDiff(
      { display_name: "Local", welcome_message: "old hello", description: "same", },
      remote({ name: "Remote", welcome_message: "new hello", description: "same", },),
    );

    expect(diff.map((d,) => d.field),).toEqual(["name", "first_mes",],);
    expect(diff[1],).toEqual({ field: "first_mes", localValue: "old hello", remoteValue: "new hello", },);
  });

  test("empty when local matches remote (nulls normalised)", () => {
    const diff = computeTextDiff(
      { display_name: "Same", description: null, },
      remote({ name: "Same", description: "", },),
    );

    expect(diff,).toEqual([],);
  });
});

describe("normalizeApplyFields", () => {
  test("aliases welcome_message to first_mes", () => {
    expect(normalizeApplyFields(["welcome_message", "name",],),).toEqual(["first_mes", "name",],);
  });

  test("null for empty or unknown fields", () => {
    expect(normalizeApplyFields([],),).toBeNull();
    expect(normalizeApplyFields(["bogus",],),).toBeNull();
  });
});

describe("buildApplyUpdate", () => {
  test("writes actor columns from canonical remote fields", () => {
    const update = buildApplyUpdate(
      ["name", "first_mes",],
      remote({ name: "Remote", welcome_message: "hi there", },),
    );

    expect(update.display_name,).toBe("Remote",);
    expect(update.welcome_message,).toBe("hi there",);
  });
});

describe("sourceUpdateStatus", () => {
  test("current / update_available / unknown", () => {
    expect(sourceUpdateStatus("2", "2",),).toBe("current",);
    expect(sourceUpdateStatus("1", "2",),).toBe("update_available",);
    expect(sourceUpdateStatus(null, "2",),).toBe("unknown",);
    expect(sourceUpdateStatus("1", null,),).toBe("unknown",);
    expect(sourceUpdateStatus("", "",),).toBe("unknown",);
  });
});

describe("settingsSource", () => {
  test("reads stored provenance from settings JSON", () => {
    const settings = JSON.stringify({ source: { host: "api.chub.ai", remoteId: "a/b", url: "https://x", }, },);
    expect(settingsSource(settings,),).toEqual({ host: "api.chub.ai", remoteId: "a/b", url: "https://x", },);
  });

  test("empty object for garbage or source-less settings", () => {
    expect(settingsSource("not json",),).toEqual({},);
    expect(settingsSource(JSON.stringify({ other: 1, },),),).toEqual({},);
    expect(settingsSource(JSON.stringify({ source: { host: 42, }, },),),).toEqual({
      host: undefined,
      remoteId: undefined,
      url: undefined,
    },);
  });
});
