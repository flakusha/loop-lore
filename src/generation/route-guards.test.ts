// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Focused tests for the shared generation-route guards. The quota engine is
 * stubbed per test file; no DB, timers or ports are used, so the suite is
 * parallel-safe and deterministic.
 */
import { expect, it, mock, } from "bun:test";
import { AssetType, StorageBudgetScope, } from "../db/enums";
import { StorageWriteRefusedError, } from "../federation/storage-quota";
import { ErrorCode, } from "../routes/http-utils/status";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../test-utils/isolate-only";

let assertImpl: () => Promise<void> = async () => {};

const quotaError = (errorCode: ErrorCode,): StorageWriteRefusedError =>
  new StorageWriteRefusedError("full", {
    errorCode,
    scope: StorageBudgetScope.Total,
    limitBytes: 100,
    wouldUseBytes: 200,
  },);

if (STRICTLY_ISOLATED) {
  mock.module("../federation/storage-quota", () => ({
    StorageWriteRefusedError,
    assertGenerationFitsStorage: async () => {
      await assertImpl();
    },
    quotaExceededResponse: (error: StorageWriteRefusedError,) =>
      Response.json({ error: error.message, status: 429, }, { status: 429, },),
    storageUnavailableResponse: (error: StorageWriteRefusedError,) =>
      Response.json({ error: error.message, status: 507, }, { status: 507, },),
  }),);
}

const { cancelledGenerationResponse, refuseIfStorageFull, requireObjectBody, } = await import("./route-guards");

const fitOpts = {
  database: {} as never,
  uploadDir: "/tmp/loop-lore/guards",
  estimatedBytes: 10,
  assetType: AssetType.Image,
};

describeOrSkipStrict("shared generation route guards", () => {
  it("cancelledGenerationResponse returns the pinned 409 body", async () => {
    const response = cancelledGenerationResponse();
    expect(response.status,).toBe(409,);
    expect(await response.json(),).toEqual({ error: "Generation cancelled", status: 409, },);
  });

  it("refuseIfStorageFull returns undefined when the write fits", async () => {
    assertImpl = async () => {};
    expect(await refuseIfStorageFull(fitOpts,),).toBeUndefined();
  });

  it("refuseIfStorageFull maps a hard refusal to a 429", async () => {
    assertImpl = async () => {
      throw quotaError(ErrorCode.QuotaExceeded,);
    };

    const response = await refuseIfStorageFull(fitOpts,);
    expect(response?.status,).toBe(429,);
  });

  it("refuseIfStorageFull maps a storage outage to a 507", async () => {
    assertImpl = async () => {
      throw quotaError(ErrorCode.StorageUnavailable,);
    };

    const response = await refuseIfStorageFull(fitOpts,);
    expect(response?.status,).toBe(507,);
  });

  it("refuseIfStorageFull rethrows non-quota errors", async () => {
    assertImpl = async () => {
      throw new Error("db exploded",);
    };

    await expect(refuseIfStorageFull(fitOpts,),).rejects.toThrow("db exploded",);
  });

  it("requireObjectBody accepts a plain object", () => {
    expect(requireObjectBody({ prompt: "hi", },),).toBeUndefined();
  });

  it("requireObjectBody rejects null, arrays and primitives with a 400", async () => {
    for (const body of [null, [], "prompt", 42, undefined,]) {
      const response = requireObjectBody(body,);
      expect(response?.status,).toBe(400,);
      expect(await response!.json(),).toEqual({ error: "Request body must be a JSON object", status: 400, },);
    }
  });
},);
