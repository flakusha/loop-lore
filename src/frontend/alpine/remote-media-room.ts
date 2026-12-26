// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Phase-0 mesh room component (P0-i spike): globalThis.remoteMediaRoom
 * (repo convention, cf. game-canvas — NOT Alpine.data).
 *
 * Native RTCPeerConnection mesh — one PC per remote peer, signaling over the
 * gated WS endpoint, ICE servers from the gated ICE endpoint. FAILS CLOSED:
 * if the ICE endpoint is 404 (mesh disabled) the component shows an error
 * and never falls back to a public STUN.
 *
 * Integrator mount (NOT wired here — no template/composition edits in this
 * lane): add the bundle import beside the other alpine entries, then in the
 * chat template:
 *   <div x-data="remoteMediaRoom()" data-room-id="<chatId>" x-init="initRoom()">
 *     <button @click="joinRoom" x-show="!joined">Join voice/video</button>
 *     <button @click="leaveRoom" x-show="joined">Leave</button>
 *     <button @click="toggleMic" x-show="joined" x-text="micOn ? 'Mute mic' : 'Unmute mic'"></button>
 *     <button @click="toggleCam" x-show="joined" x-text="camOn ? 'Cam off' : 'Cam on'"></button>
 *     <button @click="toggleConsent" x-show="joined && consentToggleVisible()" x-text="consented ? t('chats.mediaConsentGranted') : t('chats.mediaConsentToggle')"></button>
 *     <button @click="requestRecording" x-show="joined && recordingAllowed" x-text="t('chats.mediaRecordStart')"></button>
 *     <span x-show="joined && recordingAllowed"><span aria-hidden="true" style="color:red">●</span> <span x-text="t('chats.mediaRecording')"></span></span>
 *     <p x-show="error" x-text="error"></p>
 *     <video x-ref="localVideo" autoplay muted playsinline></video>
 *     <template x-for="peer in peers" :key="peer.peerId">
 *       <video autoplay playsinline :srcObject.prop="peer.stream"></video>
 *     </template>
 *   </div>
 * (data-room-id="<chatId>" on the wrapper; x-init reads it.)
 */
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { safeFetch, } from "../../utils/safe-fetch";

interface RemotePeer {
  peerId: string;
  pc: RTCPeerConnection;
  stream: MediaStream;
}

interface IceConfigResponse {
  iceServers: RTCIceServer[];
  maxParticipants: number;
  recording?: string;
  consentAllParty?: boolean;
  mediamtx?: { whipBase?: string; whepBase?: string };
}

