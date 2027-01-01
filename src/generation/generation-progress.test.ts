// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import {
  emitGenerationProgressToChat,
  mapGenerationProgress,
  publishGenerationProgress,
} from "./generation-progress";
import { getOrCreateBuffer, removeBuffer, } from "./stream-buffer";

const SAMPLE = { promptId: "prompt-1", value: 5, max: 20, node: "KSampler", };

describe("mapGenerationProgress", () => {
  test("maps value/max to a clamped percent and node to stage", () => {
    expect(mapGenerationProgress(SAMPLE,),).toEqual({
      type: "generation.progress",
      promptId: "prompt-1",
      percent: 25,
      stage: "KSampler",
    },);
  });

  test("clamps over/under-range values into 0..100", () => {
    expect(mapGenerationProgress({ ...SAMPLE, value: 99, },).percent,).toBe(100,);
    expect(mapGenerationProgress({ ...SAMPLE, value: -3, },).percent,).toBe(0,);
  });

  test("percent is null for zero/non-finite max or value, stage still flows", () => {
    expect(mapGenerationProgress({ ...SAMPLE, max: 0, },),).toMatchObject({ percent: null, stage: "KSampler", },);
    expect(mapGenerationProgress({ ...SAMPLE, max: Number.NaN, },).percent,).toBeNull();
    expect(mapGenerationProgress({ ...SAMPLE, value: Number.POSITIVE_INFINITY, },).percent,).toBeNull();
  });

  test("omits empty stage and carries job attribution when given", () => {
    const event = mapGenerationProgress(
      { promptId: "p2", value: 1, max: 2, node: "  ", },
      { jobId: "job-9", },
    );

    expect(event,).toEqual({
      type: "generation.progress",
      jobId: "job-9",
      promptId: "p2",
      percent: 50,
    },);
  });

  test("preview passes through only when usable; absent otherwise", () => {
    expect(
      mapGenerationProgress(SAMPLE, { preview: { assetRef: "/api/v1/assets/a1/raw", }, },).preview,
    ).toEqual({ assetRef: "/api/v1/assets/a1/raw", },);

    expect(
      mapGenerationProgress(SAMPLE, { preview: { dataUrl: "data:image/png;base64,iVBORw0KGgo=", }, },).preview,
    ).toEqual({ dataUrl: "data:image/png;base64,iVBORw0KGgo=", },);

    expect(mapGenerationProgress(SAMPLE,).preview,).toBeUndefined();
    expect(
      mapGenerationProgress(SAMPLE, { preview: { dataUrl: "https://evil.example/x.png", }, },).preview,
    ).toBeUndefined();

    expect(
      mapGenerationProgress(SAMPLE, { preview: { assetRef: "", }, },).preview,
    ).toBeUndefined();
  });
});

describe("generation.progress emission", () => {
  let chatId = "";

  afterEach(() => {
    if (chatId) { removeBuffer(chatId,); }
    chatId = "";
  },);

  test("publish appends a generation.progress JSON frame to the buffer", () => {
    chatId = `progress-test-${randomUUID()}`;
    const buffer = getOrCreateBuffer(chatId,);
    const event = publishGenerationProgress(buffer, SAMPLE, { jobId: "job-1", },);
    expect(event.percent,).toBe(25,);
    const frames = buffer.replay(0,);
    expect(frames.length,).toBe(1,);
    expect(frames[0]!.type,).toBe("generation.progress",);
    expect(JSON.parse(frames[0]!.html,),).toMatchObject({
      type: "generation.progress",
      jobId: "job-1",
      promptId: "prompt-1",
      percent: 25,
      stage: "KSampler",
    },);
  });

  test("emit to chat is a no-op without a subscribed buffer, lands with one", () => {
    chatId = `progress-test-${randomUUID()}`;
    expect(emitGenerationProgressToChat(chatId, SAMPLE,),).toBeNull();
    const buffer = getOrCreateBuffer(chatId,);
    const event = emitGenerationProgressToChat(chatId, SAMPLE, { jobId: "job-2", },);
    expect(event?.jobId,).toBe("job-2",);
    expect(buffer.replay(0,).length,).toBe(1,);
  });
});
