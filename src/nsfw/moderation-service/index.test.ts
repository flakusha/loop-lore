// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the `NsfwModerationService` facade in index.ts.
 *
 * The class is pure delegation, so each dispatcher module is replaced with
 * recording stubs and every public method is asserted to forward once.
 * `mock.module` is process-global, so the suite only runs under per-file
 * isolation (the repo's canonical `bun run test` / `test:coverage` flags).
 */
import { afterAll, beforeAll, expect, it, mock, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { NsfwModerationService, } from "./index";

const stub = (name: string,) => mock((..._args: unknown[]) => Promise.resolve(name,));

const preferences = {
  getPreferences: stub("getPreferences",),
  getOrCreateOwn: stub("getOrCreateOwn",),
  updatePreferences: stub("updatePreferences",),
};

const modActions = {
  blockUser: stub("blockUser",),
  unblockUser: stub("unblockUser",),
  banUser: stub("banUser",),
  unbanUser: stub("unbanUser",),
  shadowUser: stub("shadowUser",),
  unshadowUser: stub("unshadowUser",),
};

const flags = {
  flagContent: stub("flagContent",),
  getFlagQueue: stub("getFlagQueue",),
  resolveFlag: stub("resolveFlag",),
  clampFlagLimit: stub("clampFlagLimit",),
  hashReporterId: stub("hashReporterId",),
  toQueueView: stub("toQueueView",),
  toResolvedView: stub("toResolvedView",),
};

const audit = {
  getAuditLog: stub("getAuditLog",),
  recordAction: stub("recordAction",),
};

const data = {
  exportUserData: stub("exportUserData",),
  deleteUserData: stub("deleteUserData",),
};

const overrides = {
  getEffectiveNsfw: stub("getEffectiveNsfw",),
  setChatNsfwOverride: stub("setChatNsfwOverride",),
  setWorldNsfwOverride: stub("setWorldNsfwOverride",),
};

const appeals = {
  submitAppeal: stub("submitAppeal",),
  getUserAppeals: stub("getUserAppeals",),
  getPendingAppeals: stub("getPendingAppeals",),
  reviewAppeal: stub("reviewAppeal",),
};

const appealsReversal = { executeReversal: stub("executeReversal",), };

if (ISOLATED) {
  mock.module("./preferences", () => preferences,);
  mock.module("./mod-actions", () => modActions,);
  mock.module("./flags", () => flags,);
  mock.module("./audit", () => audit,);
  mock.module("./data", () => data,);
  mock.module("./overrides", () => overrides,);
  mock.module("./appeals", () => appeals,);
  mock.module("./appeals-reversal", () => appealsReversal,);
}

async function expectDelegate(
  invoke: () => Promise<unknown>,
  stubFn: { mock: { calls: unknown[][] } },
): Promise<void> {
  await invoke();
  expect(stubFn.mock.calls.length,).toBe(1,);
}

describeOrSkip("NsfwModerationService facade", () => {
  let svc!: NsfwModerationService;

  beforeAll(() => {
    createLogger({ level: "error", },);
    svc = new NsfwModerationService({} as Kysely<DB>,);
  },);

  afterAll(() => {
    mock.restore();
  },);

  it("delegates every public method to its dispatcher", async () => {
    await expectDelegate(() => svc.getPreferences("u",), preferences.getPreferences,);
    await expectDelegate(() => svc.getOrCreateOwn("u",), preferences.getOrCreateOwn,);
    await expectDelegate(() => svc.updatePreferences("u", {} as never,), preferences.updatePreferences,);
    await expectDelegate(() => svc.blockUser("t", "p", "r",), modActions.blockUser,);
    await expectDelegate(() => svc.unblockUser("t", "p", "r",), modActions.unblockUser,);
    await expectDelegate(() => svc.banUser("t", "p", "r",), modActions.banUser,);
    await expectDelegate(() => svc.unbanUser("t", "p", "r",), modActions.unbanUser,);
    await expectDelegate(() => svc.shadowUser("t", "p", "r",), modActions.shadowUser,);
    await expectDelegate(() => svc.unshadowUser("t", "p", "r",), modActions.unshadowUser,);
    await expectDelegate(() => svc.flagContent({} as never,), flags.flagContent,);
    await expectDelegate(() => svc.getFlagQueue(), flags.getFlagQueue,);
    await expectDelegate(() => svc.resolveFlag("f", "p", "note", "resolved" as never,), flags.resolveFlag,);
    await expectDelegate(() => svc.getAuditLog("u", { limit: 5, offset: 0, },), audit.getAuditLog,);
    await expectDelegate(
      () => svc.exportUserData("u", "admin", "203.0.113.1", { limit: 5, offset: 10, },),
      data.exportUserData,
    );

    expect(data.exportUserData.mock.calls.at(-1,),).toEqual([
      {
        thisL: expect.anything(),
        userId: "u",
        exportedBy: "admin",
        clientIp: "203.0.113.1",
        limit: 5,
        offset: 10,
      },
    ],);

    await expectDelegate(() => svc.deleteUserData("u", "admin",), data.deleteUserData,);
    await expectDelegate(() => svc.getEffectiveNsfw("c", "u",), overrides.getEffectiveNsfw,);
    await expectDelegate(() => svc.setChatNsfwOverride("c", "enabled", "p",), overrides.setChatNsfwOverride,);
    await expectDelegate(() => svc.setWorldNsfwOverride("w", "disabled", "p",), overrides.setWorldNsfwOverride,);
    await expectDelegate(() => svc.recordAction({} as never,), audit.recordAction,);
    await expectDelegate(() => svc.submitAppeal("u", "a", "reason",), appeals.submitAppeal,);
    await expectDelegate(() => svc.getUserAppeals("u",), appeals.getUserAppeals,);
    await expectDelegate(() => svc.getPendingAppeals(10,), appeals.getPendingAppeals,);
    await expectDelegate(() => svc.reviewAppeal("a", "r", "resolved" as never, "note",), appeals.reviewAppeal,);
    await expectDelegate(() => svc.executeReversal("a", "admin",), appealsReversal.executeReversal,);
  });
},);
