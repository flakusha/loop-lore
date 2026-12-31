// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Direct wire tests for every content-api export (stubbed safeFetch seam). */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../utils";
import type { FetchResult, SafeFetchOptions, } from "../utils/safe-fetch/types";
import * as api from "./content-api";

interface Call {
  url: string;
  options: SafeFetchOptions;
}

const calls: Call[] = [];
let sequence: unknown[] = [];
let failStatus: number | undefined;

/** Stub a successful `{ data }` envelope response (or sequence) while recording calls. */
function stub(payload: unknown,): void {
  calls.length = 0;
  sequence = [];
  failStatus = undefined;
  api.setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (failStatus !== undefined) {
        const error = Object.assign(new Error("refused",), { body: { error: "server <b>reason</b>", }, },);
        return Promise.resolve({ ok: false, error, status: failStatus, },) as Promise<FetchResult<T>>;
      }

      const next = sequence.length > 0 ? sequence.shift() : payload;
      return Promise.resolve({ ok: true, data: { data: next, }, status: 200, headers: new Headers(), },) as Promise<
        FetchResult<T>
      >;
    },
  );
}

/** Stub a refused response with `status`. */
function refused(status: number,): void {
  stub(null,);
  failStatus = status;
}

afterEach(() => {
  api.setFetch(safeFetch,);
  calls.length = 0;
  sequence = [];
  failStatus = undefined;
},);

describe("content-api tags", () => {
  it("lists tags, propositions, autocomplete", async () => {
    stub({ tags: [{ tag: "warm", scope: "user", },], },);
    expect(await api.listAssetTags({ assetId: "a/1", sessionToken: "tok", },),).toEqual({
      ok: true,
      data: [{ tag: "warm", scope: "user", },],
    },);

    expect(calls[0]?.url,).toContain("/api/v1/assets/a%2F1/tags",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);

    stub({ propositions: [{ tag: "cozy", },], },);
    expect(await api.listTagPropositions({ assetId: "a1", },),).toEqual({ ok: true, data: [{ tag: "cozy", },], },);
    expect(calls[0]?.url,).toContain("/api/v1/assets/a1/tag-propositions",);

    stub({ tags: [{ tag: "wa", },], },);
    expect((await api.tagAutocomplete({ q: "wa", },)).ok,).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/tag-autocomplete?q=wa",);
  });

  it("add/rename/dismiss + DELETE-with-body remove", async () => {
    stub({ tag: { tag: "warm", scope: "user", }, },);
    await api.addAssetTag({ assetId: "a1", tag: "warm", },);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ tag: "warm", scope: "user", },);

    stub(null,);
    await api.removeAssetTag({ assetId: "a1", tag: "warm", scope: "global", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);
    expect(calls[0]?.options.body,).toEqual({ tag: "warm", scope: "global", },);
    expect(calls[0]?.url,).toContain("/api/v1/assets/a1/tags",);

    stub({ tag: { tag: "hot", scope: "user", }, },);
    await api.renameAssetTag({ assetId: "a1", oldTag: "warm", newTag: "hot", },);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.url,).toContain("/tags/rename",);
    expect(calls[0]?.options.body,).toEqual({ oldTag: "warm", newTag: "hot", scope: "user", },);

    stub(null,);
    await api.dismissTagProposition({ assetId: "a1", tag: "cozy", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);
    expect(calls[0]?.options.body,).toEqual({ tag: "cozy", },);
    expect(calls[0]?.url,).toContain("/tag-propositions",);
  });
});

describe("content-api face-anchor + matte", () => {
  it("reads face anchor and matte status, enqueues matte", async () => {
    stub({ x: 0.5, y: 0.25, source: "vision", },);
    expect(await api.getFaceAnchor({ assetId: "a1", },),).toEqual({
      ok: true,
      data: { x: 0.5, y: 0.25, source: "vision", },
    },);

    expect(calls[0]?.url,).toContain("/assets/a1/face-anchor",);

    stub({ status: "done", },);
    expect(await api.getMatteStatus({ assetId: "a1", },),).toEqual({ ok: true, data: { status: "done", }, },);

    stub({ status: "queued", },);
    await api.enqueueMatte({ assetId: "a1", },);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.url,).toContain("/assets/a1/matte",);
  });

  it("surfaces 503 face-anchor as status, not a throw", async () => {
    refused(503,);
    const result = await api.getFaceAnchor({ assetId: "a1", },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.status,).toBe(503,); }
  });
});

