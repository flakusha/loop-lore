// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { until, } from "../test-support";
import { setFetch as setApiFetch, } from "./api";
import { ChatWidget, } from "./index";
import {
  answerVnPrompt,
  formatVnPromptRows,
  loadVnPrompts,
  numberedOptions,
  setFetch as setVnFetch,
} from "./vn-prompts";

type Reply = (url: string, options?: SafeFetchOptions,) => unknown | FetchResult<unknown>;
const realFetch = safeFetch;
let calls: { url: string; options: SafeFetchOptions }[] = [];

/** Stub the two module fetch seams; global fetch is never replaced. */
function stub(reply: Reply,): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    const payload = reply(url, options,);
    if (payload !== null && typeof payload === "object" && "ok" in payload && typeof payload.ok === "boolean") {
      return Promise.resolve(payload as FetchResult<T>,);
    }

    if (payload === undefined) {
      return Promise.resolve({ ok: false, error: new Error("stubbed failure",), status: 500, },);
    }

    return Promise.resolve({ ok: true, data: payload as T, status: 200, headers: new Headers(), },);
  };

  setApiFetch(fn,);
  setVnFetch(fn,);
}

const CHOICE = { id: "c1", label: "Open the door", status: "available", selected: 0, };
const QUESTION = {
  id: "q1",
  question_text: "Who goes first?",
  status: "available",
  options: [{ id: "o1", text: "Me", }, { id: "o2", text: "You", },],
};

beforeEach(() => {
  calls = [];
},);

afterEach(() => {
  setApiFetch(realFetch,);
  setVnFetch(realFetch,);
},);

