// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/v1/generation/openscad - one synchronous OpenSCAD parametric
 * prop job on the configured honkbox instance. The typed box/cylinder body
 * is validated against the live probe before submit; on success the verified
 * STL lands as a linked `model/stl` asset. No raw SCAD, argv or path is
 * accepted, and there is no local fallback: a capability that is off is 501.
 */

import type { Kysely, } from "kysely";
import type { AssetLinkInput, } from "../assets/service/types";
import { loadConfig, } from "../config/load";
import { getDatabase, } from "../db/index";
import type { DB, } from "../db/schema";
import {
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
} from "../integrations/honkbox/artifacts";
import {
  getHonkboxCapabilities,
  type HonkboxProbeResult,
  isHonkboxExternalToolAvailable,
  isHonkboxFeatureEnabled,
} from "../integrations/honkbox/capabilities";
import { resolveHonkboxEndpoint, } from "../integrations/honkbox/endpoint";
import {
  HonkboxOpenScadConflictError,
  type OpenScadJobRequest,
  submitHonkboxOpenScadJob,
  validateHonkboxOpenScadRequest,
} from "../integrations/honkbox/openscad";
import {
  HonkboxOpenScadManifestError,
  ingestHonkboxOpenScadJobResult,
} from "../integrations/honkbox/openscad-ingest";
import {
  HonkboxAuthError,
  HonkboxCapabilityUnavailableError,
  HonkboxScopeError,
  openHonkboxEventStream,
} from "../integrations/honkbox/provider";
import { honkboxCustomProviderConfig, } from "../integrations/honkbox/provider-config";
import { chatPausedResponse, isChatPaused, } from "./chat-pause";
import { isGenerationHeld, } from "./global-hold";
import { requireObjectBody, resolveGenerationChat, } from "./route-guards";

/** Closed top-level field table; unknown keys (scad/path/argv) are 400. */
const OPENSCAD_GEN_BODY_KEYS: Readonly<Record<string, true>> = {
  manifest: true,
  prop: true,
  engine: true,
  output: true,
  timeout_secs: true,
  chatId: true,
  messageId: true,
  idempotencyKey: true,
};

/** Capability keys the OpenSCAD submit/collect flow needs. */
const REQUIRED_FEATURES = ["jobs", "openscad", "events", "artifactDelivery",] as const;

/** Typed OpenSCAD prop-job fields plus the chat/message links the asset takes. */
interface OpenScadGenBody {
  readonly manifest?: unknown;
  readonly prop?: unknown;
  readonly engine?: unknown;
  readonly output?: unknown;
  readonly timeout_secs?: unknown;
  readonly chatId?: string;
  readonly messageId?: string;
  readonly idempotencyKey?: unknown;
}

/**
 * @param body - typed OpenSCAD job fields plus optional chat/message link targets
 * @param database - Kysely handle (defaults to the process DB)
 * @param userId - authenticated caller (required)
 * @param userRole - caller role for chat access checks
 * @returns the persisted model asset, or a status-coded refusal
 */
export async function handleOpenScadGeneration(
  body: unknown,
  database?: Kysely<DB>,
  userId?: string,
  userRole?: string | null,
): Promise<Response> {
  if (!userId) {
    return Response.json({ error: "Authentication required", status: 401, }, { status: 401, },);
  }

  const badBody = requireObjectBody(body,);
  if (badBody) { return badBody; }
  const req = body as OpenScadGenBody;

  const db = database ?? getDatabase();
  const resolvedChatId = await resolveGenerationChat(db, req, userId, userRole,);
  if (resolvedChatId instanceof Response) { return resolvedChatId; }

  const unknown = Object.keys(req,).filter((key,) => !Object.hasOwn(OPENSCAD_GEN_BODY_KEYS, key,));
  if (unknown.length > 0) {
    return Response.json(
      { error: `Unknown OpenSCAD field(s): ${unknown.join(", ",)}`, status: 400, },
      { status: 400, },
    );
  }

  if (
    req.idempotencyKey !== undefined &&
    (typeof req.idempotencyKey !== "string" ||
      req.idempotencyKey.length === 0 ||
      req.idempotencyKey.length > 128)
  ) {
    return Response.json(
      { error: "idempotencyKey must be a 1..128 character string", status: 400, },
      { status: 400, },
    );
  }

  // Global hold after chat/message-linkage authorization so a paused system
  // never masks its 403/404 refusals; before backend work.
  if (await isGenerationHeld(db,)) {
    return Response.json({ error: "Generation is paused by the operator - try again later", status: 409, }, {
      status: 409,
    },);
  }

  // Per-chat pause hold after chat auth (no pause oracle) and before backend work.
  if (resolvedChatId && await isChatPaused(db, resolvedChatId,)) { return chatPausedResponse(); }

  const config = loadConfig();
  const endpoint = await resolveHonkboxEndpoint({ config, database: db, },);
  if (!endpoint) {
    return Response.json(
      {
        error: "No honkbox OpenSCAD backend available: configure the honkbox provider.",
        status: 501,
      },
      { status: 501, },
    );
  }

  const probe = await getHonkboxCapabilities({
    baseUrl: endpoint.baseUrl,
    ...(endpoint.apiKey ? { apiKey: endpoint.apiKey, } : {}),
  },);

  const capabilityError = openscadCapabilityError(probe,);
  if (capabilityError) {
    return Response.json({ error: capabilityError, status: 501, }, { status: 501, },);
  }

  const candidate: Record<string, unknown> = {
    manifest: req.manifest,
    prop: req.prop,
    engine: req.engine,
    output: req.output,
    ...(req.timeout_secs === undefined ? {} : { timeout_secs: req.timeout_secs, }),
  };

  const validated = validateHonkboxOpenScadRequest(probe, candidate,);
  if (!validated.ok) {
    return Response.json({ error: validated.error, status: 400, }, { status: 400, },);
  }

  const links: AssetLinkInput[] = [
    ...(req.messageId
      ? [{ entityType: "message" as const, entityId: req.messageId, label: "generated", },]
      : []),
    ...(resolvedChatId
      ? [{ entityType: "chat" as const, entityId: resolvedChatId, label: "generated", },]
      : []),
  ];

  const dispatchOpts = {
    config: honkboxCustomProviderConfig({ ...endpoint, model: "default", },),
    probe,
  };

  const submitted = await routeCall(() =>
    submitHonkboxOpenScadJob(
      dispatchOpts,
      validated.request as OpenScadJobRequest,
      req.idempotencyKey === undefined ? {} : { idempotencyKey: req.idempotencyKey as string, },
    )
  );

  if (submitted instanceof Response) { return submitted; }

  const ingested = await routeCall(async () => {
    const events = await openHonkboxEventStream(dispatchOpts,);
    return await ingestHonkboxOpenScadJobResult(
      {
        baseUrl: endpoint.baseUrl,
        ...(endpoint.apiKey ? { apiKey: endpoint.apiKey, } : {}),
        probe,
        events,
        jobId: submitted.job_id,
        database: db,
        uploadDir: config.assets.uploadDir,
        ownerId: userId,
        links,
      },
      submitted,
      validated.request,
    );
  },);

  if (ingested instanceof Response) { return ingested; }

  if (!ingested.ok) {
    const status = ingested.outcome.reason === "cancelled" ? 409 : 502;
    return Response.json({ error: ingested.outcome.detail, status, }, { status, },);
  }

  const { asset, artifactId, sizeBytes, } = ingested.outcome;
  return Response.json({
    data: {
      id: asset.id,
      url: `/api/v1/assets/${asset.id}/raw`,
      filename: asset.filename,
      mimeType: asset.mime_type,
      artifactId,
      sizeBytes,
    },
  },);
}

