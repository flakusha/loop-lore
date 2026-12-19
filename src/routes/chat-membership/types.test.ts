// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Query-schema guards for the chat-membership radius and joinable lookups. */
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import { JoinableQuery, NearbyQuery, } from "./types";

const LOCATION = "123e4567-e89b-12d3-a456-426614174000";

describe("NearbyQuery", () => {
  test("accepts a bare location with defaults", () => {
    expect(Value.Check(NearbyQuery, { location: LOCATION, },),).toBe(true,);
  });

  test("accepts a fully specified lookup inside the bounds", () => {
    expect(Value.Check(NearbyQuery, {
      location: LOCATION,
      radius: 100,
      limit: 20,
      offset: 5,
    },),).toBe(true,);
  });

  test("rejects a missing location and out-of-range bounds", () => {
    expect(Value.Check(NearbyQuery, {},),).toBe(false,);
    expect(Value.Check(NearbyQuery, { location: LOCATION, radius: 0, },),).toBe(false,);
    expect(Value.Check(NearbyQuery, { location: LOCATION, radius: 10001, },),).toBe(false,);
    expect(Value.Check(NearbyQuery, { location: "not-a-uuid", },),).toBe(false,);
    expect(Value.Check(NearbyQuery, { location: LOCATION, limit: 51, },),).toBe(false,);
  });
});

describe("JoinableQuery", () => {
  test("accepts empty filters and rejects over-wide pages", () => {
    expect(Value.Check(JoinableQuery, {},),).toBe(true,);
    expect(Value.Check(JoinableQuery, { limit: 51, },),).toBe(false,);
  });
});
