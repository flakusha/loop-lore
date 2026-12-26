// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { remoteMediaRoomFactory, } from "./remote-media-room";

const G = globalThis as unknown as Record<string, unknown>;
const saved = {
  fetch: G.fetch,
  WebSocket: G.WebSocket,
  RTCPeerConnection: G.RTCPeerConnection,
  MediaStream: G.MediaStream,
  navigator: G.navigator,
  location: G.location,
};

class FakeTrack {
  enabled = true;
  stopped = false;
  id: string;
  constructor(id: string,) {
    this.id = id;
  }
  stop() {
    this.stopped = true;
  }
}

class FakeMediaStream {
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[] = [],) {
    this.tracks = tracks;
  }
  getTracks() {
    return this.tracks;
  }
  getAudioTracks() {
    return this.tracks.filter((t,) => t.id.startsWith("audio",));
  }
  getVideoTracks() {
    return this.tracks.filter((t,) => t.id.startsWith("video",));
  }
  addTrack(track: FakeTrack,) {
    this.tracks.push(track,);
  }
}

class FakePC {
  ontrack: ((ev: { track?: FakeTrack },) => void) | null = null;
  onicecandidate: ((ev: { candidate: { toJSON: () => unknown } | null },) => void) | null = null;
  closed = false;
  added = 0;
  remote: unknown = null;
  candidate: unknown = null;
  addTrack() {
    this.added++;
  }
  async createOffer() {
    return { type: "offer", sdp: "v=offer", };
  }
  async createAnswer() {
    return { type: "answer", sdp: "v=answer", };
  }
  async setLocalDescription() {}
  async setRemoteDescription(desc: unknown,) {
    this.remote = desc;
  }
  async addIceCandidate(candidate: unknown,) {
    this.candidate = candidate;
    if (candidate === "bad") {
      throw new Error("bad candidate",);
    }
  }
  close() {
    this.closed = true;
  }
}

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onmessage: ((ev: { data: string },) => void) | null = null;
  constructor(url: string,) {
    this.url = url;
    FakeWebSocket.instances.push(this,);
  }
  send(data: string,) {
    this.sent.push(data,);
  }
  close() {
    this.closed = true;
  }
}

function installGlobals(opts: { iceStatus?: number; denyMedia?: boolean } = {},) {
  FakeWebSocket.instances = [];
  const audioTrack = new FakeTrack("audio-1",);
  const videoTrack = new FakeTrack("video-1",);
  const localStream = new FakeMediaStream([audioTrack, videoTrack,],);
  G.fetch = async () =>
    new Response(
      JSON.stringify({
        iceServers: [{ urls: "stun:example", },],
        maxParticipants: 4,
        recording: "on",
        consentAllParty: true,
      },),
      { status: opts.iceStatus ?? 200, headers: { "content-type": "application/json", }, },
    );

  G.WebSocket = FakeWebSocket;
  G.RTCPeerConnection = FakePC;
  G.MediaStream = FakeMediaStream;
  G.navigator = {
    mediaDevices: {
      getUserMedia: async () => {
        if (opts.denyMedia) {
          throw new Error("denied",);
        }

        return localStream;
      },
    },
  };

  G.location = { protocol: "http:", host: "localhost.test", };
  return { audioTrack, videoTrack, localStream, };
}

beforeEach(() => {
  installGlobals();
},);

afterEach(() => {
  G.fetch = saved.fetch;
  G.WebSocket = saved.WebSocket;
  G.RTCPeerConnection = saved.RTCPeerConnection;
  G.MediaStream = saved.MediaStream;
  G.navigator = saved.navigator;
  G.location = saved.location;
},);

