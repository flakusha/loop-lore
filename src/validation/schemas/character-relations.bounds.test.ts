// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Bounds regression tests for character-relations request bodies
 * (`RelationshipCreateBody`, `RelationshipUpdateBody`, `RelationshipEventBody`,
 * `AvailabilityBody`, `LicensingBody`).
 */
import { describe, expect, test, } from "bun:test";
import { Value, } from "@sinclair/typebox/value";
import {
  AvailabilityBody,
  LicensingBody,
  RelationshipCreateBody,
  RelationshipEventBody,
  RelationshipUpdateBody,
} from "./character-relations";

const ACTOR_ID = "00000000-0000-4000-8000-000000000001";
const MAX_LICENSE_TEXT = 1024 * 1024;

/**
 * @param length - string length
 * @returns a string of `length` characters
 */
function fill(length: number,): string {
  return "x".repeat(length,);
}

describe("character-relations schemas accept normal values", () => {
  test("accepts normal relationship create/update/event payloads", () => {
    expect(
      Value.Check(RelationshipCreateBody, {
        target_actor_id: ACTOR_ID,
        relationship_type: "friend",
        metadata: { note: "ok", },
      },),
    ).toBe(true,);

    expect(
      Value.Check(RelationshipUpdateBody, {
        relationship_type: "rival",
        metadata: { note: "ok", },
      },),
    ).toBe(true,);

    expect(
      Value.Check(RelationshipEventBody, {
        target_actor_id: ACTOR_ID,
        event_type: "helped",
        metadata: { note: "ok", },
      },),
    ).toBe(true,);
  });

  test("accepts normal availability and licensing payloads", () => {
    expect(
      Value.Check(AvailabilityBody, {
        status: "available",
        usage_policy: "personal",
        activity_restrictions: ["weekdays", "evenings",],
        content_policy: "sfw",
        nsfw_policy: "moderate",
      },),
    ).toBe(true,);

    expect(
      Value.Check(LicensingBody, {
        license_type: "cc_by",
        custom_license_text: "CC BY 4.0",
        attribution: "Aria",
        allow_derivatives: true,
        share_alike: false,
      },),
    ).toBe(true,);
  });
});

describe("RelationshipCreateBody bounds", () => {
  test("bounds relationship_type at 32 chars", () => {
    expect(
      Value.Check(RelationshipCreateBody, {
        target_actor_id: ACTOR_ID,
        relationship_type: fill(32,),
      },),
    ).toBe(true,);

    expect(
      Value.Check(RelationshipCreateBody, {
        target_actor_id: ACTOR_ID,
        relationship_type: fill(33,),
      },),
    ).toBe(false,);
  });
});

describe("RelationshipUpdateBody bounds", () => {
  test("rejects oversized relationship_type", () => {
    expect(Value.Check(RelationshipUpdateBody, { relationship_type: fill(33,), },),).toBe(false,);
  });
});

describe("RelationshipEventBody bounds", () => {
  test("rejects oversized event_type", () => {
    expect(Value.Check(RelationshipEventBody, { target_actor_id: ACTOR_ID, event_type: fill(33,), },),).toBe(false,);
  });
});

describe("AvailabilityBody bounds", () => {
  test("bounds status at 32 chars", () => {
    expect(Value.Check(AvailabilityBody, { status: fill(32,), },),).toBe(true,);
    expect(Value.Check(AvailabilityBody, { status: fill(33,), },),).toBe(false,);
  });

  test("bounds policy text at 1000 chars", () => {
    expect(Value.Check(AvailabilityBody, { usage_policy: fill(1000,), },),).toBe(true,);
    expect(Value.Check(AvailabilityBody, { usage_policy: fill(1001,), },),).toBe(false,);
    expect(Value.Check(AvailabilityBody, { content_policy: fill(1001,), },),).toBe(false,);
    expect(Value.Check(AvailabilityBody, { nsfw_policy: fill(1001,), },),).toBe(false,);
  });

  test("bounds activity restriction items at 255 chars", () => {
    expect(Value.Check(AvailabilityBody, { activity_restrictions: [fill(255,)], },),).toBe(true,);
    expect(Value.Check(AvailabilityBody, { activity_restrictions: [fill(256,)], },),).toBe(false,);
  });
});

describe("LicensingBody bounds", () => {
  test("bounds license_type and attribution", () => {
    expect(Value.Check(LicensingBody, { license_type: fill(32,), },),).toBe(true,);
    expect(Value.Check(LicensingBody, { license_type: fill(33,), },),).toBe(false,);
    expect(Value.Check(LicensingBody, { attribution: fill(1000,), },),).toBe(true,);
    expect(Value.Check(LicensingBody, { attribution: fill(1001,), },),).toBe(false,);
  });

  test("bounds custom_license_text at 1 MiB", () => {
    expect(Value.Check(LicensingBody, { custom_license_text: fill(MAX_LICENSE_TEXT,), },),).toBe(true,);
    expect(Value.Check(LicensingBody, { custom_license_text: fill(MAX_LICENSE_TEXT + 1,), },),).toBe(false,);
  });
});
