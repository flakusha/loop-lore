// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Dispatch tests for /plans, /plan, /ivss slash verbs (stubbed fetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "../planning-ivss-api";
import { dispatchPlanningIvssCommand, PLANNING_IVSS_COMMANDS, } from "./planning-ivss-commands";
import type { ChatHost, } from "./types";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

/** Bare host surface the dispatcher touches, with assertion sinks. */
function commandHost(messages: string[], errors: string[],): ChatHost {
  return {
    chatId: "chat-1",
    sessionToken: "tok" as string | undefined,
    addMessage(message: { content: string },) {
      messages.push(message.content,);
    },
    showError(message: string,) {
      errors.push(message,);
    },
  } as unknown as ChatHost;
}

const calls: Call[] = [];

/** Stub the seam: record requests, answer by URL from `routes`. */
function stub(routes: Record<string, unknown>,): void {
  calls.length = 0;
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      const key = Object.keys(routes,).find((k,) => url.includes(k,));
      const payload = key ? routes[key] : null;
      return Promise.resolve({ ok: true, data: payload, status: 200, headers: new Headers(), },) as Promise<
        FetchResult<T>
      >;
    },
  );
}

afterEach(() => {
  setFetch(safeFetch,);
  calls.length = 0;
},);

describe("PLANNING_IVSS_COMMANDS descriptors", () => {
  it("lists plans/plan/ivss verbs", () => {
    expect(PLANNING_IVSS_COMMANDS.map((c,) => c.name),).toEqual(["plans", "plan", "ivss",],);
  });
});

describe("dispatchPlanningIvssCommand", () => {
  it("returns false for unknown verbs without fetching", async () => {
    stub({},);
    const messages: string[] = [];
    const errors: string[] = [];
    expect(await dispatchPlanningIvssCommand(commandHost(messages, errors,), "/bogus",),).toBe(false,);
    expect(calls,).toEqual([],);
  });

  it("/plans lists plan rows", async () => {
    stub({ "/plans": [{ id: "p1", title: "Ship it", state: "open", kind: "task", },], },);
    const messages: string[] = [];
    const errors: string[] = [];
    expect(await dispatchPlanningIvssCommand(commandHost(messages, errors,), "/plans",),).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/plans",);
    expect(messages.join("\n",),).toContain("p1 Ship it",);
    expect(errors,).toEqual([],);
  });

  it("/plan <id> shows summary + links; missing arg is usage error", async () => {
    stub({
      "/links": [{ from_id: "p1", to_id: "p2", relation: "blocks", },],
      "/plans/p1": { id: "p1", title: "Ship it", state: "open", },
    },);

    const messages: string[] = [];
    const errors: string[] = [];
    expect(await dispatchPlanningIvssCommand(commandHost(messages, errors,), "/plan p1",),).toBe(true,);
    expect(messages.join("\n",),).toContain("title: Ship it",);
    expect(messages.join("\n",),).toContain("p1 -> p2 [blocks]",);
    expect(await dispatchPlanningIvssCommand(commandHost(messages, errors,), "/plan",),).toBe(true,);
    expect(errors,).toEqual(["Usage: /plan <id>",],);
  });

  it("/ivss lists scenarios; /ivss <id> prints tree counts", async () => {
    stub({
      "/ivss/scenarios/s1": {
        id: "s1",
        title: "Demo",
        status: "draft",
        scenes: [{ id: "sc1", mode: "t2v", shots: [{},], fragments: [{}, {},], },],
        references: [],
        docs: [{},],
      },
      "/ivss/scenarios": [{ id: "s1", title: "Demo", status: "draft", },],
    },);

    const messages: string[] = [];
    const errors: string[] = [];
    expect(await dispatchPlanningIvssCommand(commandHost(messages, errors,), "/ivss",),).toBe(true,);
    expect(messages.join("\n",),).toContain("s1 Demo",);
    messages.length = 0;
    expect(await dispatchPlanningIvssCommand(commandHost(messages, errors,), "/ivss s1",),).toBe(true,);
    expect(messages.join("\n",),).toContain("scenes: 1, shots: 1, fragments: 2",);
    expect(messages.join("\n",),).toContain("sc1 [t2v] shots=1 fragments=2",);
  });
});
