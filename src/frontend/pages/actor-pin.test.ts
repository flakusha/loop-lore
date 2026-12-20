// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Actor-pin presentation tests — mirror of the chat-pin tests in
 * chat-settings/gm-config.test.ts against the actors.settings blob.
 */
import { describe, expect, test, } from "bun:test";
import { actorPinFieldsFromSettings, applyActorPin, buildActorPin, } from "./actor-pin";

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
