// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the client-side face-anchor fallback: server response
 * classification and server-first / browser-fallback orchestration with
 * stubbed detectors (no network, no browser).
 */
import { describe, expect, test, } from "bun:test";
import { detectFaceAnchor, type FaceDetectorLike, getBrowserFaceDetector, serverFaceResult, } from "./face-detect";

const image = {} as CanvasImageSource;

function browserDetector(
  faces: { x: number; y: number; width: number; height: number }[] | Error,
  calls?: number[],
): FaceDetectorLike {
  return {
    detect: () => {
      if (calls) { calls.push(1,); }
      if (faces instanceof Error) { return Promise.reject(faces,); }
      return Promise.resolve(faces.map((b,) => ({ boundingBox: b, })),);
    },
  };
}

describe("serverFaceResult", () => {
  test("classifies 200 with a clamped point", () => {
    expect(serverFaceResult(200, { x: 0.25, y: 1.4, },),).toEqual({ status: "ok", point: { x: 0.25, y: 1, }, },);
  });

  test("classifies 503 as unavailable", () => {
    expect(serverFaceResult(503, { unavailable: true, error: "No model", },),).toEqual({ status: "unavailable", },);
  });

  test("classifies 422 as no-face", () => {
    expect(serverFaceResult(422, { unavailable: true, },),).toEqual({ status: "no-face", },);
  });

  test("classifies other statuses and malformed bodies as failed", () => {
    expect(serverFaceResult(500, null,),).toEqual({ status: "failed", },);
    expect(serverFaceResult(200, null,),).toEqual({ status: "failed", },);
    expect(serverFaceResult(200, { x: "0.2", y: 0.3, },),).toEqual({ status: "failed", },);
    expect(serverFaceResult(200, { x: Number.NaN, y: 0.3, },),).toEqual({ status: "failed", },);
  });
});

describe("detectFaceAnchor", () => {
  test("prefers the server suggestion", async () => {
    const browserCalls: number[] = [];
    const result = await detectFaceAnchor({
      assetId: "a1",
      image,
      width: 200,
      height: 100,
      server: () => Promise.resolve({ status: "ok", point: { x: 0.1, y: 0.2, }, },),
      browser: browserDetector([{ x: 0, y: 0, width: 10, height: 10, },], browserCalls,),
    },);

    expect(result,).toEqual({ point: { x: 0.1, y: 0.2, }, source: "server", },);
    expect(browserCalls,).toEqual([],);
  });

  test("falls back to the browser detector on 503", async () => {
    const result = await detectFaceAnchor({
      assetId: "a1",
      image,
      width: 200,
      height: 100,
      server: () => Promise.resolve({ status: "unavailable", },),
      browser: browserDetector([{ x: 80, y: 30, width: 40, height: 20, },],),
    },);

    expect(result,).toEqual({ point: { x: 0.5, y: 0.4, }, source: "browser", },);
  });

  test("stays unavailable when the browser has no detector", async () => {
    const result = await detectFaceAnchor({
      assetId: "a1",
      image,
      width: 200,
      height: 100,
      server: () => Promise.resolve({ status: "unavailable", },),
      browser: null,
    },);

    expect(result,).toBeNull();
  });

  test("returns null when the browser detector finds no face or throws", async () => {
    const base = {
      assetId: "a1",
      image,
      width: 200,
      height: 100,
      server: () => Promise.resolve({ status: "unavailable" as const, },),
    };

    expect(await detectFaceAnchor({ ...base, browser: browserDetector([],), },),).toBeNull();
    expect(await detectFaceAnchor({ ...base, browser: browserDetector(new Error("boom",),), },),).toBeNull();
  });

  test("does not fall back when the server reported no face or failed", async () => {
    const browserCalls: number[] = [];
    const browser = browserDetector([{ x: 0, y: 0, width: 10, height: 10, },], browserCalls,);
    const common = { assetId: "a1", image, width: 200, height: 100, browser, };

    expect(await detectFaceAnchor({ ...common, server: () => Promise.resolve({ status: "no-face", },), },),).toBeNull();
    expect(await detectFaceAnchor({ ...common, server: () => Promise.resolve({ status: "failed", },), },),).toBeNull();
    expect(browserCalls,).toEqual([],);
  });
});

describe("getBrowserFaceDetector", () => {
  test("returns null when FaceDetector is not exposed", () => {
    expect(getBrowserFaceDetector(),).toBeNull();
  });

  test("constructs the native detector when exposed", () => {
    const saved = Object.getOwnPropertyDescriptor(globalThis, "FaceDetector",);
    try {
      Object.defineProperty(globalThis, "FaceDetector", {
        configurable: true,
        value: class {
          opts: unknown;
          constructor(opts?: unknown,) {
            this.opts = opts;
          }
          detect(): Promise<[]> {
            return Promise.resolve([],);
          }
        },
      },);

      expect(getBrowserFaceDetector(),).not.toBeNull();
    } finally {
      if (saved) { Object.defineProperty(globalThis, "FaceDetector", saved,); }
      else { delete (globalThis as { FaceDetector?: unknown }).FaceDetector; }
    }
  });
});