describe("content-api review", () => {
  it("queue + get + flag/approve/reject", async () => {
    stub({ reviews: [{ assetId: "a1", state: "flagged", },], },);
    stub([{ assetId: "a1", state: "flagged", },],);
    // Bare-array payload under the rows key fallback: queue rows come from a bare array.
    expect((await api.listReviewQueue({ state: "flagged", limit: 5, },)).ok,).toBe(true,);
    expect(calls[0]?.url,).toContain("/api/v1/admin/asset-reviews?state=flagged&limit=5",);

    stub({ assetId: "a1", state: "flagged", },);
    await api.getAssetReview({ assetId: "a1", },);
    expect(calls[0]?.url,).toContain("/assets/a1/review",);

    for (
      const [verb, fn,] of [["flag", api.flagAssetReview,], ["approve", api.approveAssetReview,], [
        "reject",
        api.rejectAssetReview,
      ],] as const
    ) {
      stub({ assetId: "a1", },);
      await fn({ assetId: "a1", reason: "spam", },);
      expect(calls[0]?.options.method,).toBe("POST",);
      expect(calls[0]?.url,).toContain(`/review/${verb}`,);
      expect(calls[0]?.options.body,).toEqual({ reason: "spam", },);
    }
  });
});

describe("content-api gif + rag", () => {
  it("searches gifs; 501 surfaces as status", async () => {
    stub({ results: [{ id: "g1", url: "https://x/g.gif", },], },);
    const ok = await api.searchGifs({ q: "cats & dogs", limit: 3, },);
    expect(ok.ok && ok.data[0]?.id,).toBe("g1",);
    expect(calls[0]?.url,).toContain("/gifs/search?q=cats%20%26%20dogs&limit=3",);

    refused(501,);
    const miss = await api.searchGifs({ q: "cats", },);
    expect(miss.ok,).toBe(false,);
    if (!miss.ok) { expect(miss.status,).toBe(501,); }
  });

  it("rag config/docs/get/delete/reindex/text-upload", async () => {
    stub({ enabled: true, },);
    await api.getRagConfig("tok",);
    expect(calls[0]?.url,).toContain("/rag/config",);
    expect(calls[0]?.options.auth,).toEqual({ sessionToken: "tok", },);

    stub({ documents: [{ id: "d1", title: "Notes", },], },);
    expect((await api.listRagDocuments({ chatId: "c1", },)).ok,).toBe(true,);
    expect(calls[0]?.url,).toContain("/rag/documents?chatId=c1",);

    stub({ id: "d1", title: "Notes", },);
    await api.getRagDocument({ id: "d1", },);
    expect(calls[0]?.url,).toContain("/rag/documents/d1",);

    stub({ deleted: true, },);
    await api.deleteRagDocument({ id: "d1", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);

    stub({ status: "queued", },);
    await api.reindexRagDocument({ id: "d1", },);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.url,).toContain("/rag/documents/d1/reindex",);

    stub({ id: "d2", status: "ingested", },);
    await api.uploadRagText({ chatId: "c1", text: "hello world", title: "T", },);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({
      worldId: undefined,
      chatId: "c1",
      text: "hello world",
      title: "T",
      sourceId: undefined,
    },);
  });
});

describe("content-api templates + personas + analytics", () => {
  it("template CRUD", async () => {
    stub({ templates: [{ id: "t1", name: "One", },], },);
    await api.listTemplates("tok",);
    expect(calls[0]?.url,).toContain("/templates",);

    stub({ id: "t1", name: "One", },);
    await api.getTemplate({ id: "t1", },);
    expect(calls[0]?.url,).toContain("/templates/t1",);
    stub({ id: "t2", },);
    await api.createTemplate({ body: { name: "Two", }, },);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ name: "Two", },);

    stub({ id: "t1", name: "Uno", },);
    await api.patchTemplate({ id: "t1", body: { name: "Uno", }, },);
    expect(calls[0]?.options.method,).toBe("PATCH",);

    stub({},);
    await api.deleteTemplate({ id: "t1", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);
  });

  it("listTemplates modality filter + applyTemplate", async () => {
    stub({ templates: [{ id: "w1", modality: "workflow", },], },);
    await api.listTemplates({ modality: "workflow", sessionToken: "tok", },);
    expect(calls[0]?.url,).toContain("/templates?modality=workflow",);
    stub({ body: "rendered", },);
    const applied = await api.applyTemplate({ id: "t 1", body: { context: {}, }, sessionToken: "tok", },);
    expect(applied,).toEqual({ ok: true, data: { body: "rendered", }, },);
    expect(calls[0]?.url,).toContain("/templates/t%201/apply",);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.options.body,).toEqual({ context: {}, },);
  });

  it("persona CRUD + analytics overview", async () => {
    stub({ personas: [{ id: "p1", name: "Ada", },], },);
    await api.listPersonas("tok",);
    expect(calls[0]?.url,).toContain("/personas",);

    stub({ id: "p1", name: "Ada", },);
    await api.getPersona({ id: "p1", },);
    expect(calls[0]?.url,).toContain("/personas/p1",);

    stub({ id: "p2", },);
    await api.createPersona({ body: { name: "Bo", }, },);
    expect(calls[0]?.options.method,).toBe("POST",);

    stub({ id: "p1", name: "Ada2", },);
    await api.patchPersona({ id: "p1", body: { name: "Ada2", }, },);
    expect(calls[0]?.options.method,).toBe("PATCH",);

    stub({},);
    await api.deletePersona({ id: "p1", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);

    stub({ chats: 3, messages: 42, },);
    expect(await api.getAnalyticsOverview("tok",),).toEqual({ ok: true, data: { chats: 3, messages: 42, }, },);
    expect(calls[0]?.url,).toContain("/analytics/overview",);
  });
});

