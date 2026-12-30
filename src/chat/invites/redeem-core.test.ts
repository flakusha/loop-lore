// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { InviteStatus, } from "../../db/enums";
import { assertInviteConsumed, inactiveInviteError, InviteInactiveError, redeemInviteCode, } from "./redeem-core";
import type { RedeemableInvite, RedeemPortals, } from "./redeem-core";

const invite: RedeemableInvite = {
  id: "inv-1",
  status: InviteStatus.Active,
  expires_at: null,
  uses: 0,
  max_uses: null,
};

/** Fake portals whose guarded consume throws the given inactive reason. */
function portalsThrowing(error: unknown, setStatusCalls: InviteStatus[],): RedeemPortals<RedeemableInvite> {
  return {
    findByCode: async () => invite,
    setStatus: async (_id, status,) => {
      setStatusCalls.push(status,);
    },
    hasMember: async () => false,
    insertMemberAndConsumeUse: async () => {
      throw error;
    },
  };
}

describe("redeemInviteCode inactive portal signal", () => {
  test("maps a revoked-after-read race to the revoked error", async () => {
    const setStatusCalls: InviteStatus[] = [];
    const portals = portalsThrowing(new InviteInactiveError(InviteStatus.Revoked,), setStatusCalls,);

    const result = await redeemInviteCode(portals, { code: "abc", actorId: "actor-1", },);

    expect(result,).toEqual({
      ok: false,
      error: { code: "revoked", message: "Invite has been revoked", },
    },);

    expect(setStatusCalls,).toEqual([],);
  });

  test("maps an expired-after-read race to the expired error", async () => {
    const setStatusCalls: InviteStatus[] = [];
    const portals = portalsThrowing(new InviteInactiveError(InviteStatus.Expired,), setStatusCalls,);

    const result = await redeemInviteCode(portals, { code: "abc", actorId: "actor-1", },);

    expect(result,).toEqual({
      ok: false,
      error: { code: "expired", message: "Invite has expired", },
    },);

    expect(setStatusCalls,).toEqual([],);
  });

  test("an inactive reason outside revoked/expired falls through to used_up", async () => {
    const setStatusCalls: InviteStatus[] = [];
    const portals = portalsThrowing(new InviteInactiveError(InviteStatus.Active,), setStatusCalls,);

    const result = await redeemInviteCode(portals, { code: "abc", actorId: "actor-1", },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.code,).toBe("used_up",); }
    expect(setStatusCalls,).toEqual([InviteStatus.Exhausted,],);
  });

  test("unrelated portal errors still propagate", async () => {
    const portals = portalsThrowing(new Error("db gone",), [],);

    expect(redeemInviteCode(portals, { code: "abc", actorId: "actor-1", },),).rejects.toThrow("db gone",);
  });
});

describe("redeem-core helpers", () => {
  test("inactiveInviteError classifies revoked/expired/exhausted", () => {
    expect(inactiveInviteError({ status: InviteStatus.Revoked, expires_at: null, },).reason,).toBe(
      InviteStatus.Revoked,
    );

    expect(inactiveInviteError({ status: InviteStatus.Active, expires_at: "2000-01-01T00:00:00Z", },).reason,)
      .toBe(InviteStatus.Expired,);

    expect(inactiveInviteError({ status: InviteStatus.Active, expires_at: null, },).reason,)
      .toBe(InviteStatus.Exhausted,);
  });

  test("assertInviteConsumed throws on missed or expired consume", async () => {
    await expect(
      assertInviteConsumed(
        { numUpdatedRows: 0n, },
        async () => ({ status: InviteStatus.Revoked, expires_at: null, }),
        null,
      ),
    ).rejects.toMatchObject({ name: "InviteInactiveError", reason: InviteStatus.Revoked, },);

    await expect(
      assertInviteConsumed({ numUpdatedRows: 1n, }, async () => undefined, "2000-01-01T00:00:00Z",),
    ).rejects.toMatchObject({ name: "InviteInactiveError", reason: InviteStatus.Expired, },);

    await expect(assertInviteConsumed({ numUpdatedRows: 1n, }, async () => undefined, null,),).resolves.toBeUndefined();
  });
});
