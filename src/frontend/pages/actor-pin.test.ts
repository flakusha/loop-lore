// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor-pin presentation tests — mirror of the chat-pin tests in
 * chat-settings/gm-config.test.ts against the actors.settings blob.
 */
import { describe, expect, test, } from "bun:test";
import {
  actorPinFieldsFromSettings,
  actorPinTosBlocked,
  applyActorPin,
  buildActorPin,
  createActorPinTosGuard,
  isActorPinRestricted,
} from "./actor-pin";

describe("actorPinFieldsFromSettings", () => {
  test("reflects a stored pin from a JSON settings string", () => {
    expect(actorPinFieldsFromSettings(JSON.stringify({ provider: "pin-prov", model: "pin-model", tags: ["x",], },),),)
      .toEqual({
        actorPinProvider: "pin-prov",
        actorPinModel: "pin-model",
      },);
  });

  test("reads the legacy modelId alias when model is absent", () => {
    expect(actorPinFieldsFromSettings({ modelId: "legacy-m", },),).toEqual({
      actorPinProvider: "",
      actorPinModel: "legacy-m",
    },);
  });

  test("blank/none/malformed settings read as no pin", () => {
    const blank = { actorPinProvider: "", actorPinModel: "", };
    expect(actorPinFieldsFromSettings(null,),).toEqual(blank,);
    expect(actorPinFieldsFromSettings(undefined,),).toEqual(blank,);
    expect(actorPinFieldsFromSettings("{}",),).toEqual(blank,);
    expect(actorPinFieldsFromSettings("not json",),).toEqual(blank,);
    expect(actorPinFieldsFromSettings({ provider: 42, model: null, },),).toEqual(blank,);
  });
});

describe("buildActorPin", () => {
  test("trims field values", () => {
    expect(buildActorPin({ actorPinProvider: "  prov-x  ", actorPinModel: " model-y ", },),).toEqual({
      provider: "prov-x",
      model: "model-y",
    },);
  });

  test("blank fields build nulls (the backend clears those pin halves)", () => {
    expect(buildActorPin({ actorPinProvider: "", actorPinModel: "   ", },),).toEqual({
      provider: null,
      model: null,
    },);
  });
});

describe("applyActorPin", () => {
  test("sets trimmed pin keys and prunes the legacy modelId alias", () => {
    const settings: Record<string, unknown> = { tags: ["x",], modelId: "legacy-m", };
    applyActorPin(settings, { actorPinProvider: " prov-x ", actorPinModel: " model-y ", },);
    expect(settings,).toEqual({ tags: ["x",], provider: "prov-x", model: "model-y", },);
  });

  test("blank fields clear the pin keys, preserving unrelated settings", () => {
    const settings: Record<string, unknown> = { tags: ["x",], provider: "p", model: "m", };
    applyActorPin(settings, { actorPinProvider: "", actorPinModel: "", },);
    expect(settings,).toEqual({ tags: ["x",], },);
  });

  test("round-trip: fields -> payload -> settings -> fields", () => {
    const settings: Record<string, unknown> = { tags: ["x",], };
    const fields = { actorPinProvider: " prov-x ", actorPinModel: "model-y", };
    const payload = buildActorPin(fields,);
    applyActorPin(settings, {
      actorPinProvider: payload.provider ?? "",
      actorPinModel: payload.model ?? "",
    },);

    expect(actorPinFieldsFromSettings(settings,),).toEqual({
      actorPinProvider: "prov-x",
      actorPinModel: "model-y",
    },);
  });
});

const tick = async (): Promise<void> => {
  await new Promise((resolve,) => {
    setTimeout(resolve, 10,);
  },);
};

