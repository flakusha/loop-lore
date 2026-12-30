// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * GET /api/admin/llama-server/status — llama.cpp auto-start mode, binary
 * introspection and live router probe.
 *
 * Router mode is active when `autoStart.llamaCpp.modelPath` is absent/blank.
 * The probe never accepts a binary path or flags from HTTP input: the binary
 * is resolved from config `binaryPath` or PATH inside this route. Read-only;
 * failures are reported in the response instead of throwing.
 */
import { Elysia, } from "elysia";
import { type LlamaServerBinaryProbe, probeLlamaServerBinary, } from "../../integrations/llama-server/binary-probe";
import {
  discoverLlamaServerRouter,
  type LlamaServerRouterDiscoveryResult,
} from "../../integrations/llama-server/discovery";
import { findBinary, } from "../../services/external-server-utils";
import { AdminLlamaServerStatusResponse, ErrorResponse, } from "../../validation/schemas";
import { withPermissionAuth, } from "../http-utils";
import { requestAuth, } from "../http-utils/handler-context";
import type { AdminRouteOpts, } from "./types";

/** Admin llama-server status route options with injectable discovery seams. */
export interface LlamaServerStatusRouteOpts extends AdminRouteOpts {
  /** Test seam; production resolves via `findBinary("llama-cpp", { binaryPath })`. */
  resolveBinary?: (binaryPath?: string,) => string | null;
  /** Test seam; production runs the bounded binary introspection. */
  probeBinary?: (binary: string,) => Promise<LlamaServerBinaryProbe>;
  /** Test seam; production probes the live router over HTTP. */
  discoverRouter?: (baseUrl: string,) => Promise<LlamaServerRouterDiscoveryResult>;
}

interface BinaryStatus {
  path: string | null;
  ok: boolean;
  version: string | null;
  devices: string[];
  presets: string[];
  detail: string;
}

interface RouterStatus {
  baseUrl: string;
  ok: boolean;
  role: string | null;
  buildInfo: string | null;
  models: {
    id: string;
    source?: string;
    status?: string;
    architecture?: { inputModalities?: string[]; outputModalities?: string[] };
    contextLength?: number;
    ownedBy?: string;
    aliases?: string[];
    tags?: string[];
  }[];
  reason: "invalid-base-url" | "unreachable" | "http-error" | "malformed-response" | null;
  detail: string;
  httpStatus: number | null;
}

async function readBinaryStatus(
  opts: LlamaServerStatusRouteOpts,
  binaryPath: string | undefined,
): Promise<BinaryStatus> {
  const resolveBinary = opts.resolveBinary ??
    ((override?: string,) => findBinary("llama-cpp", { binaryPath: override, },));

  try {
    const binary = resolveBinary(binaryPath,);
    if (!binary) {
      return {
        path: null,
        ok: false,
        version: null,
        devices: [],
        presets: [],
        detail: "llama-server binary not found",
      };
    }

    const probe = await (opts.probeBinary ?? probeLlamaServerBinary)(binary,);
    return {
      path: probe.binary,
      ok: probe.ok,
      version: probe.version,
      devices: [...probe.devices,],
      presets: [...probe.presets,],
      detail: probe.detail ?? "",
    };
  } catch (error) {
    return {
      path: null,
      ok: false,
      version: null,
      devices: [],
      presets: [],
      detail: error instanceof Error ? error.message : String(error,),
    };
  }
}

async function readRouterStatus(
  opts: LlamaServerStatusRouteOpts,
  baseUrl: string,
): Promise<RouterStatus> {
  const discovery = await (opts.discoverRouter ?? discoverLlamaServerRouter)(baseUrl,);
  if (!discovery.ok) {
    return {
      baseUrl,
      ok: false,
      role: null,
      buildInfo: null,
      models: [],
      reason: discovery.reason,
      detail: discovery.detail,
      httpStatus: discovery.httpStatus ?? null,
    };
  }

  return {
    baseUrl,
    ok: true,
    role: discovery.info.role,
    buildInfo: discovery.info.buildInfo,
    models: discovery.info.models.map((model,) => ({
      id: model.id,
      ...(model.source !== undefined ? { source: model.source, } : {}),
      ...(model.status !== undefined ? { status: model.status, } : {}),
      ...(model.architecture
        ? {
          architecture: {
            ...(model.architecture.inputModalities
              ? { inputModalities: [...model.architecture.inputModalities,], }
              : {}),
            ...(model.architecture.outputModalities
              ? { outputModalities: [...model.architecture.outputModalities,], }
              : {}),
          },
        }
        : {}),
      ...(model.contextLength !== undefined ? { contextLength: model.contextLength, } : {}),
      ...(model.ownedBy !== undefined ? { ownedBy: model.ownedBy, } : {}),
      ...(model.aliases !== undefined ? { aliases: [...model.aliases,], } : {}),
      ...(model.tags !== undefined ? { tags: [...model.tags,], } : {}),
    })),
    reason: null,
    detail: "",
    httpStatus: null,
  };
}

/**
 * Admin llama-server status route.
 * @param opts - shared admin route options plus discovery seams
 * @param prefix - route prefix; the v1 surface passes "/api/v1"
 * @returns Elysia plugin exposing GET /admin/llama-server/status
 */
export function llamaServerStatusRoutes(opts: LlamaServerStatusRouteOpts, prefix = "/api",) {
  return new Elysia({ name: "admin-llama-server-status", },)
    .get(`${prefix}/admin/llama-server/status`, async (ctx,) => {
      return withPermissionAuth(
        requestAuth(ctx,),
        "admin.system",
        async () => {
          const cfg = opts.config.generation?.autoStart?.llamaCpp;
          const enabled = cfg?.enabled === true;
          const port = cfg?.port ?? 9011;
          const modelPath = typeof cfg?.modelPath === "string" && cfg.modelPath.trim() !== ""
            ? cfg.modelPath.trim()
            : null;

          const routerMode = modelPath === null;
          const baseUrl = `http://127.0.0.1:${port}/v1`;
          const binary = await readBinaryStatus(opts, cfg?.binaryPath,);
          const router = await readRouterStatus(opts, baseUrl,);
          return Response.json({
            config: { enabled, port, modelPath, routerMode, },
            binary,
            router,
          },);
        },
      );
    }, {
      detail: {
        summary: "llama.cpp server config, binary probe and router model list",
        description: "Reports the configured llama.cpp auto-start mode (router when modelPath is absent), " +
          "the resolved llama-server binary introspection (version, devices, cached presets), and the live " +
          "llama-server router probe (/props and /v1/models). Read-only; no binary paths or flags are accepted " +
          "from HTTP input.",
        tags: ["Admin", "Local models",],
      },
      response: {
        200: AdminLlamaServerStatusResponse,
        401: ErrorResponse,
        403: ErrorResponse,
      },
    },);
}
