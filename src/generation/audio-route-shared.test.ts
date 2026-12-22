// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the asset-persist tail of the shared audio route prelude:
 * a cancel after `createAsset` or a `linkAsset` failure must not orphan
 * the just-created audio asset, and cleanup failures must never mask
 * the original outcome.
 */
import { expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import type * as audioRouteShared from "./audio-route-shared";
import type { DiscardOnCancelHandle, } from "./cancellation-actions/side-effects";

type PersistGeneratedAudioOpts = audioRouteShared.PersistGeneratedAudioOpts;

/** Deletions observed by the isolated deleteAsset spy. */
const deleteCalls: string[] = [];
/** Link calls observed by the isolated linkAsset spy. */
const linkCalls: string[] = [];
/** When non-null, linkAsset rejects with this error. */
let linkFailure: Error | null = null;
/** When non-null, deleteAsset rejects with this error. */
let deleteFailure: Error | null = null;

let persistGeneratedAudio: typeof audioRouteShared.persistGeneratedAudio;

if (ISOLATED) {
  // Mock the barrel the code under test imports from; bun does not
  // rebind a consumer through a mocked `export *` shim module.
  mock.module("../assets/service", () => ({
    createAsset: async (opts: { input: { filename: string } },) => ({
      asset: {
        id: `asset-${opts.input.filename}`,
        filename: opts.input.filename,
        mime_type: "audio/wav",
      },
    }),
    linkAsset: async (opts: { assetId: string },) => {
      linkCalls.push(opts.assetId,);
      if (linkFailure) { throw linkFailure; }
    },
    deleteAsset: async (opts: { assetId: string },) => {
      deleteCalls.push(opts.assetId,);
      if (deleteFailure) { throw deleteFailure; }
      return true;
    },
  }),);
}

// mock.module only rebinds modules imported after registration, so the
// code under test must be imported here (a module-loading boundary, not
// a runtime-selected dependency).
({ persistGeneratedAudio, } = await import("./audio-route-shared"));

const db = {} as Kysely<DB>;

function opts(discard: DiscardOnCancelHandle,): PersistGeneratedAudioOpts {
  return {
    db,
    userId: "user-1",
    uploadDir: "/tmp/audio-route-shared-test",
    filenamePrefix: "ambient",
    mimeType: "audio/wav",
    buffer: Buffer.alloc(4,),
    altText: "alt",
    label: "audio",
    messageId: "message-1",
    resolvedChatId: "chat-1",
    discard,
    extra: {},
  };
}

describeOrSkip("persistGeneratedAudio orphan cleanup", () => {
  test("deletes the created asset when cancelled after createAsset", async () => {
    let discarded = false;
    const handle: DiscardOnCancelHandle = { isDiscarded: () => discarded, signal: new AbortController().signal, };
    // Flip to discarded after createAsset ran (first check passed) but
    // before the post-create re-check.
    const promise = persistGeneratedAudio(opts(handle,),);
    discarded = true;
    const res = await promise;
    expect(res.status,).toBe(409,);
    expect(deleteCalls,).toHaveLength(1,);
    expect(deleteCalls[0],).toContain("ambient-",);
  });

  test("deletes the created asset when linkAsset throws, rethrowing the original error", async () => {
    deleteCalls.length = 0;
    linkCalls.length = 0;
    linkFailure = new Error("link failed",);
    try {
      const handle: DiscardOnCancelHandle = { isDiscarded: () => false, signal: new AbortController().signal, };
      await expect(persistGeneratedAudio(opts(handle,),),).rejects.toThrow("link failed",);
      expect(linkCalls,).toHaveLength(1,);
      expect(deleteCalls,).toHaveLength(1,);
      expect(deleteCalls[0],).toContain("ambient-",);
    } finally {
      linkFailure = null;
    }
  });

  test("a cleanup failure never masks the original outcome", async () => {
    deleteCalls.length = 0;
    deleteFailure = new Error("delete failed",);
    try {
      // Cancel path: cleanup throws, response stays a cancellation.
      let discarded = false;
      const handle: DiscardOnCancelHandle = { isDiscarded: () => discarded, signal: new AbortController().signal, };
      const promise = persistGeneratedAudio(opts(handle,),);
      discarded = true;
      const res = await promise;
      expect(res.status,).toBe(409,);

      // Link-failure path: cleanup throws, original error still wins.
      linkFailure = new Error("link failed",);
      const handle2: DiscardOnCancelHandle = { isDiscarded: () => false, signal: new AbortController().signal, };
      await expect(persistGeneratedAudio(opts(handle2,),),).rejects.toThrow("link failed",);
      expect(deleteCalls.length,).toBeGreaterThanOrEqual(2,);
    } finally {
      deleteFailure = null;
      linkFailure = null;
    }
  });
},);