describe("isActorPinRestricted / actorPinTosBlocked", () => {
  test("only the coding-plan-restricted verdict warns", () => {
    expect(isActorPinRestricted("codex", "coding-plan-restricted",),).toBe(true,);
    expect(isActorPinRestricted("codex", "unrestricted-api",),).toBe(false,);
    expect(isActorPinRestricted("codex", null,),).toBe(false,);
    expect(isActorPinRestricted("codex", undefined,),).toBe(false,);
    expect(isActorPinRestricted("", "coding-plan-restricted",),).toBe(false,);
    expect(isActorPinRestricted("  ", "coding-plan-restricted",),).toBe(false,);
  });

  test("blocked only while restricted and unacknowledged", () => {
    expect(actorPinTosBlocked("codex", false, "coding-plan-restricted",),).toBe(true,);
    expect(actorPinTosBlocked("codex", true, "coding-plan-restricted",),).toBe(false,);
    expect(actorPinTosBlocked("codex", false, null,),).toBe(false,);
  });
});

describe("createActorPinTosGuard", () => {
  test("restricted verdict warns and blocks until acknowledged", async () => {
    const guard = createActorPinTosGuard(async () => "coding-plan-restricted", { debounceMs: 1, },);
    guard.onProviderInput("  restricted-prov  ",);
    await tick();
    expect(guard.provider(),).toBe("restricted-prov",);
    expect(guard.needsWarning(),).toBe(true,);
    expect(guard.isBlocked(),).toBe(true,);
    guard.setAcknowledged(true,);
    expect(guard.acknowledged(),).toBe(true,);
    expect(guard.isBlocked(),).toBe(false,);
    expect(guard.needsWarning(),).toBe(true,);
  });

  test("unrestricted and null verdicts never warn", async () => {
    for (const verdict of [null, "unrestricted-api",] as const) {
      const guard = createActorPinTosGuard(async () => verdict, { debounceMs: 1, },);
      guard.onProviderInput("plain-prov",);
      await tick();
      expect(guard.needsWarning(),).toBe(false,);
      expect(guard.isBlocked(),).toBe(false,);
    }
  });

  test("fetch failure falls back to no warning", async () => {
    const guard = createActorPinTosGuard(async () => {
      throw new Error("offline",);
    }, { debounceMs: 1, },);
    guard.onProviderInput("restricted-prov",);
    await tick();
    expect(guard.needsWarning(),).toBe(false,);
    expect(guard.isBlocked(),).toBe(false,);
  });

  test("provider change to a different name resets the ack", async () => {
    const guard = createActorPinTosGuard(async () => "coding-plan-restricted", { debounceMs: 1, },);
    guard.onProviderInput("prov-a",);
    await tick();
    guard.setAcknowledged(true,);
    expect(guard.isBlocked(),).toBe(false,);
    guard.onProviderInput("prov-b",);
    expect(guard.acknowledged(),).toBe(false,);
    await tick();
    expect(guard.needsWarning(),).toBe(true,);
    expect(guard.isBlocked(),).toBe(true,);
  });

  test("reset (form open) clears the ack but keeps the cached verdict", async () => {
    let calls = 0;
    const guard = createActorPinTosGuard(async () => {
      calls += 1;
      return "coding-plan-restricted";
    }, { debounceMs: 1, },);
    guard.onProviderInput("prov-a",);
    await tick();
    guard.setAcknowledged(true,);
    guard.reset("prov-a",);
    expect(guard.acknowledged(),).toBe(false,);
    expect(guard.needsWarning(),).toBe(true,);
    expect(guard.isBlocked(),).toBe(true,);
    expect(calls,).toBe(1,);
  });

  test("stale verdicts for a previous provider are dropped", async () => {
    let resolveSlow: ((verdict: string | null,) => void) | undefined;
    const guard = createActorPinTosGuard(async (name,) => {
      if (name === "slow-prov") {
        return await new Promise<string | null>((resolve,) => {
          resolveSlow = resolve;
        },);
      }

      return null;
    }, { debounceMs: 1, },);
    guard.onProviderInput("slow-prov",);
    await tick();
    guard.onProviderInput("fast-prov",);
    await tick();
    resolveSlow?.("coding-plan-restricted",);
    await tick();
    expect(guard.provider(),).toBe("fast-prov",);
    expect(guard.needsWarning(),).toBe(false,);
  });
});