describe("remoteMediaRoomFactory", () => {
  test("starts idle and unjoined, initRoom binds the room id", () => {
    const room = remoteMediaRoomFactory();
    expect(room.joined,).toBe(false,);
    expect(room.peers,).toEqual([],);
    expect(room.error,).toBe("",);
    room.initRoom("chat-1",);
    expect(room._roomId,).toBe("chat-1",);
    room.leaveRoom();
    expect(room.joined,).toBe(false,);
  });

  test("initRoom falls back to the element dataset", () => {
    const room = remoteMediaRoomFactory();
    room.$el = { dataset: { roomId: "chat-9", }, } as unknown as HTMLElement;
    room.initRoom();
    expect(room._roomId,).toBe("chat-9",);
  });

  test("joinRoom surfaces disabled (404) and generic ICE failures without a WS", async () => {
    installGlobals({ iceStatus: 404, },);
    const room = remoteMediaRoomFactory();
    room.initRoom("chat-1",);
    await room.joinRoom();
    expect(room.error,).toBe("Remote media is disabled on this instance.",);
    expect(FakeWebSocket.instances.length,).toBe(0,);

    installGlobals({ iceStatus: 500, },);
    const room2 = remoteMediaRoomFactory();
    room2.initRoom("chat-1",);
    await room2.joinRoom();
    expect(room2.error,).toBe("Could not load ICE config.",);
  });

  test("joinRoom surfaces denied microphone/camera access", async () => {
    installGlobals({ denyMedia: true, },);
    const room = remoteMediaRoomFactory();
    room.initRoom("chat-1",);
    await room.joinRoom();
    expect(room.error,).toBe("Microphone/camera access denied.",);
    expect(FakeWebSocket.instances.length,).toBe(0,);
  });

  test("joinRoom connects, signals peers, and toggles local media", async () => {
    const { audioTrack, videoTrack, } = installGlobals();
    const room = remoteMediaRoomFactory();
    room.initRoom("chat-1",);
    await room.joinRoom();
    expect(room._recording,).toBe("on",);
    expect(room._consentAllParty,).toBe(true,);
    expect(room.consentToggleVisible(),).toBe(true,);

    const ws = FakeWebSocket.instances[0]!;
    expect(ws.url,).toContain("/api/v1/remote-media/room?roomId=chat-1",);
    ws.onerror?.();
    expect(room.error,).toBe("Signaling connection failed.",);
    ws.onopen?.();
    expect(room.joined,).toBe(true,);

    ws.onmessage?.({ data: "not-json", },);
    ws.onmessage?.({ data: JSON.stringify({ type: "peers", self: "me", peers: [{ peerId: "p2", },], },), },);
    await Promise.resolve();
    await Promise.resolve();
    expect(room._selfId,).toBe("me",);
    expect(room.peers.length,).toBe(1,);
    const peer = room.peers[0]!;
    expect(peer.pc,).toBeInstanceOf(FakePC,);
    const fakePc = peer.pc as unknown as FakePC;
    expect(fakePc.added,).toBeGreaterThan(0,);

    fakePc.ontrack?.({ track: new FakeTrack("remote-1",), },);
    expect(peer.stream.getTracks().length,).toBeGreaterThan(0,);
    fakePc.onicecandidate?.({ candidate: { toJSON: () => ({ candidate: "c1", }), }, },);
    fakePc.onicecandidate?.({ candidate: null, },);

    ws.onmessage?.({ data: JSON.stringify({ type: "offer", from: "p2", sdp: "v=remote-offer", },), },);
    await Promise.resolve();
    await Promise.resolve();
    expect(fakePc.remote,).toEqual({ type: "offer", sdp: "v=remote-offer", },);
    ws.onmessage?.({ data: JSON.stringify({ type: "ice", from: "p2", candidate: { candidate: "x", }, },), },);
    await Promise.resolve();
    ws.onmessage?.({ data: JSON.stringify({ type: "answer", from: "p2", sdp: "v=remote-answer", },), },);
    await Promise.resolve();
    expect(fakePc.remote,).toEqual({ type: "answer", sdp: "v=remote-answer", },);
    ws.onmessage?.({ data: JSON.stringify({ type: "ice", from: "p2", candidate: "bad", },), },);
    await Promise.resolve();

    ws.onmessage?.({ data: JSON.stringify({ type: "consent", peerId: "other", granted: true, },), },);
    expect(room.consented,).toBe(false,);
    ws.onmessage?.({ data: JSON.stringify({ type: "consent", peerId: "me", granted: true, },), },);
    expect(room.consented,).toBe(true,);
    ws.onmessage?.({ data: JSON.stringify({ type: "recording-state", allowed: true, },), },);
    expect(room.recordingAllowed,).toBe(true,);
    ws.onmessage?.({ data: JSON.stringify({ type: "error", message: "boom", },), },);
    expect(room.error,).toBe("boom",);
    ws.onmessage?.({ data: JSON.stringify({ type: "mystery", },), },);
    ws.onmessage?.({ data: JSON.stringify({ type: "peer-left", peerId: "p2", },), },);
    expect(room.peers.length,).toBe(0,);
    expect(fakePc.closed,).toBe(true,);

    room.toggleMic();
    expect(room.micOn,).toBe(false,);
    expect(audioTrack.enabled,).toBe(false,);
    room.toggleMic();
    expect(room.micOn,).toBe(true,);
    expect(audioTrack.enabled,).toBe(true,);
    room.toggleCam();
    expect(room.camOn,).toBe(false,);
    expect(videoTrack.enabled,).toBe(false,);
    room.toggleConsent();
    expect(room.consented,).toBe(false,);
    room.requestRecording();
    expect(ws.sent.length,).toBeGreaterThan(0,);

    room.leaveRoom();
    expect(room.joined,).toBe(false,);
    expect(room.consented,).toBe(false,);
    expect(room.recordingAllowed,).toBe(false,);
    expect(audioTrack.stopped,).toBe(true,);
  });

  test("an unexpected socket drop tears the session down like leaveRoom", async () => {
    const { audioTrack, videoTrack, } = installGlobals();
    const room = remoteMediaRoomFactory();
    room.initRoom("chat-1",);
    await room.joinRoom();
    const ws = FakeWebSocket.instances[0]!;
    room.toggleMic();
    room.toggleCam();
    expect(room.micOn,).toBe(false,);
    expect(room.camOn,).toBe(false,);

    ws.onclose?.();
    expect(room.joined,).toBe(false,);
    expect(room._ws,).toBe(null,);
    expect(room.micOn,).toBe(true,);
    expect(room.camOn,).toBe(true,);
    expect(audioTrack.stopped,).toBe(true,);
    expect(videoTrack.stopped,).toBe(true,);
    expect(room.error,).toBe("Signaling connection closed.",);
  });

  test("an intentional leave does not fire the socket-drop teardown", async () => {
    const room = remoteMediaRoomFactory();
    room.initRoom("chat-1",);
    await room.joinRoom();
    const ws = FakeWebSocket.instances[0]!;
    room.leaveRoom();
    expect(room.joined,).toBe(false,);
    expect(room.error,).toBe("",);

    // close() was called by leaveRoom; a late onclose must be ignored.
    ws.onclose?.();
    expect(room.joined,).toBe(false,);
    expect(room.error,).toBe("",);
  });

  test("consentToggleVisible is false without recording or all-party consent", async () => {
    G.fetch = async () => new Response(JSON.stringify({ iceServers: [], maxParticipants: 2, },), { status: 200, },);
    const room = remoteMediaRoomFactory();
    room.initRoom("chat-1",);
    await room.joinRoom();
    expect(room.consentToggleVisible(),).toBe(false,);
    room.leaveRoom();
  });
});
