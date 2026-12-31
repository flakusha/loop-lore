// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Focused tests for the quick-react overlay. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import { setFetch, } from "./chat/message-tools-commands";
import { QuickReactOverlay, } from "./quick-react-overlay";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

const flush = (): Promise<void> => {
  const { promise, resolve, } = Promise.withResolvers<void>();
  setImmediate(resolve,);
  return promise;
};

interface RouteSpec {
  emojis?: FetchResult<unknown>;
  toggled?: boolean;
}

/** Stub quick-emojis and reaction toggle routes; unexpected URLs throw. */
function route(spec: RouteSpec = {},): void {
  setFetch(<T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    if (url.endsWith("/api/v1/messages/quick-emojis",)) {
      return Promise.resolve(
        (spec.emojis ??
          { ok: true, data: { data: ["👍", "❤️",], }, status: 200, headers: new Headers(), }) as FetchResult<T>,
      );
    }

    if (url.endsWith("/reactions",) && options?.method === "POST") {
      const body = options.body as { emoji: string };
      return Promise.resolve({
        ok: true,
        data: { data: { toggled: spec.toggled ?? true, emoji: body.emoji, }, },
        status: 200,
        headers: new Headers(),
      } as FetchResult<T>,);
    }

    throw new Error(`unexpected URL ${url}`,);
  },);
}

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
},);

describe("QuickReactOverlay", () => {
  it("loads quick emojis, toggles the highlighted one and refreshes messages", async () => {
    route();
    let refreshes = 0;
    const statuses: string[] = [];
    const overlay = new QuickReactOverlay({
      sessionToken: "tok",
      getTargetMessageId: () => "m-2",
      refreshMessages: async () => {
        refreshes++;
      },
      onStatus: (msg,) => statuses.push(msg,),
    },);

    overlay.show();
    await flush();
    expect(overlay.items,).toEqual(["👍", "❤️",],);
    expect(overlay.render(80,).join("\n",),).toContain("❤️",);

    overlay.handleInput("\x1b[B",); // down
    expect(overlay.selected,).toBe(1,);
    overlay.handleInput("\r",); // enter
    await flush();

    const post = calls.find((call,) => call.options.method === "POST");
    expect(post?.url,).toContain("/api/v1/messages/m-2/reactions",);
    expect(post?.options.body,).toEqual({ emoji: "❤️", },);
    expect(post?.options.auth,).toEqual({ sessionToken: "tok", },);
    expect(overlay.status,).toBe("Added reaction ❤️",);
    expect(statuses,).toEqual(["Added reaction ❤️",],);
    expect(refreshes,).toBe(1,);

    expect(overlay.dismiss(),).toBe(true,);
    expect(overlay.isVisible(),).toBe(false,);
    expect(overlay.dismiss(),).toBe(false,);
  });

  it("reports a removed reaction", async () => {
    route({ toggled: false, },);
    const overlay = new QuickReactOverlay({ getTargetMessageId: () => "m-1", },);
    overlay.show();
    await flush();
    overlay.handleInput("\r",);
    await flush();
    expect(overlay.status,).toBe("Removed reaction 👍",);
  });

  it("shows the target in the toggle and skips fetch when no message exists", async () => {
    route();
    const overlay = new QuickReactOverlay({ getTargetMessageId: () => undefined, },);
    overlay.show();
    await flush();
    expect(calls,).toEqual([],);
    expect(overlay.status,).toBe("No message to react to",);
    expect(overlay.isVisible(),).toBe(true,);
  });

  it("surfaces fetch and toggle errors", async () => {
    route({ emojis: { ok: false, error: new Error("boom",), status: 500, }, },);
    const overlay = new QuickReactOverlay({ getTargetMessageId: () => "m-1", },);
    overlay.show();
    await flush();
    expect(overlay.status,).toBe("Reactions failed: HTTP 500",);
    expect(overlay.items,).toEqual([],);

    route();
    overlay.show();
    await flush();
    setFetch(<T,>(url: string,): Promise<FetchResult<T>> => {
      calls.push({ url, options: {}, },);
      return Promise.resolve({ ok: false, error: new Error("boom",), status: 500, } as FetchResult<T>,);
    },);

    overlay.handleInput("\r",);
    await flush();
    expect(overlay.status,).toBe("Reaction failed: HTTP 500",);
  });
});