export function remoteMediaRoomFactory() {
  return {
    joined: false,
    micOn: true,
    camOn: true,
    consented: false,
    recordingAllowed: false,
    error: "",
    peers: [] as RemotePeer[],
    $el: undefined as unknown as HTMLElement,
    $refs: {} as Record<string, unknown>,
    _roomId: "",
    _ws: null as WebSocket | null,
    _localStream: null as MediaStream | null,
    _iceServers: [] as RTCIceServer[],
    _recording: "",
    _consentAllParty: false,
    _selfId: "",

    /** */
    initRoom(roomId?: string,) {
      this._roomId = roomId ?? (this.$el?.dataset.roomId || "");
    },

    /** */
    _send(msg: unknown,) {
      const text = safeJsonStringify(msg,);
      if (text.ok) {
        try {
          this._ws?.send(text.value,);
        } catch {
          // Socket already gone; local cleanup/close handling follows.
        }
      }
    },

    /** */
    async joinRoom() {
      this.error = "";
      const res = await safeFetch<IceConfigResponse>("/api/v1/remote-media/ice",);
      if (!res.ok) {
        this.error = res.status === 404
          ? "Remote media is disabled on this instance."
          : "Could not load ICE config.";

        return;
      }

      this._iceServers = res.data.iceServers;
      this._recording = res.data.recording ?? "";
      this._consentAllParty = res.data.consentAllParty ?? false;
      try {
        this._localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true, },);
      } catch {
        this.error = "Microphone/camera access denied.";
        return;
      }

      const localVideo = this.$refs.localVideo as HTMLVideoElement | undefined;
      if (localVideo) { localVideo.srcObject = this._localStream; }
      const proto = location.protocol === "https:" ? "wss:" : "ws:";
      const ws = new WebSocket(
        `${proto}//${location.host}/api/v1/remote-media/room?roomId=${encodeURIComponent(this._roomId,)}`,
      );

      this._ws = ws;
      ws.onopen = () => {
        this.joined = true;
      };

      ws.onerror = () => {
        this.error = "Signaling connection failed.";
      };

      ws.onmessage = (ev: MessageEvent,) => {
        const parsed = safeJsonParse<Record<string, unknown>>(String(ev.data,),);
        if (parsed.ok) { void this._onSignal(parsed.value,); }
      };

      // An unexpected socket drop must tear the session down like leaveRoom
      // (capture off, peers closed) or the UI stays stuck on "joined" with a
      // live mic/cam. Intentional leaves null _ws before close(), so the
      // identity check keeps this handler out of their way.
      ws.onclose = () => {
        if (this._ws !== ws) { return; }
        this._ws = null;
        this._leaveLocalMedia();
        this.error = "Signaling connection closed.";
      };
    },

    /** Stop local capture and peer connections without touching signaling. */
    _leaveLocalMedia() {
      for (const peer of this.peers) { peer.pc.close(); }
      this.peers = [];
      this._localStream?.getTracks().forEach((t,) => t.stop());
      this._localStream = null;
      this.joined = false;
      this.consented = false;
      this.recordingAllowed = false;
      // Session toggles must not leak into the next capture: a fresh
      // getUserMedia stream starts with enabled tracks.
      this.micOn = true;
      this.camOn = true;
      this._selfId = "";
    },

    /** */
    leaveRoom() {
      this._send({ type: "leave", },);
      const ws = this._ws;
      this._ws = null;
      ws?.close();
      this._leaveLocalMedia();
    },

    /** Consent toggle shows when all-party consent is required or recording is enabled. */
    consentToggleVisible() {
      return this._consentAllParty || (this._recording !== "" && this._recording !== "off");
    },

    /** */
    toggleConsent() {
      this.consented = !this.consented;
      this._send({ type: "consent", granted: this.consented, },);
    },

    /** Ask the server to start recording; server replies error/recording-state. */
    requestRecording() {
      this._send({ type: "record-start", },);
    },

    /** */
    toggleMic() {
      this.micOn = !this.micOn;
      this._localStream?.getAudioTracks().forEach((t,) => {
        t.enabled = this.micOn;
      },);
    },

    /** */
    toggleCam() {
      this.camOn = !this.camOn;
      this._localStream?.getVideoTracks().forEach((t,) => {
        t.enabled = this.camOn;
      },);
    },

    /** */
    _peer(peerId: string,): RemotePeer {
      const existing = this.peers.find((p,) => p.peerId === peerId);
      if (existing) { return existing; }
      const pc = new RTCPeerConnection({ iceServers: this._iceServers, },);
      const peer: RemotePeer = { peerId, pc, stream: new MediaStream(), };
      pc.ontrack = (ev,) => {
        if (ev.track?.id) { peer.stream.addTrack(ev.track,); }
      };

      pc.onicecandidate = (ev,) => {
        if (ev.candidate) {
          this._send({ type: "ice", to: peerId, candidate: ev.candidate.toJSON(), },);
        }
      };

      this._localStream?.getTracks().forEach((t,) => pc.addTrack(t, this._localStream as MediaStream,));
      this.peers = [...this.peers, peer,];
      return peer;
    },

    /** */
    async _onSignal(msg: Record<string, unknown>,) {
      const type = msg.type;
      if (type === "consent") {
        if (String(msg.peerId,) === this._selfId) { this.consented = msg.granted === true; }
        return;
      }

      if (type === "recording-state") {
        this.recordingAllowed = msg.allowed === true;
        return;
      }

      if (type === "error") {
        this.error = String(msg.message ?? "",);
        return;
      }

      if (type === "peers") {
        this._selfId = String(msg.self ?? "",);
        for (const m of msg.peers as Array<{ peerId: string }>) {
          const peer = this._peer(m.peerId,);
          const offer = await peer.pc.createOffer();
          await peer.pc.setLocalDescription(offer,);
          this._send({ type: "offer", to: m.peerId, sdp: offer.sdp, },);
        }

        return;
      }

      if (type === "peer-left") {
        const peerId = String(msg.peerId,);
        this.peers.find((p,) => p.peerId === peerId)?.pc.close();
        this.peers = this.peers.filter((p,) => p.peerId !== peerId);
        return;
      }

      const from = String(msg.from ?? "",);
      if (!from) { return; }
      const peer = this._peer(from,);
      if (type === "offer") {
        await peer.pc.setRemoteDescription({ type: "offer", sdp: String(msg.sdp,), },);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer,);
        this._send({ type: "answer", to: from, sdp: answer.sdp, },);
      } else if (type === "answer") {
        await peer.pc.setRemoteDescription({ type: "answer", sdp: String(msg.sdp,), },);
      } else if (type === "ice") {
        await peer.pc.addIceCandidate(msg.candidate as RTCIceCandidateInit,).catch(() => undefined);
      }
    },
  };
}

(globalThis as unknown as Record<string, unknown>).remoteMediaRoom = remoteMediaRoomFactory;
