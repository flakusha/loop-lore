// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Selection-state reducer tests for message multi-select (no network). */
import "../i18n.test-helper";
import { afterEach, describe, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import type { ApiFetchMock, } from "../../tests/test-types";

import { messageBulk, reduceMessageSelection, } from "./message-bulk";

let fetchHandler: ApiFetchMock = async () => Response.json({},);
const toasts: { type: string; message: string }[] = [];

if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: ((url: string, opts?: RequestInit,) => fetchHandler(url, opts,)) satisfies ApiFetchMock,
  }),);

  mock.module("../../ui", () => ({
    showToast: (type: string, message: string,) => {
      toasts.push({ type, message, },);
    },
  }),);
}

const VISIBLE = ["m1", "m2", "m3", "m4",];

describe("reduceMessageSelection", () => {
  test("plain toggle adds, then removes, and moves the anchor", () => {
    const first = reduceMessageSelection({ selectedMessageIds: [], anchorId: null, }, "m2", VISIBLE,);
    expect(first.selectedMessageIds,).toEqual(["m2",],);
    expect(first.anchorId,).toBe("m2",);

    const second = reduceMessageSelection(first, "m2", VISIBLE,);
    expect(second.selectedMessageIds,).toEqual([],);
    expect(second.anchorId,).toBe("m2",);
  });

  test("shift-click selects the inclusive range from the anchor", () => {
    const anchored = reduceMessageSelection({ selectedMessageIds: [], anchorId: null, }, "m1", VISIBLE,);
    const ranged = reduceMessageSelection(anchored, "m3", VISIBLE, true,);
    expect(ranged.selectedMessageIds,).toEqual(["m1", "m2", "m3",],);
    expect(ranged.anchorId,).toBe("m1",);
  });

  test("shift-click works backwards and keeps earlier selections", () => {
    const anchored = reduceMessageSelection(
      {
        selectedMessageIds: ["m4",],
        anchorId: "m4",
      },
      "m2",
      VISIBLE,
      true,
    );

    expect(anchored.selectedMessageIds,).toEqual(["m4", "m2", "m3",],);
  });

  test("shift-click without an anchor toggles normally", () => {
    const result = reduceMessageSelection({ selectedMessageIds: [], anchorId: null, }, "m3", VISIBLE, true,);
    expect(result.selectedMessageIds,).toEqual(["m3",],);
  });

  test("an empty id is a no-op", () => {
    const state = { selectedMessageIds: ["m1",], anchorId: "m1", };
    expect(reduceMessageSelection(state, "", VISIBLE,),).toBe(state,);
  });
});

describe("message bulk selection methods", () => {
  test("selectAllVisibleMessages picks each visible id once", () => {
    const ctx = { groupedMessages: VISIBLE.map((id,) => ({ id, })), selectedMessageIds: [] as string[], };
    messageBulk.selectAllVisibleMessages!.call(ctx as never,);
    expect(ctx.selectedMessageIds,).toEqual(VISIBLE,);
  });

  test("clearMessageSelection resets ids and anchor", () => {
    const ctx = {
      selectedMessageIds: ["m1", "m2",],
      _messageSelectionAnchorId: "m2",
    };

    messageBulk.clearMessageSelection!.call(ctx as never,);
    expect(ctx.selectedMessageIds,).toEqual([],);
    expect(ctx._messageSelectionAnchorId,).toBeNull();
  });
});

function bulkCtx(overrides: Record<string, unknown> = {},): Record<string, unknown> {
  return {
    ...messageBulk,
    activeChat: "c1",
    messages: [{ id: "m1", }, { id: "m2", }, { id: "m3", },],
    selectedMessageIds: ["m1", "m2", "m3",],
    _messageSelectionAnchorId: "m3",
    _bulkActionBusy: false,
    groupedMessages: [{ id: "m1", }, { id: "m2", }, { id: "m3", },],
    _sections: [{ id: "s1", },],
    loadSections: async () => {},
    ...overrides,
  };
}

describeOrSkip("messageBulk stale-state and partial failures", () => {
  afterEach(() => {
    toasts.length = 0;
    fetchHandler = async () => Response.json({},);
    globalThis.window = { confirm: () => true, } as unknown as Window & typeof globalThis;
  },);

  test("bulkDelete keeps failed ids selected and drops only succeeded messages", async () => {
    globalThis.window = { confirm: () => true, } as unknown as Window & typeof globalThis;
    fetchHandler = async () => Response.json({ succeeded: ["m1", "m3",], failed: [{ id: "m2", reason: "busy", },], },);

    const ctx = bulkCtx();
    await messageBulk.bulkDeleteSelectedMessages!.call(ctx as never, false,);

    expect((ctx.messages as { id: string }[]).map((m,) => m.id),).toEqual(["m2",],);
    expect(ctx.selectedMessageIds,).toEqual(["m2",],);
    expect(ctx._messageSelectionAnchorId,).toBeNull();
    expect(toasts.some((toast,) => toast.type === "error"),).toBe(true,);
  });

  test("bulkMove keeps failed ids selected on partial failure", async () => {
    fetchHandler = async () =>
      Response.json({
        succeeded: ["m1",],
        failed: [{ id: "m2", reason: "locked", }, { id: "m3", reason: "locked", },],
      },);

    const ctx = bulkCtx();
    await messageBulk.bulkMoveSelectedMessages!.call(ctx as never, "s1",);

    expect(ctx.selectedMessageIds,).toEqual(["m2", "m3",],);
    expect(ctx._bulkActionBusy,).toBe(false,);
  });

  test("chat switch during in-flight delete leaves the new chat untouched", async () => {
    globalThis.window = { confirm: () => true, } as unknown as Window & typeof globalThis;
    let resolveFetch!: (res: Response,) => void;
    fetchHandler = () =>
      new Promise<Response>((res,) => {
        resolveFetch = res;
      },);

    const ctx = bulkCtx();
    const pending = messageBulk.bulkDeleteSelectedMessages!.call(ctx as never, false,);
    ctx.activeChat = "c2";
    ctx.messages = [{ id: "other", },];
    ctx.selectedMessageIds = ["other",];
    ctx._bulkActionBusy = false;
    resolveFetch(Response.json({ succeeded: ["m1", "m2", "m3",], failed: [], },),);
    await pending;

    expect(ctx.messages,).toEqual([{ id: "other", },],);
    expect(ctx.selectedMessageIds,).toEqual(["other",],);
    expect(toasts,).toEqual([],);
    expect(ctx._bulkActionBusy,).toBe(false,);
  });

  test("export rejects an empty response without clearing the selection", async () => {
    fetchHandler = async () =>
      new Response("", { status: 200, headers: { "Content-Disposition": "attachment; filename=x.md", }, },);

    const ctx = bulkCtx();
    await messageBulk.exportSelectedMessages!.call(ctx as never, "md",);

    expect(ctx.selectedMessageIds,).toEqual(["m1", "m2", "m3",],);
    expect(toasts,).toEqual([{ type: "error", message: "Network error", },],);
  });
},);
