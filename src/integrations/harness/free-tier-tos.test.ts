// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Pure verdict matrix for the free-tier ToS gate — no I/O, no fakes. */
import { describe, expect, it, } from "bun:test";
import {
  evaluateFreeTierTos,
  FREE_TIER_TOS_VERSION,
  FREE_TIER_UNACKNOWLEDGED,
  freeTierAckKey,
  type FreeTierTosAck,
  type FreeTierTosInput,
} from "./free-tier-tos";

const ACK: FreeTierTosAck = { version: FREE_TIER_TOS_VERSION, flavor: "opencode", model: "opencode/free", };

function input(overrides: Partial<FreeTierTosInput> = {},): FreeTierTosInput {
  return {
    flavor: "opencode",
    model: "opencode/free",
    version: FREE_TIER_TOS_VERSION,
    free: true,
    ack: ACK,
    ...overrides,
  };
}

describe("free-tier ToS gate", () => {
  it("admits a free id with a matching ack", () => {
    expect(evaluateFreeTierTos(input(),),).toEqual({ admitted: true, },);
  });

  it("denies a free id with no ack", () => {
    expect(evaluateFreeTierTos(input({ ack: null, },),),).toEqual({
      admitted: false,
      reason: FREE_TIER_UNACKNOWLEDGED,
    },);
  });

  it("denies an ack for another version", () => {
    expect(evaluateFreeTierTos(input({ ack: { ...ACK, version: FREE_TIER_TOS_VERSION + 1, }, },),),).toEqual({
      admitted: false,
      reason: FREE_TIER_UNACKNOWLEDGED,
    },);
  });

  it("denies a stale ack for the same flavor and model on an older version", () => {
    expect(evaluateFreeTierTos(input({ ack: { ...ACK, version: FREE_TIER_TOS_VERSION - 1, }, },),),).toEqual({
      admitted: false,
      reason: FREE_TIER_UNACKNOWLEDGED,
    },);
  });

  it("denies an ack for another flavor", () => {
    expect(evaluateFreeTierTos(input({ ack: { ...ACK, flavor: "omp", }, },),),).toEqual({
      admitted: false,
      reason: FREE_TIER_UNACKNOWLEDGED,
    },);
  });

  it("denies an ack for another model", () => {
    expect(evaluateFreeTierTos(input({ ack: { ...ACK, model: "opencode/other", }, },),),).toEqual({
      admitted: false,
      reason: FREE_TIER_UNACKNOWLEDGED,
    },);
  });

  it("admits a known-paid id without an ack", () => {
    expect(evaluateFreeTierTos(input({ free: false, ack: null, },),),).toEqual({ admitted: true, },);
  });

  it("admits an unknown-cost id without an ack", () => {
    expect(evaluateFreeTierTos(input({ free: null, ack: undefined, },),),).toEqual({ admitted: true, },);
  });

  it("keys acks by version, flavor and model", () => {
    const key = { flavor: "opencode", model: "opencode/free", version: FREE_TIER_TOS_VERSION, };
    expect(freeTierAckKey(key,),).toBe(`${FREE_TIER_TOS_VERSION}:opencode:opencode/free`,);
    expect(freeTierAckKey({ ...key, version: key.version + 1, },),).not.toBe(freeTierAckKey(key,),);
    expect(freeTierAckKey({ ...key, flavor: "omp", },),).not.toBe(freeTierAckKey(key,),);
    expect(freeTierAckKey({ ...key, model: "opencode/other", },),).not.toBe(freeTierAckKey(key,),);
  });
});
