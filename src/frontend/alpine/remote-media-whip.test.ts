// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the pure WHIP request shaping only — `publishToWhip` itself is
 * browser-only (RTCPeerConnection) and is covered by typecheck, not here.
 */
import { describe, expect, it, } from "bun:test";
import { shapeWhipOfferRequest, } from "./remote-media-whip";

describe("shapeWhipOfferRequest", () => {
  it("shapes a POST application/sdp to the single-slash WHIP URL", () => {
    const shaped = shapeWhipOfferRequest({
      whipBase: "https://mtx.example/whip/",
      streamKey: "cam-1",
      sdp: "v=0\r\n",
    },);

    expect(shaped?.url,).toBe("https://mtx.example/whip/cam-1",);
    expect(shaped?.init.method,).toBe("POST",);
    expect(shaped?.init.headers,).toEqual({ "Content-Type": "application/sdp", },);
    expect(shaped?.init.body,).toBe("v=0\r\n",);
  });

  it("rejects credentialed bases and invalid stream keys", () => {
    expect(shapeWhipOfferRequest({
      whipBase: "https://user:pass@mtx.example/whip",
      streamKey: "cam-1",
      sdp: "v=0",
    },),).toBeNull();

    expect(shapeWhipOfferRequest({
      whipBase: "https://mtx.example/whip",
      streamKey: "a/b",
      sdp: "v=0",
    },),).toBeNull();
  });
});