describe("content-api proactive", () => {
  it("list/get/check/put/delete (never /send)", async () => {
    stub({ configs: [{ actorId: "ac1", enabled: true, },], },);
    await api.listProactiveConfigs({ chatId: "c1", },);
    expect(calls[0]?.url,).toContain("/proactive-messaging/configs?chatId=c1",);

    stub({ actorId: "ac1", enabled: true, },);
    await api.getProactiveConfig({ chatId: "c1", actorId: "ac1", },);
    expect(calls[0]?.url,).toContain("/proactive-messaging/config?chatId=c1&actorId=ac1",);

    stub({ shouldMessage: true, reason: "due", },);
    await api.checkProactive({ chatId: "c1", actorId: "ac1", },);
    expect(calls[0]?.url,).toContain("/proactive-messaging/check",);

    stub({ actorId: "ac1", enabled: false, },);
    await api.putProactiveConfig({ chatId: "c1", actorId: "ac1", body: { enabled: false, }, },);
    expect(calls[0]?.options.method,).toBe("PUT",);
    expect(calls[0]?.options.body,).toEqual({ enabled: false, },);

    stub({ deleted: true, },);
    await api.deleteProactiveConfig({ chatId: "c1", actorId: "ac1", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);
    expect(calls[0]?.url,).not.toContain("/send",);
  });
});

describe("content-api builder + blog", () => {
  it("chain CRUD, palette, validate, run create/status/poll", async () => {
    stub({ chains: [{ id: "ch1", name: "Main", },], },);
    await api.listBuilderChains("tok",);
    expect(calls[0]?.url,).toContain("/comfyui-builder/chains",);

    stub({ id: "ch1", name: "Main", },);
    await api.getBuilderChain({ id: "ch1", },);
    expect(calls[0]?.url,).toContain("/comfyui-builder/chains/ch1",);

    stub({ id: "ch2", },);
    await api.createBuilderChain({ body: { name: "Second", }, },);
    expect(calls[0]?.options.method,).toBe("POST",);

    stub({ id: "ch1", name: "Renamed", },);
    await api.patchBuilderChain({ id: "ch1", body: { name: "Renamed", }, },);
    expect(calls[0]?.options.method,).toBe("PATCH",);

    stub({},);
    await api.deleteBuilderChain({ id: "ch1", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);

    stub({ palette: [{ type: "KSampler", },], },);
    await api.getBuilderPalette("tok",);
    expect(calls[0]?.url,).toContain("/comfyui-builder/palette",);

    stub({ ok: false, issues: [{ kind: "no_sink", message: "no terminal sink", },], },);
    const validated = await api.validateBuilderGraph({ workflow: { "1": { class_type: "X", }, }, },);
    expect(validated.ok && validated.data.ok,).toBe(false,);
    expect(calls[0]?.options.method,).toBe("POST",);
    expect(calls[0]?.url,).toContain("/comfyui-builder/validate",);
    expect(calls[0]?.options.body,).toEqual({ workflow: { "1": { class_type: "X", }, }, },);

    stub({ jobId: "job-1", status: "queued", },);
    await api.createBuilderRun({ body: { chainId: "ch1", }, },);
    expect(calls[0]?.url,).toContain("/comfyui-builder/runs",);
    expect(calls[0]?.options.method,).toBe("POST",);

    stub({ jobId: "job-1", status: "running", },);
    await api.getBuilderRunStatus({ jobId: "job-1", },);
    expect(calls[0]?.url,).toContain("/comfyui-builder/runs/job-1",);

    stub({ status: "completed", },);
    sequence = [{ status: "running", }, { status: "completed", },];
    const polled = await api.pollBuilderRun({ jobId: "job-1", attempts: 5, sleep: () => Promise.resolve(), },);
    expect(polled.ok && polled.data.status,).toBe("completed",);
  });

  it("blog list/get/create/patch/delete", async () => {
    stub({ posts: [{ id: "b1", title: "Hello", },], },);
    await api.listBlogPosts("tok",);
    expect(calls[0]?.url,).toContain("/blog/posts",);

    stub({ id: "b1", title: "Hello", },);
    await api.getBlogPost({ id: "b1", },);
    expect(calls[0]?.url,).toContain("/blog/posts/b1",);

    stub({ id: "b2", },);
    await api.createBlogPost({ body: { title: "New", }, },);
    expect(calls[0]?.options.method,).toBe("POST",);

    stub({ id: "b1", title: "Edited", },);
    await api.patchBlogPost({ id: "b1", body: { title: "Edited", }, },);
    expect(calls[0]?.options.method,).toBe("PATCH",);

    stub({},);
    await api.deleteBlogPost({ id: "b1", },);
    expect(calls[0]?.options.method,).toBe("DELETE",);
  });

  it("sanitizes server refusal reasons", async () => {
    refused(500,);
    const result = await api.listBlogPosts("tok",);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toBe("server reason",); }
  });
});
