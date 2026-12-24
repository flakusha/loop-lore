// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser WHIP publish client (RFC 9725 basics, Phase-1 consumer).
 *
 * Not mounted in any view yet and not registered in the bundle — Phase-1
 * wires the import (alpine-init is integrator-owned). `publishToWhip` creates
 * an offer, POSTs it as `application/sdp` to the WHIP endpoint built by
 * `buildWhipUrl`, and applies the SDP answer from the response body. Joining
 * media stays an explicit user gesture owned by the caller (this helper
 * never calls getUserMedia; the caller passes the stream in).
 */
import { buildWhipUrl, } from "../../remote-media/mediamtx";

/** Pure request shaping for the WHIP offer POST — unit-testable without a PC. */
export function shapeWhipOfferRequest(opts: {
  whipBase: string;
  streamKey: string;
  sdp: string;
},): { url: string; init: RequestInit } | null {
  const url = buildWhipUrl(opts.whipBase, opts.streamKey,);
  if (url === null) {
    return null;
  }

  return {
    url,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/sdp", },
      body: opts.sdp,
    },
  };
}

export interface WhipPublishHandle {
  /** Close the peer connection; stops the published tracks only on request. */
  stop: (opts?: { stopTracks?: boolean },) => void;
}

/**
 * Publish `stream` to MediaMTX over WHIP. Throws on an invalid base/key, a
 * non-OK offer response, or an empty SDP answer — never silently no-ops.
 */
export async function publishToWhip(opts: {
  whipBase: string;
  streamKey: string;
  stream: MediaStream;
  fetchFn?: typeof fetch;
  pcFactory?: () => RTCPeerConnection;
},): Promise<WhipPublishHandle> {
  const makePc = opts.pcFactory ?? ((): RTCPeerConnection => new RTCPeerConnection());
  const pc = makePc();
  try {
    for (const track of opts.stream.getTracks()) {
      pc.addTrack(track, opts.stream,);
    }

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer,);
    const localSdp = pc.localDescription?.sdp;
    if (!localSdp) {
      throw new Error("WHIP publish: peer connection produced no local SDP",);
    }

    const shaped = shapeWhipOfferRequest({
      whipBase: opts.whipBase,
      streamKey: opts.streamKey,
      sdp: localSdp,
    },);

    if (shaped === null) {
      throw new Error("WHIP publish: invalid WHIP base or stream key",);
    }

    const fetchFn = opts.fetchFn ?? globalThis.fetch.bind(globalThis,);
    const res = await fetchFn(shaped.url, shaped.init,);
    if (!res.ok) {
      throw new Error(`WHIP publish: offer rejected (${res.status})`,);
    }

    const answerSdp = (await res.text()).trim();
    if (answerSdp === "") {
      throw new Error("WHIP publish: empty SDP answer",);
    }

    await pc.setRemoteDescription({ type: "answer", sdp: answerSdp, },);
  } catch (err) {
    pc.close();
    throw err;
  }

  return {
    stop(stopOpts?: { stopTracks?: boolean },) {
      pc.close();
      // Default keeps caller-owned tracks alive (the same stream may feed the
      // mesh room); pass stopTracks to tear the capture down with the publish.
      if (stopOpts?.stopTracks) {
        for (const track of opts.stream.getTracks()) {
          track.stop();
        }
      }
    },
  };
}