/**
 * Capability refusal reason, before any request-shape validation or submit I/O.
 * @param probe - live or cached capabilities result
 * @returns the named reason, or undefined when the live contract can serve jobs
 */
function openscadCapabilityError(probe: HonkboxProbeResult,): string | undefined {
  if (!probe.ok || !probe.supported) {
    return "honkbox OpenSCAD capabilities are unavailable or unsupported";
  }

  for (const key of REQUIRED_FEATURES) {
    if (!isHonkboxFeatureEnabled(probe, key,)) {
      return `honkbox capability "${key}" is not available`;
    }
  }

  if (!probe.capabilities.storage.dataDirPresent) {
    return "honkbox storage.data_dir_present is false";
  }

  if (!isHonkboxExternalToolAvailable(probe, "openscad", "parametric_mesh",)) {
    return "honkbox OpenSCAD parametric_mesh tool is not available";
  }

  if (!probe.capabilities.openscadLimits) {
    return "honkbox did not advertise openscad_limits";
  }

  const tool = probe.capabilities.externalTools?.tools.find((entry,) =>
    entry.id === "openscad" && entry.available && entry.capabilities.includes("parametric_mesh",)
  );

  if (!tool?.version) {
    return "honkbox OpenSCAD tool did not advertise its exact version";
  }

  return undefined;
}

/** Map a thrown error to its status-coded refusal without leaking the api key. */
function openscadErrorResponse(error: unknown,): Response {
  if (error instanceof HonkboxAuthError) {
    return Response.json({ error: error.message, status: 401, }, { status: 401, },);
  }

  if (error instanceof HonkboxScopeError) {
    return Response.json({ error: error.message, status: 403, }, { status: 403, },);
  }

  if (error instanceof HonkboxOpenScadConflictError) {
    return Response.json({ error: error.message, status: 409, }, { status: 409, },);
  }

  if (error instanceof HonkboxArtifactDeliveryUnavailableError) {
    return Response.json({ error: error.message, status: 501, }, { status: 501, },);
  }

  // The preflight capability gate above owns every 501; the client maps
  // non-401/403/409 upstream submit/stream failures (including transport) to
  // HonkboxCapabilityUnavailableError, so at this stage it is a 502.
  if (error instanceof HonkboxCapabilityUnavailableError) {
    return Response.json({ error: error.message, status: 502, }, { status: 502, },);
  }

  // Manifest/artifact integrity mismatches and transport failures are upstream
  // faults; the detail is path-free and never carries the bearer credential.
  if (
    error instanceof HonkboxOpenScadManifestError ||
    error instanceof HonkboxArtifactValidationError
  ) {
    return Response.json({ error: error.message, status: 502, }, { status: 502, },);
  }

  const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error,);
  return Response.json({ error: detail, status: 502, }, { status: 502, },);
}

/** Run one upstream call, mapping a thrown error to its refusal response. */
async function routeCall<T,>(call: () => Promise<T>,): Promise<T | Response> {
  try {
    return await call();
  } catch (error) {
    return openscadErrorResponse(error,);
  }
}
