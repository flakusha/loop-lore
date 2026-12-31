// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import "./i18n.test-helper";
import { afterEach, beforeEach, expect, test, } from "bun:test";
import type { ApiFetchMock, } from "../tests/test-types";
import { createNsfwModerationPage, } from "./admin-nsfw-moderation";
import { t, } from "./i18n";

const g = globalThis as unknown as { apiFetch?: ApiFetchMock };
const originalFetch = g.apiFetch;

let handler: ApiFetchMock = async () => Response.json({},);
let calls: { url: string; opts?: RequestInit }[] = [];

beforeEach(() => {
  calls = [];
  handler = async () => Response.json({},);
  g.apiFetch = async (url, opts,) => {
    calls.push({ url: String(url,), opts, },);
    const res = await handler(url, opts,);
    if (res.ok) { return res; }
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text,);
    } catch { /* plain-text error body */ }

    throw Object.assign(new Error(`HTTP ${res.status}`,), { status: res.status, body, },);
  };
},);

afterEach(() => {
  g.apiFetch = originalFetch;
},);

test("loadAudit GETs the audit log for the trimmed target", async () => {
  const page = createNsfwModerationPage();
  page.modTargetUserId = " target-1 ";
  const row = {
    id: "a-1",
    actionType: "ban",
    targetUserId: "target-1",
    performedBy: "admin-1",
    reason: "spam",
    createdAt: "2026-01-01T00:00:00Z",
  };

  handler = async () => Response.json({ data: [row,], },);

  await page.loadAudit();

  expect(calls.map((c,) => c.url),).toEqual(["/api/v1/nsfw/moderation/audit/target-1?limit=100",],);
  expect(page.modAudit,).toEqual([row,],);
  expect(page.modBusy,).toBe(false,);
});

test("loadAppeals GETs the pending queue", async () => {
  const page = createNsfwModerationPage();
  const appeal = {
    id: "ap-1",
    userId: "target-1",
    actionId: "a-1",
    reason: "not me",
    createdAt: "2026-01-01T00:00:00Z",
  };

  handler = async () => Response.json({ data: [appeal,], },);

  await page.loadAppeals();

  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/appeals/pending?limit=50",);
  expect(page.modAppeals,).toEqual([appeal,],);
});

test("runAction ban POSTs target+reason then reloads audit; unblock sends target only", async () => {
  const page = createNsfwModerationPage();
  page.modTargetUserId = "target-1";
  page.modReason = "  spam  ";

  await page.runAction("ban",);
  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/ban",);
  expect(calls[0]?.opts?.method,).toBe("POST",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ targetUserId: "target-1", reason: "spam", },);
  expect(page.modStatus,).toBe(t("admin.nsfwAudit.actionDone",),);
  expect(calls[1]?.url,).toContain("/audit/target-1",);

  calls = [];
  await page.runAction("unblock",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ targetUserId: "target-1", },);
});

test("runAction is a no-op without a reason (except unblock) and surfaces server errors", async () => {
  const page = createNsfwModerationPage();
  page.modTargetUserId = "target-1";
  await page.runAction("shadow",);
  expect(calls,).toEqual([],);

  page.modReason = "x";
  handler = async () => Response.json({ error: "not allowed", }, { status: 403, },);
  await page.runAction("ban",);
  expect(page.modError,).toBe("not allowed",);
  expect(page.modBusy,).toBe(false,);
});

test("reviewAppeal PUTs status+note, clears the draft and reloads the queue", async () => {
  const page = createNsfwModerationPage();
  page.modReviewNotes = { "ap-1": "  looks fine  ", };

  await page.reviewAppeal("ap-1", "approved",);

  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/appeals/ap-1/review",);
  expect(calls[0]?.opts?.method,).toBe("PUT",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ status: "approved", reviewNote: "looks fine", },);
  expect(page.modReviewNotes["ap-1"],).toBe("",);
  expect(calls[1]?.url,).toContain("/appeals/pending",);
});

test("reviewAppeal is a no-op without a note", async () => {
  const page = createNsfwModerationPage();
  await page.reviewAppeal("ap-1", "denied",);
  expect(calls,).toEqual([],);
});

test("executeAppeal POSTs without a body", async () => {
  const page = createNsfwModerationPage();
  await page.executeAppeal("ap-9",);
  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/appeals/ap-9/execute",);
  expect(calls[0]?.opts?.method,).toBe("POST",);
  expect(calls[0]?.opts?.body,).toBeUndefined();
});

test("setChatOverride PUTs enabled and maps empty selection to null", async () => {
  const page = createNsfwModerationPage();
  page.modChatId = "chat-1";
  page.modChatOverride = "disabled";
  await page.setChatOverride();
  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/chat/chat-1",);
  expect(calls[0]?.opts?.method,).toBe("PUT",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ override: "disabled", },);

  calls = [];
  page.modChatOverride = "";
  await page.setChatOverride();
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ override: null, },);
});

test("setWorldOverride PUTs the world override", async () => {
  const page = createNsfwModerationPage();
  page.modWorldId = "world-1";
  page.modWorldOverride = "enabled";
  await page.setWorldOverride();
  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/world/world-1",);
  expect(JSON.parse(String(calls[0]?.opts?.body,),),).toEqual({ override: "enabled", },);
});

test("loadEffective GETs and formats enabled+source", async () => {
  const page = createNsfwModerationPage();
  page.modChatId = "chat-1";
  handler = async () => Response.json({ data: { enabled: true, source: "world", }, },);
  await page.loadEffective();
  expect(calls[0]?.url,).toBe("/api/v1/nsfw/moderation/effective/chat-1",);
  expect(page.modEffective,).toBe("enabled (world)",);
});

test("init reads ?userId and loads appeals + audit", async () => {
  const page = createNsfwModerationPage();
  Object.defineProperty(globalThis, "location", { value: { search: "?userId=target-9", }, configurable: true, },);
  await page.init();
  expect(page.modTargetUserId,).toBe("target-9",);
  expect(calls.map((c,) => c.url),).toContain("/api/v1/nsfw/moderation/audit/target-9?limit=100",);
  expect(calls.map((c,) => c.url),).toContain("/api/v1/nsfw/moderation/appeals/pending?limit=50",);
});
