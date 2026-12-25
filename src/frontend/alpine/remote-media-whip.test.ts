// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for WHIP request shaping and `publishToWhip` with a fake PC/fetch.
 */
import { describe, expect, it, test, } from "bun:test";
import { publishToWhip, shapeWhipOfferRequest, } from "./remote-media-whip";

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

function fakePublishHarness(
  fetchImpl: (url: string, init?: RequestInit,) => Promise<Response>,
  localSdp: string | null = "v=offer",
) {
  const track = {
    stop: () => {
      track.stopped = true;
    },
    stopped: false,
  };

  const stream = { getTracks: () => [track,], };
  const pc = {
    closed: false,
    added: 0,
    remote: null as unknown,
    localDescription: localSdp ? { sdp: localSdp, } : null,
    addTrack() {
      pc.added += 1;
    },
    async createOffer() {
      return { type: "offer", sdp: "v=offer", };
    },
    async setLocalDescription() {},
    async setRemoteDescription(desc: unknown,) {
      pc.remote = desc;
    },
    close() {
      pc.closed = true;
    },
  };

  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchFn = (async (url: string, init?: RequestInit,) => {
    calls.push({ url, init, },);
    return fetchImpl(url, init,);
  }) as unknown as typeof fetch;

  return {
    track,
    stream: stream as unknown as MediaStream,
    pc,
    calls,
    fetchFn,
    pcFactory: (() => pc) as unknown as () => RTCPeerConnection,
  };
}

describe("publishToWhip", () => {
  test("publishes, applies the answer, and stopTracks is opt-in", async () => {
    const h = fakePublishHarness(async () => new Response(" v=answer ", { status: 201, },));
    const handle = await publishToWhip({
      whipBase: "https://mtx.example/whip",
      streamKey: "cam-1",
      stream: h.stream,
      fetchFn: h.fetchFn,
      pcFactory: h.pcFactory,
    },);

    expect(h.pc.added,).toBe(1,);
    expect(h.pc.remote,).toEqual({ type: "answer", sdp: "v=answer", },);
    expect(h.calls[0]?.url,).toBe("https://mtx.example/whip/cam-1",);
    handle.stop();
    expect(h.pc.closed,).toBe(true,);
    expect(h.track.stopped,).toBe(false,);
    handle.stop({ stopTracks: true, },);
    expect(h.track.stopped,).toBe(true,);
  });

  test("throws and closes the PC when the offer is rejected", async () => {
    const h = fakePublishHarness(async () => new Response("no", { status: 403, },));
    await expect(
      publishToWhip({
        whipBase: "https://mtx.example/whip",
        streamKey: "cam-1",
        stream: h.stream,
        fetchFn: h.fetchFn,
        pcFactory: h.pcFactory,
      },),
    ).rejects.toThrow("offer rejected (403)",);

    expect(h.pc.closed,).toBe(true,);
  });

  test("throws on an empty SDP answer", async () => {
    const h = fakePublishHarness(async () => new Response("  ", { status: 201, },));
    await expect(
      publishToWhip({
        whipBase: "https://mtx.example/whip",
        streamKey: "cam-1",
        stream: h.stream,
        fetchFn: h.fetchFn,
        pcFactory: h.pcFactory,
      },),
    ).rejects.toThrow("empty SDP answer",);
  });

  test("throws on an invalid WHIP base before fetching", async () => {
    const h = fakePublishHarness(async () => new Response("v=answer", { status: 201, },));
    await expect(
      publishToWhip({
        whipBase: "https://user:pass@mtx.example/whip",
        streamKey: "cam-1",
        stream: h.stream,
        fetchFn: h.fetchFn,
        pcFactory: h.pcFactory,
      },),
    ).rejects.toThrow("invalid WHIP base",);

    expect(h.calls.length,).toBe(0,);
  });

  test("throws when the PC produces no local SDP", async () => {
    const h = fakePublishHarness(async () => new Response("v=answer", { status: 201, },), null,);
    await expect(
      publishToWhip({
        whipBase: "https://mtx.example/whip",
        streamKey: "cam-1",
        stream: h.stream,
        fetchFn: h.fetchFn,
        pcFactory: h.pcFactory,
      },),
    ).rejects.toThrow("no local SDP",);

    expect(h.pc.closed,).toBe(true,);
  });
});
