// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../../test-utils/isolate-only";
import { impersonateActionHandlers, } from "./impersonate";

import type { ApiFetchMock, Toast, } from "../../tests/test-types";

// ── Mock ../htmx (must precede exercising ./impersonate) ──
let calls: { url: string; opts: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

if (ISOLATED) {
  mock.module("../htmx", () => ({
    apiFetch: (async (url: string, opts?: RequestInit,) => {
      calls.push({ url, opts: opts ?? {}, },);
      return handler(url, opts,);
    }) satisfies ApiFetchMock,
  }),);
}

interface ToggleCtx {
  impersonationActive: boolean;
  impersonatingActorId: string | null;
  toggleImpersonate?: () => Promise<void>;
  toasts: Toast[];
  $dispatch?: (event: string, detail?: unknown,) => void;
}

function buildCtx(overrides?: Partial<ToggleCtx>,): ToggleCtx {
  const ctx: ToggleCtx = {
    impersonationActive: true,
    impersonatingActorId: "actor-9",
    toasts: [],
    $dispatch: (event, detail,) => {
      if (event === "show-toast") {
        ctx.toasts.push(detail as Toast,);
      }
    },
    ...overrides,
  };

  return ctx;
}

afterEach(() => {
  calls = [];
  handler = async () => Response.json({},);
},);

describeOrSkip("impersonate action handlers", () => {
  test("toggle off PUTs a null actor and clears impersonation state", async () => {
    const ctx = buildCtx();
    await impersonateActionHandlers["impersonate-toggle"]!(ctx as never, { mode: "off", }, "chat-1",);

    expect(calls,).toHaveLength(1,);
    expect(calls[0]?.url,).toBe("/api/v1/chats/chat-1/impersonate",);
    expect(calls[0]?.opts.method,).toBe("PUT",);
    expect(ctx.impersonationActive,).toBe(false,);
    expect(ctx.impersonatingActorId,).toBeNull();
    expect(ctx.toasts,).toEqual([{ type: "info", message: expect.any(String,), },],);
  });

  test("toggle without off delegates to ctx.toggleImpersonate", async () => {
    let toggled = false;
    const ctx = buildCtx({
      toggleImpersonate: async () => {
        toggled = true;
      },
    },);

    await impersonateActionHandlers["impersonate-toggle"]!(ctx as never, {}, "chat-1",);

    expect(toggled,).toBe(true,);
    expect(calls,).toEqual([],);
  });

  test("select with an empty character name is a no-op", async () => {
    const ctx = buildCtx();
    await impersonateActionHandlers["impersonate-select"]!(ctx as never, {}, "chat-1",);

    expect(calls,).toEqual([],);
  });

  test("select impersonates the case-insensitively matched character", async () => {
    handler = async (url,) =>
      url.endsWith("/participants",)
        ? Response.json([{ actor_id: "actor-9", display_name: "The GM", actor_type: "character", },],)
        : Response.json({},);

    const ctx = buildCtx({ impersonationActive: false, impersonatingActorId: null, },);
    await impersonateActionHandlers["impersonate-select"]!(ctx as never, { characterName: "the gm", }, "chat-1",);

    expect(calls,).toHaveLength(2,);
    expect(ctx.impersonationActive,).toBe(true,);
    expect(ctx.impersonatingActorId,).toBe("actor-9",);
  });

  test("select warns when no character participant matches", async () => {
    handler = async () => Response.json([],);
    const ctx = buildCtx({ impersonationActive: false, impersonatingActorId: null, },);
    await impersonateActionHandlers["impersonate-select"]!(ctx as never, { characterName: "Nobody", }, "chat-1",);

    expect(calls,).toHaveLength(1,);
    expect(ctx.impersonationActive,).toBe(false,);
    expect(ctx.toasts[0]?.type,).toBe("warning",);
  });
},);
