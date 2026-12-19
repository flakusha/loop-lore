// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";

import type { QueueEnqueuePayload, } from "./api";
import { EnqueuePrompt, type EnqueuePromptHost, } from "./enqueue-prompt";

function makePrompt(post: EnqueuePromptHost["post"],): EnqueuePrompt {
  return new EnqueuePrompt({
    profiles: () => [{ name: "p1", flavor: "general", },],
    sessionToken: () => undefined,
    requestRender: () => {},
    post,
    reloadQueue: async () => {},
  },);
}

/** Type a value into the open field and confirm it. */
function enter(prompt: EnqueuePrompt, value: string,): void {
  for (const char of value) { prompt.handleInput(char,); }
  prompt.handleInput("\r",);
}

describe("EnqueuePrompt", () => {
  test("posts one canonical payload after the last field", () => {
    const posted: QueueEnqueuePayload[] = [];
    const prompt = makePrompt(async (payload,) => {
      posted.push(payload,);
      return { ok: true, };
    },);

    prompt.start();
    expect(prompt.isOpen(),).toBe(true,);
    enter(prompt, "1",); // profile pick resolves to the sorted option name
    enter(prompt, "c1",);
    enter(prompt, "a1",);
    enter(prompt, "hello",);
    enter(prompt, "",); // model
    enter(prompt, "high",); // effort
    enter(prompt, "5",); // priority
    enter(prompt, "",); // worktreeRef
    enter(prompt, "",); // turnKey
    enter(prompt, "2026-01-02T03:04",); // deadline
    enter(prompt, "b1",); // batchId

    expect(prompt.isOpen(),).toBe(false,);
    expect(posted,).toEqual([{
      turns: [{
        profile: "p1",
        chatId: "c1",
        actorId: "a1",
        prompt: "hello",
        effort: "high",
        priority: 5,
        deadline: new Date("2026-01-02T03:04",).toISOString(),
      },],
      batchId: "b1",
    },],);
  });

  test("keeps the field open on an invalid effort", () => {
    const prompt = makePrompt(async () => ({ ok: true, }));
    prompt.start();
    enter(prompt, "1",);
    enter(prompt, "c1",);
    enter(prompt, "a1",);
    enter(prompt, "hello",);
    enter(prompt, "",);
    enter(prompt, "urgent",);

    expect(prompt.isOpen(),).toBe(true,);
    expect(prompt.render(40,).join("\n",),).toContain("effort must be one of",);
  });

  test("renders a server refusal after the form closes", async () => {
    const refusal = Promise.resolve({ ok: false, error: "queue full", } as const,);
    const prompt = makePrompt(() => refusal);
    prompt.start();
    for (const value of ["1", "c1", "a1", "hello", "", "", "", "", "", "", "",]) { enter(prompt, value,); }
    await refusal;

    expect(prompt.isOpen(),).toBe(false,);
    expect(prompt.render(40,).join("\n",),).toContain("Enqueue failed: queue full",);
  });
});