describe("inline VN prompts", () => {
  it("renders a pending choice and question as numbered options", async () => {
    stub((url,) => {
      if (url.includes("/vn-choices",)) { return { choices: [CHOICE,], }; }
      if (url.includes("/vn-questions",)) { return { questions: [QUESTION,], }; }
      return {};
    },);

    const prompts = await loadVnPrompts({ chatId: "chat-1", sessionToken: "tok", sceneIndex: 2, },);
    expect(prompts.length,).toBe(2,);
    expect(numberedOptions(prompts,).map((n,) => n.number),).toEqual([1, 2, 3,],);

    const rows = formatVnPromptRows(prompts,);
    expect(rows[0],).toContain("Choice 1)",);
    expect(rows[0],).toContain("Open the door",);
    expect(rows[1],).toContain("Question 2)",);
    expect(rows[2],).toContain("3)",);
    expect(rows[2],).toContain("You",);
    expect(calls.length,).toBe(2,);
    expect(calls[0]!.url,).toContain("?sceneIndex=2",);
    expect(calls[0]!.options.auth,).toEqual({ sessionToken: "tok", },);
  });

  it("posts the selected option when the reply is its number", async () => {
    let selected = false;
    stub((url, options,) => {
      if (url.includes("/vn-choices",) && options?.method !== "POST") {
        return { choices: selected ? [] : [CHOICE,], };
      }

      if (url.includes("/vn-questions",)) { return { questions: [], }; }
      if (url.endsWith("/select",)) {
        selected = true;
        return { choice: { label: "Open the door", }, };
      }

      return {};
    },);

    const chat = new ChatWidget({ onRequestRender: () => {}, },);
    chat.vnSceneIndex = 2;
    chat.setChatId("chat-1",);
    await chat.refreshVnPrompts();
    expect(chat.transcriptLines.join("\n",),).toContain("1)",);

    chat.input.onSubmit?.("1",);
    await until(() => calls.some((c,) => c.url.endsWith("/select",) && c.options.method === "POST"));

    const post = calls.find((c,) => c.url.endsWith("/select",))!;
    expect(post.url,).toContain("/vn-choices/c1/select",);
    expect(chat.input.getValue(),).toBe("",);
    expect(calls.some((c,) => c.url.endsWith("/messages",)),).toBe(false,);

    // The decided card leaves the numbered block and survives as plain history.
    await until(() => chat.messages.some((m,) => m.content === "Choice selected: Open the door"));
    expect(chat.transcriptLines.join("\n",),).not.toContain("1)",);
  });

  it("posts the question optionId for a numbered answer", async () => {
    stub((url, options,) => {
      if (url.includes("/vn-questions",) && options?.method !== "POST") {
        return { questions: [QUESTION,], };
      }

      if (url.includes("/vn-choices",)) { return { choices: [], }; }
      if (url.endsWith("/answer",)) { return { question: QUESTION, option: { text: "You", }, }; }
      return {};
    },);

    const prompts = await loadVnPrompts({ chatId: "chat-1", sceneIndex: 0, },);
    const target = numberedOptions(prompts,)[1]!;
    const result = await answerVnPrompt({ chatId: "chat-1", prompt: target.prompt, option: target.option, },);
    expect(result.ok,).toBe(true,);

    const post = calls.find((c,) => c.url.endsWith("/answer",))!;
    expect(post.url,).toContain("/vn-questions/q1/answer",);
    expect(post.options.body,).toEqual({ optionId: "o2", },);
  });

  it("leaves decided, expired and malformed cards as plain history with no dead input", async () => {
    stub((url,) => {
      if (url.includes("/vn-choices",)) {
        return {
          choices: [
            { id: "c1", label: "Already picked", status: "selected", selected: 1, },
            { id: "c2", label: "Expired", status: "expired", },
            { id: "c3", label: "Timed out", selected_at: "2026-01-01T00:00:00Z", },
            { id: 4, label: "Malformed id", status: "available", },
          ],
        };
      }

      if (url.includes("/vn-questions",)) {
        return {
          questions: [
            {
              id: "q1",
              question_text: "Answered",
              status: "answered",
              answered_at: "2026-01-01T00:00:00Z",
              options: [{ id: "o1", text: "Yes", },],
            },
            { id: "q2", question_text: "Malformed options", status: "available", options: [], },
          ],
        };
      }

      return {};
    },);

    const prompts = await loadVnPrompts({ chatId: "chat-1", sceneIndex: 0, },);
    expect(prompts,).toEqual([],);
    expect(formatVnPromptRows(prompts,),).toEqual([],);

    const chat = new ChatWidget({ onRequestRender: () => {}, },);
    chat.setChatId("chat-1",);
    await chat.refreshVnPrompts();
    expect(chat.transcriptLines,).toEqual([],);

    // With no numbered input on offer, a bare number is ordinary chat text.
    chat.input.onSubmit?.("1",);
    await until(() => calls.some((c,) => c.url.endsWith("/messages",)));
    expect(calls.some((c,) => c.options.method === "POST" && c.url.endsWith("/select",)),).toBe(false,);
  });

  it("writes a returned locationId back and re-reads the prompt rows", async () => {
    let moved = false;
    stub((url, options,) => {
      if (url.includes("/vn-choices",) && options?.method !== "POST") {
        return { choices: moved ? [{ ...CHOICE, label: "Beyond the door", },] : [CHOICE,], };
      }

      if (url.includes("/vn-questions",)) { return { questions: [], }; }
      if (url.endsWith("/select",)) {
        return { choice: { label: "Open the door", }, locationId: "loc-2", };
      }

      if (url.endsWith("/location",)) {
        moved = true;
        return {};
      }

      return {};
    },);

    const result = await answerVnPrompt({
      chatId: "chat-1",
      sessionToken: "tok",
      sceneIndex: 3,
      prompt: { id: "c1", kind: "choice", text: CHOICE.label, options: [{ id: "c1", text: CHOICE.label, },], },
      option: { id: "c1", text: CHOICE.label, },
    },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.data,).toBe("Choice selected: Open the door",);
    expect(result.locationId,).toBe("loc-2",);
    expect(result.prompts?.[0]?.text,).toBe("Beyond the door",);

    const put = calls.find((c,) => c.url.endsWith("/location",))!;
    expect(put.options.method,).toBe("PUT",);
    expect(put.options.body,).toEqual({ locationId: "loc-2", },);
    expect(put.options.auth,).toEqual({ sessionToken: "tok", },);
    const reads = calls.filter((c,) => c.url.includes("/vn-choices",) && c.options.method !== "POST");
    expect(reads.length,).toBe(1,);
    expect(reads[0]!.url,).toContain("?sceneIndex=3",);
  });

  it("returns a typed 409 reason and reloads the scene the conflict carried", async () => {
    const secret = "prompt text: open the door, token=abc123";
    stub((url, options,) => {
      if (url.includes("/vn-choices",) && options?.method !== "POST") {
        return { choices: [{ ...CHOICE, id: "c2", label: "Skip the fallen door", },], };
      }

      if (url.includes("/vn-questions",)) { return { questions: [], }; }
      if (url.endsWith("/select",)) {
        const error = new Error("Request failed with status 409",) as Error & { body?: unknown; status?: number };
        error.status = 409;
        error.body = {
          error: secret,
          code: "CONFLICT",
          data: { reason: "pending_choice", kind: "choice", decisionId: "c2", sceneIndex: 4, },
        };

        return { ok: false, error, status: 409, };
      }

      return {};
    },);

    const result = await answerVnPrompt({
      chatId: "chat-1",
      prompt: { id: "c1", kind: "choice", text: CHOICE.label, options: [{ id: "c1", text: CHOICE.label, },], },
      option: { id: "c1", text: CHOICE.label, },
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.reason,).toBe("pending_choice",);
    expect(result.sceneIndex,).toBe(4,);
    expect(result.prompts?.[0]?.text,).toBe("Skip the fallen door",);
    expect(result.error,).toContain("VN choice pending",);
    expect(result.error,).not.toContain(secret,);
    expect(result.error,).not.toContain("abc123",);
    expect(result.error,).not.toContain("HTTP 409",);

    const reload = calls.filter((c,) => c.url.includes("/vn-choices",) && c.options.method !== "POST");
    expect(reload.length,).toBe(1,);
    expect(reload[0]!.url,).toContain("?sceneIndex=4",);
    expect(calls.some((c,) => c.url.endsWith("/location",)),).toBe(false,);
  });

  it("keeps non-409 failures as plain status errors without a reload", async () => {
    stub((url,) => {
      if (url.endsWith("/select",)) {
        const error = new Error("Request failed",) as Error & { body?: unknown; status?: number };
        error.status = 500;
        error.body = { error: "prompt: open the door, token=abc123", code: "SERVER_ERROR", };
        return { ok: false, error, status: 500, };
      }

      return {};
    },);

    const result = await answerVnPrompt({
      chatId: "chat-1",
      prompt: { id: "c1", kind: "choice", text: CHOICE.label, options: [{ id: "c1", text: CHOICE.label, },], },
      option: { id: "c1", text: CHOICE.label, },
    },);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error,).toBe("HTTP 500",);
    expect(result.reason,).toBeUndefined();
    expect(result.prompts,).toBeUndefined();
    expect(calls.length,).toBe(1,);
    expect(calls.some((c,) => c.url.endsWith("/location",)),).toBe(false,);
  });

  it("reopens the conflict scene in the transcript after a typed 409", async () => {
    stub((url, options,) => {
      if (url.includes("/vn-choices",) && options?.method !== "POST") {
        return {
          choices: url.includes("sceneIndex=4",)
            ? [{ ...CHOICE, id: "c2", label: "Skip the fallen door", },]
            : [CHOICE,],
        };
      }

      if (url.includes("/vn-questions",)) { return { questions: [], }; }
      if (url.endsWith("/select",)) {
        const error = new Error("Request failed with status 409",) as Error & { body?: unknown; status?: number };
        error.status = 409;
        error.body = { error: "hidden prompt text", data: { reason: "pending_choice", sceneIndex: 4, }, };
        return { ok: false, error, status: 409, };
      }

      return {};
    },);

    const chat = new ChatWidget({ onRequestRender: () => {}, },);
    chat.vnSceneIndex = 2;
    chat.setChatId("chat-1",);
    await chat.refreshVnPrompts();
    expect(chat.transcriptLines.join("\n",),).toContain("Open the door",);

    chat.input.onSubmit?.("1",);
    await until(() => chat.transcriptLines.some((line,) => line.includes("VN choice pending",)));

    expect(chat.vnSceneIndex,).toBe(4,);
    expect(chat.transcriptLines.join("\n",),).toContain("Skip the fallen door",);
    expect(chat.transcriptLines.join("\n",),).not.toContain("Open the door",);
    expect(chat.transcriptLines.join("\n",),).not.toContain("hidden prompt text",);
  });
});

describe("VN load failures", () => {
  it("surfaces HTTP failures through onError", async () => {
    stub(() => undefined);
    const errors: string[] = [];
    const prompts = await loadVnPrompts({
      chatId: "chat-1",
      sceneIndex: 0,
      onError: (message,) => errors.push(message,),
    },);

    expect(prompts,).toEqual([],);
    expect(errors,).toEqual([
      "VN prompt load failed (HTTP 500,)",
      "VN prompt load failed (HTTP 500,)",
    ],);
  });

  it("surfaces transport failures through onError", async () => {
    stub(() => {
      throw new Error("boom",);
    },);

    const errors: string[] = [];
    const prompts = await loadVnPrompts({
      chatId: "chat-1",
      sceneIndex: 0,
      onError: (message,) => errors.push(message,),
    },);

    expect(prompts,).toEqual([],);
    expect(errors,).toEqual(["VN prompt load failed", "VN prompt load failed",],);
  });
});
