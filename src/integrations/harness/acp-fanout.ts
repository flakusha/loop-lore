// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/integrations/harness/acp-fanout.ts — outbound ACP fan-out for the
// intercom messaging envelope (TASK-harness-inter-agent-messaging-lanes).
//
// Thin helper over the SHIPPED outbound runtime: the profile's one adapter
// connection comes from `runtime.registry.ensureProbed/connection`, and the
// cancel path is the adapter's `session/cancel`. No new protocol, no new
// dependency, no file writes. The runtime provider is injected so tests never
// spawn a child process or talk to a live provider.

import { PeerWorkloadClass, } from "../../db/enums";
import { type PeerWorkTransport, runPeerWorkload, } from "../../federation/peer-work-client";
import type { PeerWorkRunRequest, } from "../../federation/peer-work-wire";
import type { HarnessAcpAdapter, } from "./adapter-types";
import { getHarnessRuntime, type HarnessRuntime, } from "./runtime";

/** Admission caps for fan-out sends. */
export interface AcpFanoutCaps {
  /** Maximum simultaneous outbound prompts across ALL profiles. */
  readonly maxInFlight: number;
}

/** Production default — a knob only if an operator asks for one. */
export const DEFAULT_ACP_FANOUT_CAPS: AcpFanoutCaps = { maxInFlight: 4, };

/** One outbound prompt. */
export interface AcpFanoutSendRequest {
  /** Caller's correlation id; one in-flight send per id. */
  readonly correlationId: string;
  /** Configured harness profile name (one connection/session per profile). */
  readonly profile: string;
  /** Prompt text to send. */
  readonly prompt: string;
}

/** Typed outcome; only the safe turn summary crosses the facade boundary. */
export type AcpFanoutSendResult =
  | { ok: true; status: number; text: string; stopReason: string }
  | { ok: false; status: number; error: string; message: string };

/** The registry surface the fan-out needs; `ProfileRegistry` satisfies it. */
export interface AcpFanoutRegistry {
  /** Connect/probe a profile once; connections are memoized per profile. */
  ensureProbed(profile: string,): Promise<unknown>;
  /** The one live adapter for a probed profile, when it is healthy. */
  connection(profile: string,): HarnessAcpAdapter | undefined;
}

/** Runtime seam — production passes `getHarnessRuntime`, tests a fake. */
export type AcpRuntimeProvider = () => Pick<HarnessRuntime, "acp" | "registry"> | null;

/** One main-to-main workload over the SHIPPED peer-work wire. */
export interface PeerFanoutSendRequest {
  readonly correlationId: string;
  /** Canonical peer origin (validated at the facade trust boundary). */
  readonly origin: string;
  /** Provider name the peer resolves in its own registry. */
  readonly provider: string;
  /** Model id the peer resolves locally. */
  readonly model: string;
  readonly prompt: string;
}

/** Peer-side knobs bound at construction, never caller-supplied. */
export interface AcpPeerOptions {
  /** This instance's own origin — the receiver authorizes it. */
  readonly callerOrigin: string;
  /** Shared credential, when the peer needs one. Null without DB access. */
  readonly bearer?: string | null;
  /** Injectable HTTP seam; tests assert the peer path without a socket. */
  readonly transport?: PeerWorkTransport;
  readonly timeoutMs?: number;
}

/** The fan-out handle used by the messaging op. */
export interface AcpFanout {
  /** Send one prompt; refuses when the global cap is full or the id is live. */
  send(request: AcpFanoutSendRequest,): Promise<AcpFanoutSendResult>;
  /** Send one peer workload via `runPeerWorkload` (same global cap). */
  sendPeer(request: PeerFanoutSendRequest,): Promise<AcpFanoutSendResult>;
  /** Cancel the in-flight turn named by a correlation id (ACP or peer). */
  cancel(correlationId: string,): Promise<boolean>;
  /** Current global in-flight count (caps never leak across a turn). */
  readonly inFlight: number;
}

/**
 * Compose a fan-out over an injected runtime provider.
 * @param provider - the shipped runtime getter (production) or a test fake
 * @param caps - the global cap; tests pin it
 * @param peer - peer-work knobs; absent fails main-to-main closed
 * @returns the fan-out handle
 */
