// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { Value, } from "@sinclair/typebox/value";
import { afterEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import {
  adminGenerationPause,
  GENERATION_PAUSE_KEY,
  GENERATION_PAUSE_URL,
  generationPauseErrorMessage,
  GenerationPauseResponse,
  readGenerationPause,
  writeGenerationPause,
} from "./admin-generation-pause";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const original = g.apiFetch;

let calls: { url: string; opts?: RequestInit }[] = [];
let handler: ApiFetchMock = async () => Response.json({},);

afterEach(() => {
  g.apiFetch = original;
  calls = [];
  handler = async () => Response.json({},);
},);

/** Install a per-test fetch mock that records every call. */
function install(): void {
  g.apiFetch = (url, opts,) => {
    calls.push({ url, opts, },);
    return handler(url, opts,);
  };
}

/** A fresh slice instance so `this` never leaks between tests. */
function fresh() {
  return { ...adminGenerationPause, };
}

test("readGenerationPause decodes the admin route state", async () => {
  install();
  handler = async () => Response.json({ paused: true, key: "generation_paused", updatedAt: "2026-12-19T00:00:00Z", },);

  const state = await readGenerationPause();

  expect(calls[0]?.url,).toBe(GENERATION_PAUSE_URL,);
  expect(state.paused,).toBe(true,);
  expect(state.updatedAt,).toBe("2026-12-19T00:00:00Z",);
});

test("loadGenerationPause maps a 403 to the permission message", async () => {
  install();
  handler = async () => {
    throw Object.assign(new Error("Forbidden",), { status: 403, },);
  };

  const slice = fresh();
  await slice.loadGenerationPause();

  expect(slice.generationPauseError,).toBe("You do not have permission to control generation.",);
  expect(slice.generationPauseLoading,).toBe(false,);
});

test("toggleGenerationPause PUTs the inverse and adopts the response", async () => {
  install();
  handler = async () => Response.json({ paused: true, key: "generation_paused", updatedAt: "2026-12-19T01:00:00Z", },);

  const slice = fresh();
  await slice.toggleGenerationPause();

  expect(calls[0]?.url,).toBe(GENERATION_PAUSE_URL,);
  expect(calls[0]?.opts?.method,).toBe("PUT",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ paused: true, },);
  expect(slice.generationPaused,).toBe(true,);
  expect(slice.generationPauseUpdatedAt,).toBe("2026-12-19T01:00:00Z",);
  expect(slice.generationPauseSaving,).toBe(false,);
});

test("writeGenerationPause sends an optional reason", async () => {
  install();
  handler = async () => Response.json({ paused: false, key: "generation_paused", updatedAt: null, },);

  await writeGenerationPause(false, "operator done",);

  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ paused: false, reason: "operator done", },);
});

test("GenerationPauseResponse validates the admin wire shape", () => {
  expect(GENERATION_PAUSE_KEY,).toBe("generation_paused",);
  expect(Value.Check(GenerationPauseResponse, { paused: true, key: GENERATION_PAUSE_KEY, updatedAt: null, },),)
    .toBe(true,);

  expect(Value.Check(GenerationPauseResponse, { paused: true, key: GENERATION_PAUSE_KEY, },),).toBe(false,);
});

test("generationPauseErrorMessage maps auth states and falls back", () => {
  expect(
    generationPauseErrorMessage(
      Object.assign(new Error("Forbidden",), { status: 403, },),
      "admin.generationPause.loadFailed",
    ),
  ).toBe("You do not have permission to control generation.",);

  expect(generationPauseErrorMessage(new Error("boom",), "admin.generationPause.loadFailed",),)
    .toBe("Failed to load the generation pause state.",);
});
