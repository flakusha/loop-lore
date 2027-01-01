// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 480

// src/integrations/loop-lore-facade/ops/intercom-messaging.ts — the correlation
// id envelope around outbound ACP fan-out (TASK-harness-inter-agent-messaging-lanes).
//
// Fail-closed by construction: lateral subagent↔subagent is always refused, a
// delegated child cannot spawn another child, and a reply only reaches an
// envelope owned by the SERVER-DERIVED principal. Envelopes are process-local;
// no DB, no migration, no caller-supplied principal, no credential echo.

import { type Static, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import { t, } from "elysia";
import type { Kysely, } from "kysely";
import { chatPolicy, } from "../../../api-governance/rate-limiting/policies";
import type { Config, } from "../../../config/schema";
import { PeerWorkloadClass, } from "../../../db/enums";
import type { DB, } from "../../../db/schema";
import { publicOriginOf, } from "../../../federation/gossip";
import { peerAssignmentKey, } from "../../../federation/peer-router";
import { type PeerWorkAttempt, runPeerWorkload, } from "../../../federation/peer-work-client";
import type { PeerWorkRunRequest, } from "../../../federation/peer-work-wire";
import { type AcpFanout, createAcpFanout, } from "../../harness/acp-fanout";
import { type FacadeRegistry, } from "../registry";
import type { FacadeContext, FacadeOp, FacadeResult, } from "../types";
import {
  INTERCOM_OPS,
  INTERCOM_SAFE_NAME,
  type IntercomCancelPayload,
  type IntercomSendKind,
  type IntercomSendPayload,
} from "./intercom-types";
import { badBodyResult, callerIdentity, } from "./shared";

/** Shared registration deps — same shape HandlerOpts carries. */
export interface IntercomMessagingFacadeDeps {
  /** Unused by the envelope, accepted so callers pass the same deps object. */
  database?: Kysely<DB>;
  /** Unused by the envelope, accepted so callers pass the same deps object. */
  config?: Config;
  /** Injected fan-out; tests pass a fake, production uses the boot runtime. */
  fanout?: AcpFanout;
  /** Injected peer-work client; production uses the shipped federation helper. */
  peerWork?: IntercomPeerWork;
}

/** Admission caps; the in-flight cap is global to one fan-out instance. */
export interface IntercomMessagingCaps {
  /** Maximum simultaneous ACP prompts when using the production fan-out. */
  readonly maxInFlight: number;
  /** Bound on remembered correlation envelopes (fail closed when full). */
  readonly maxEnvelopes: number;
}

/** Production caps. */
export const DEFAULT_INTERCOM_MESSAGING_CAPS: IntercomMessagingCaps = {
  maxInFlight: 4,
  maxEnvelopes: 256,
};

/** Peer work never runs longer than this, whatever the caller asks for. */
export const INTERCOM_PEER_TIMEOUT_MS = 10_000;

/** Peer-work args intercom may supply: no caller origin, credential or transcript. */
export interface IntercomPeerWorkOptions {
  readonly callerOrigin: string;
  readonly peer: { readonly origin: string };
  readonly request: PeerWorkRunRequest;
  readonly bearer: string | null;
  readonly timeoutMs: number;
}

/** Injectable in tests; production resolves to the shipped federation client. */
export type IntercomPeerWork = (options: IntercomPeerWorkOptions,) => Promise<PeerWorkAttempt>;

/** One process-local request/response envelope. */
interface IntercomEnvelope {
  readonly correlationId: string;
  readonly owner: string;
  readonly kind: IntercomSendKind;
  readonly to: string;
  readonly createdAt: string;
  status: "in_flight" | "replied" | "cancelled";
}

/** Mutable process-local state; one instance per registration (tests isolate). */
interface IntercomState {
  readonly envelopes: Map<string, IntercomEnvelope>;
  /** Children spawned by this registration — a child may never spawn again. */
  readonly childHandles: Set<string>;
}

/** Accepted-send result: a reply summary plus the shared envelope identifiers. */
export interface IntercomSendAcceptedPayload extends IntercomSendPayload {
  readonly status: "sent";
  readonly profile: string;
  readonly response: { text: string; stopReason: string };
}

/** Reply acceptance — no agent data is echoed back to a different principal. */
export interface IntercomReplyAcceptedPayload extends IntercomSendPayload {
  readonly status: "replied";
}

/** Accepted peer send — deliberately carries no peer answer text. */
export interface IntercomPeerSendAcceptedPayload extends IntercomSendPayload {
  readonly status: "sent";
}

/** A single lazy process fan-out: one global in-flight semaphore in production. */
let defaultFanout: AcpFanout | null = null;

/** @returns the boot-runtime-backed fan-out (peer-work when config is bound). */
function productionFanout(caps: IntercomMessagingCaps, deps: IntercomMessagingFacadeDeps,): AcpFanout {
  defaultFanout ??= createAcpFanout(
    undefined,
    { maxInFlight: caps.maxInFlight, },
    deps.config === undefined ? undefined : { callerOrigin: publicOriginOf(deps.config.server,), },
  );

  return defaultFanout;
}

const SAFE_PATTERN = INTERCOM_SAFE_NAME.source;
const CorrelationId = t.String({ minLength: 1, maxLength: 64, pattern: SAFE_PATTERN, },);
const SafeName = t.String({ minLength: 1, maxLength: 64, pattern: SAFE_PATTERN, },);

/** Object-shaped for MCP tools/list; the handler re-checks each strict path. */
export const IntercomSendBody = t.Object({
  correlationId: CorrelationId,
  kind: t.Union([
    t.Literal("main_to_subagent",),
    t.Literal("subagent_to_main",),
    t.Literal("subagent_to_subagent",),
    t.Literal("main_to_main",),
  ],),
  prompt: t.String({ minLength: 1, maxLength: 16_384, },),
  /** ACP profile name OR (for main_to_main) the peer's canonical origin. */
  target: t.Optional(t.String({ minLength: 1, maxLength: 256, },),),
  profile: t.Optional(SafeName,),
  model: t.Optional(SafeName,),
  chatId: t.Optional(SafeName,),
  actorId: t.Optional(SafeName,),
},);

/** `intercom.cancel` body. */
export const IntercomCancelBody = t.Object({ correlationId: CorrelationId, },);

/** Typed 403 for a denied direction or a foreign envelope. */
function denied(error: string, message: string,): FacadeResult {
  return { ok: false, status: 403, json: { error, message, }, };
}

/**
 * Validate a peer origin at the trust boundary: canonical http(s) origin only,
 * no credentials, path, query or fragment. The peer-work client supplies the
 * `/api/peer-work/run` path itself.
 * @param raw - caller-supplied target
 * @returns the canonical origin, or null when unsafe
 */
function peerOriginOf(raw: string | undefined,): string | null {
  if (raw === undefined || raw.length > 256) { return null; }
  let parsed: URL;
  try {
    parsed = new URL(raw,);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") { return null; }
  if (parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "") { return null; }
  const origin = parsed.origin;
  return origin === raw ? origin : null;
}

/**
 * Handle `intercom.send`.
 * @param opts - body, server-derived principal, deps, caps, state
 * @returns the typed envelope outcome
 */
async function handleSend(opts: {
  ctx: FacadeContext;
  body: Static<typeof IntercomSendBody>;
  deps: IntercomMessagingFacadeDeps;
  caps: IntercomMessagingCaps;
  state: IntercomState;
},): Promise<FacadeResult> {
  const { ctx, body, deps, caps, state, } = opts;
  const { userId, } = callerIdentity(ctx,);
  if (body.kind === "subagent_to_subagent") {
    return denied("lateral_messaging_denied", "subagent-to-subagent messaging is not allowed",);
  }

  const existing = state.envelopes.get(body.correlationId,);
  if (body.kind === "subagent_to_main") {
    // A reply can only land on an envelope THIS principal created. A missing
    // or foreign envelope is indistinguishable to the caller (fail closed).
    if (!existing || existing.owner !== userId || existing.kind !== "main_to_subagent") {
      return denied("envelope_not_owned", "no owned envelope for this correlation id",);
    }

    existing.status = "replied";
    const payload: IntercomReplyAcceptedPayload = {
      op: INTERCOM_OPS.send,
      correlationId: body.correlationId,
      kind: body.kind,
      from: userId,
      to: existing.to,
      accepted: true,
      status: "replied",
    };

    return { ok: true, status: 200, json: payload, };
  }

  if (body.kind === "main_to_main") {
    const origin = peerOriginOf(body.target,);
    if (
      origin === null || body.profile === undefined || !INTERCOM_SAFE_NAME.test(body.profile,) ||
      body.model === undefined || !INTERCOM_SAFE_NAME.test(body.model,) ||
      ctx.config.server === undefined
    ) {
      return badBodyResult(INTERCOM_OPS.send,);
    }

    // Same depth rule as nested spawn: a named child may not originate peer work.
    const handle = body.actorId ?? body.target;
    if (handle !== undefined && state.childHandles.has(handle,)) {
      return {
        ok: false,
        status: 400,
        json: { error: "depth_exceeded", message: "a delegated child may not message another main", },
      };
    }

    if (existing !== undefined) {
      return {
        ok: false,
        status: 409,
        json: { error: "correlation_id_in_use", message: "correlation id already in use", },
      };
    }

    if (state.envelopes.size >= caps.maxEnvelopes) {
      return {
        ok: false,
        status: 429,
        json: { error: "envelope_cap_exceeded", message: "intercom envelope cap reached", },
      };
    }

    const envelope: IntercomEnvelope = {
      correlationId: body.correlationId,
      owner: userId,
      kind: body.kind,
      to: origin,
      createdAt: new Date().toISOString(),
      status: "in_flight",
    };

    state.envelopes.set(body.correlationId, envelope,);
    const request: PeerWorkRunRequest = {
      workloadClass: PeerWorkloadClass.Chat,
      assignmentKey: peerAssignmentKey({
        affinityKey: body.correlationId,
        workloadClass: PeerWorkloadClass.Chat,
        peerOrigin: origin,
      },),
      provider: body.profile,
      model: body.model,
      messages: [{ role: "user", content: body.prompt, },],
    };

    const attempt = await (deps.peerWork ?? runPeerWorkload)({
      callerOrigin: publicOriginOf(ctx.config.server,),
      peer: { origin, },
      request,
      bearer: null,
      timeoutMs: INTERCOM_PEER_TIMEOUT_MS,
    },);

    if (!attempt.ok) {
      state.envelopes.delete(body.correlationId,);
      // Peer error bodies are untrusted: never relay their text or credentials.
      return {
        ok: false,
        status: 502,
        json: { error: "peer_work_failed", message: "peer workload was not accepted", },
      };
    }

    // One-shot send: no ACP turn to cancel, so release the in-flight slot.
    envelope.status = "replied";
    const payload: IntercomPeerSendAcceptedPayload = {
      op: INTERCOM_OPS.send,
      correlationId: body.correlationId,
      kind: body.kind,
      from: userId,
      to: origin,
      accepted: true,
      status: "sent",
    };

    return { ok: true, status: 201, json: payload, };
  }

  // The only remaining direction is main_to_subagent. A named child handle
  // proves delegation depth > 1 — refuse before any fan-out happens.
  const handle = body.actorId ?? body.target;
  if (handle !== undefined && state.childHandles.has(handle,)) {
    return {
      ok: false,
      status: 400,
      json: { error: "depth_exceeded", message: "a delegated child may not spawn a further subagent", },
    };
  }

  // A correlation id belongs to its first envelope; never overwrite another
  // principal's entry (the denial reveals nothing about the existing owner).
  if (existing !== undefined) {
    return {
      ok: false,
      status: 409,
      json: { error: "correlation_id_in_use", message: "correlation id already in use", },
    };
  }

  const profile = body.profile ?? body.target;
  if (profile === undefined || !INTERCOM_SAFE_NAME.test(profile,)) {
    return badBodyResult(INTERCOM_OPS.send,);
  }

  if (state.envelopes.size >= caps.maxEnvelopes) {
    return {
      ok: false,
      status: 429,
      json: { error: "envelope_cap_exceeded", message: "intercom envelope cap reached", },
    };
  }

  const envelope: IntercomEnvelope = {
    correlationId: body.correlationId,
    owner: userId,
    kind: body.kind,
    to: profile,
    createdAt: new Date().toISOString(),
    status: "in_flight",
  };

  state.envelopes.set(body.correlationId, envelope,);
  if (handle !== undefined) { state.childHandles.add(handle,); }

  const fanout = deps.fanout ?? productionFanout(caps, deps,);
  const sent = await fanout.send({
    correlationId: body.correlationId,
    profile,
    prompt: body.prompt,
  },);

  if (!sent.ok) {
    state.envelopes.delete(body.correlationId,);
    return { ok: false, status: sent.status, json: { error: sent.error, message: sent.message, }, };
  }

  const payload: IntercomSendAcceptedPayload = {
    op: INTERCOM_OPS.send,
    correlationId: body.correlationId,
    kind: body.kind,
    from: userId,
    to: profile,
    profile,
    accepted: true,
    status: "sent",
    response: { text: sent.text, stopReason: sent.stopReason, },
  };

  return { ok: true, status: 201, json: payload, };
}

/** Handle `intercom.cancel` — the principal check is inside, never caller-supplied. */
async function handleCancel(opts: {
  body: Static<typeof IntercomCancelBody>;
  deps: IntercomMessagingFacadeDeps;
  state: IntercomState;
  userId: string;
},): Promise<FacadeResult> {
  const { body, deps, state, userId, } = opts;
  const envelope = state.envelopes.get(body.correlationId,);
  if (!envelope || envelope.owner !== userId) {
    return denied("envelope_not_owned", "no owned envelope for this correlation id",);
  }

  // A one-shot peer send is already replied, not an in-flight ACP turn.
  const cancelled = envelope.status === "in_flight" &&
    await (deps.fanout ?? productionFanout(DEFAULT_INTERCOM_MESSAGING_CAPS, deps,)).cancel(body.correlationId,);

  if (cancelled) { envelope.status = "cancelled"; }
  const payload: IntercomCancelPayload = {
    op: INTERCOM_OPS.cancel,
    correlationId: body.correlationId,
    cancelled,
  };

  return {
    ok: cancelled,
    status: cancelled ? 200 : 409,
    json: cancelled ? payload : { ...payload, error: "not_in_flight", message: "no in-flight turn to cancel", },
  };
}

/**
 * Register both intercom messaging ops on a facade registry.
 * @param registry - the facade op registry
 * @param deps - shared deps plus an optional injected fan-out
 * @param caps - process caps; tests pin them
 * @throws Error when the registry rejects an op
 */
export function registerIntercomMessagingOps(
  registry: FacadeRegistry,
  deps: IntercomMessagingFacadeDeps = {},
  caps: IntercomMessagingCaps = DEFAULT_INTERCOM_MESSAGING_CAPS,
): void {
  const state: IntercomState = { envelopes: new Map(), childHandles: new Set(), };

  const sendOp: FacadeOp = {
    name: INTERCOM_OPS.send,
    domain: "delegation",
    summary: "Send a correlation-id intercom message; replies only reach the owning principal",
    description: "main_to_subagent fans one prompt out over the outbound ACP runtime; " +
      "main_to_main sends one prompt to a peer over the shipped federation peer-work client; " +
      "subagent_to_main replies only to an envelope owned by the calling principal; " +
      "subagent_to_subagent and nested child spawns are always refused.",
    scope: "chat-write",
    ratePolicy: chatPolicy,
    bodySchema: IntercomSendBody,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, },
    handler: async (ctx: FacadeContext, body: unknown,): Promise<FacadeResult> => {
      if (!Value.Check(IntercomSendBody, body,)) { return badBodyResult(INTERCOM_OPS.send,); }
      return handleSend({
        ctx,
        body: body as Static<typeof IntercomSendBody>,
        deps,
        caps,
        state,
      },);
    },
  };

  const cancelOp: FacadeOp = {
    name: INTERCOM_OPS.cancel,
    domain: "delegation",
    summary: "Cancel an in-flight intercom ACP turn by correlation id",
    description: "Only the principal that created the envelope may cancel it; " +
      "the ACP session/cancel path releases the global in-flight cap.",
    scope: "chat-write",
    ratePolicy: chatPolicy,
    bodySchema: IntercomCancelBody,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, },
    handler: async (ctx: FacadeContext, body: unknown,): Promise<FacadeResult> => {
      if (!Value.Check(IntercomCancelBody, body,)) { return badBodyResult(INTERCOM_OPS.cancel,); }
      const { userId, } = callerIdentity(ctx,);
      return handleCancel({
        body: body as Static<typeof IntercomCancelBody>,
        deps,
        state,
        userId,
      },);
    },
  };

  for (const op of [sendOp, cancelOp,]) {
    const registered = registry.register(op,);
    if (!registered.ok) { throw new Error(registered.message,); }
  }
}