export function createAcpFanout(
  provider: AcpRuntimeProvider = getHarnessRuntime,
  caps: AcpFanoutCaps = DEFAULT_ACP_FANOUT_CAPS,
  peer?: AcpPeerOptions,
): AcpFanout {
  type Active =
    | { kind: "acp"; adapter: HarnessAcpAdapter; cancelled: boolean }
    | { kind: "peer"; controller: AbortController; cancelled: boolean };
  const active = new Map<string, Active>();
  // One memoized adapter per profile (see ProfileRegistry): two concurrent
  // prompt() calls on the same adapter clobber each other's transcript and
  // cancel state, so a profile is single-slot while a send is in flight.
  const busyProfiles = new Set<string>();

  return {
    get inFlight(): number {
      return active.size;
    },

    async send(request: AcpFanoutSendRequest,): Promise<AcpFanoutSendResult> {
      if (active.size >= caps.maxInFlight) {
        return { ok: false, status: 429, error: "fanout_cap_exceeded", message: "global ACP fan-out cap reached", };
      }

      if (active.has(request.correlationId,)) {
        return { ok: false, status: 409, error: "correlation_in_flight", message: "correlation id already in flight", };
      }

      const runtime = provider();
      if (runtime === null) {
        return { ok: false, status: 503, error: "acp_unavailable", message: "harness ACP runtime is disabled", };
      }

      if (!runtime.acp.profiles.some((p,) => p.name === request.profile)) {
        return { ok: false, status: 404, error: "profile_not_found", message: "harness profile not configured", };
      }

      if (busyProfiles.has(request.profile,)) {
        return {
          ok: false,
          status: 409,
          error: "profile_in_flight",
          message: "a send to this profile is already active",
        };
      }

      busyProfiles.add(request.profile,);
      try {
        try {
          await runtime.registry.ensureProbed(request.profile,);
        } catch {
          return {
            ok: false,
            status: 503,
            error: "profile_unavailable",
            message: "harness profile probe failed",
          };
        }

        const adapter = runtime.registry.connection(request.profile,);
        if (!adapter) {
          return {
            ok: false,
            status: 503,
            error: "profile_unavailable",
            message: "harness profile has no live session",
          };
        }

        // The cap and correlation checks above ran before the probe await, so
        // concurrent sends all passed them: re-check synchronously with the
        // reservation, or N sends blow past the cap and a duplicate id
        // overwrites (and then frees) another send's entry.
        if (active.size >= caps.maxInFlight) {
          return { ok: false, status: 429, error: "fanout_cap_exceeded", message: "global ACP fan-out cap reached", };
        }

        if (active.has(request.correlationId,)) {
          return {
            ok: false,
            status: 409,
            error: "correlation_in_flight",
            message: "correlation id already in flight",
          };
        }

        const entry: Active = { kind: "acp", adapter, cancelled: false, };
        active.set(request.correlationId, entry,);
        try {
          const result = await adapter.prompt(request.prompt,);
          // Never forward the transcript: tool results can carry credentials.
          if (entry.cancelled) {
            return { ok: false, status: 409, error: "cancelled", message: "ACP fan-out cancelled", };
          }

          return { ok: true, status: 200, text: result.text, stopReason: result.stopReason, };
        } catch (error: unknown) {
          if (entry.cancelled) {
            return { ok: false, status: 409, error: "cancelled", message: "ACP fan-out cancelled", };
          }

          return {
            ok: false,
            status: 502,
            error: error instanceof Error ? error.name : "prompt_failed",
            message: "ACP fan-out prompt failed",
          };
        } finally {
          active.delete(request.correlationId,);
        }
      } finally {
        busyProfiles.delete(request.profile,);
      }
    },

    async sendPeer(request: PeerFanoutSendRequest,): Promise<AcpFanoutSendResult> {
      if (active.size >= caps.maxInFlight) {
        return { ok: false, status: 429, error: "fanout_cap_exceeded", message: "global ACP fan-out cap reached", };
      }

      if (active.has(request.correlationId,)) {
        return { ok: false, status: 409, error: "correlation_in_flight", message: "correlation id already in flight", };
      }

      if (!peer) {
        return { ok: false, status: 503, error: "peer_unavailable", message: "peer-work origin is not configured", };
      }

      const controller = new AbortController();
      const entry: Active = { kind: "peer", controller, cancelled: false, };
      active.set(request.correlationId, entry,);
      try {
        // The wire request is the federation module's own minimized shape;
        // no new protocol and no chat/user/session ids cross the boundary.
        const request2: PeerWorkRunRequest = {
          workloadClass: PeerWorkloadClass.Chat,
          assignmentKey: request.correlationId,
          provider: request.provider,
          model: request.model,
          messages: [{ role: "user", content: request.prompt, },],
        };

        const attempt = await runPeerWorkload({
          callerOrigin: peer.callerOrigin,
          peer: { origin: request.origin, },
          request: request2,
          bearer: peer.bearer ?? null,
          signal: controller.signal,
          ...(peer.transport === undefined ? {} : { transport: peer.transport, }),
          ...(peer.timeoutMs === undefined ? {} : { timeoutMs: peer.timeoutMs, }),
        },);

        if (entry.cancelled) {
          return { ok: false, status: 409, error: "cancelled", message: "peer workload cancelled", };
        }

        if (!attempt.ok) {
          return {
            ok: false,
            status: attempt.failure.status >= 400 ? attempt.failure.status : 502,
            error: attempt.failure.code,
            message: "peer workload failed",
          };
        }

        return { ok: true, status: 200, text: attempt.response.content, stopReason: attempt.response.finishReason, };
      } catch (error: unknown) {
        if (entry.cancelled) {
          return { ok: false, status: 409, error: "cancelled", message: "peer workload cancelled", };
        }

        return {
          ok: false,
          status: 502,
          error: error instanceof Error ? error.name : "peer_failed",
          message: "peer workload failed",
        };
      } finally {
        active.delete(request.correlationId,);
      }
    },

    async cancel(correlationId: string,): Promise<boolean> {
      const entry = active.get(correlationId,);
      if (!entry) { return false; }
      entry.cancelled = true;
      if (entry.kind === "peer") {
        entry.controller.abort();
        return true;
      }

      try {
        await entry.adapter.cancel();
        return true;
      } catch {
        // The cap is released by send's finally either way; the cancel path
        // still reports the ask was accepted so callers do not retry blindly.
        return true;
      }
    },
  };
}
