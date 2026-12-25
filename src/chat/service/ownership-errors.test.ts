// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * interpretTransferError — mapping of a thrown ownership-transfer tx error
 * to a ServiceResult. Pure mapping; only requires a global logger to exist.
 */
import { beforeAll, describe, expect, it, } from "bun:test";
import { createLogger, } from "../../logger";
import {
  CONCURRENT_MODIFICATION,
  interpretTransferError,
} from "./ownership-errors";

describe("interpretTransferError", () => {
  beforeAll(() => {
    createLogger({ level: "error", },);
  },);

  const ctx = {
    chatId: "chat-1",
    requesterId: "user-1",
    newOwnerId: "user-2",
    previousOwnerId: "user-3" as string | undefined,
  };

  it("maps a concurrent-modification marker error to a retryable bad_request", () => {
    const outcome = interpretTransferError(new Error(CONCURRENT_MODIFICATION,), ctx,);

    expect(outcome.ok,).toBe(false,);
    if (outcome.ok) { return; }
    expect(outcome.error.code,).toBe("bad_request",);
    expect(outcome.error.message,).toBe("Chat ownership changed concurrently; refresh and retry",);
  });

  it("maps any other Error to the rolled-back transfer failure", () => {
    const outcome = interpretTransferError(new Error("UNIQUE constraint failed: chats.id",), ctx,);

    expect(outcome.ok,).toBe(false,);
    if (outcome.ok) { return; }
    expect(outcome.error.code,).toBe("bad_request",);
    expect(outcome.error.message,).toBe("Transfer failed; transaction rolled back",);
  });

  it("treats a thrown non-Error value as a transfer failure too", () => {
    const outcome = interpretTransferError("kaboom", ctx,);

    expect(outcome.ok,).toBe(false,);
    if (outcome.ok) { return; }
    expect(outcome.error.message,).toBe("Transfer failed; transaction rolled back",);
  });

  it("never leaks raw context identifiers into the surfaced error", () => {
    for (
      const err of [
        new Error(CONCURRENT_MODIFICATION,),
        new Error("user-2 is banned",),
        "user-1 lost",
      ]
    ) {
      const outcome = interpretTransferError(err, { ...ctx, previousOwnerId: undefined, },);
      if (outcome.ok) { throw new Error("expected failure outcome",); }
      expect(outcome.error.message.includes(ctx.chatId,),).toBe(false,);
      expect(outcome.error.message.includes(ctx.requesterId,),).toBe(false,);
      expect(outcome.error.message.includes(ctx.newOwnerId,),).toBe(false,);
    }
  });
});
