// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400
/**
 * inbound ACP studio server — agent side (epic-agentic-integration-mcp-acp
 * §3.3: ACP v1, stdio NDJSON; "sessions map onto the EXISTING chats /
 * generation model").
 *
 * loop-lore plays the AGENT role an ACP client (the Studio contract) drives:
 * initialize → session/new → session/prompt, with the reply delivered as
 * `session/update` agent_message_chunk notifications before the prompt
 * response. Wire facts mirror the OUTBOUND client's vendored protocol
 * (`src/integrations/harness/adapter-types.ts`): newline-delimited JSON-RPC
 * 2.0 over stdio; initialize negotiates v1 by default and v2 when asked.
 *
 * CASE-INSENSITIVE PARITY: every method is dispatched on its lowercased
 * name, so "Initialize"/"SESSION/PROMPT"-style callers meet the same
 * behavior as canonical lowercase clients (the §3.3 Studio cover).
 *
 * Every prompt routes through the facade op registry (`chat.send`) with the
 * server-resolved inbound principal — the RPC body is protocol payload only
 * and can never assert an identity; a refused op (401/403/429-class) maps
 * to a JSON-RPC error, never a fabricated success. Sessions are persisted in
 * `acp_sessions`, scoped to the server-resolved principal; a prompt for an
 * unknown session is a typed -32002 error even after a process restart.
 */

import { sql, } from "kysely";
import { WIRE_EFFORT_LEVELS, } from "../../aux-pipeline/effort-levels";
import { APP_VERSION, } from "../../config/constants";
import { safeJsonParse, safeJsonStringify, } from "../../utils";
import { EFFORT_CONFIG_IDS, } from "../harness/acp-session-control";
import { runFacadeOp, } from "../loop-lore-facade/registry";
import type { FacadeRegistry, } from "../loop-lore-facade/registry";
import type { FacadeContext, } from "../loop-lore-facade/types";

/** Default ACP protocol version (v1 stays byte-identical for existing clients). */
export const ACP_PROTOCOL_VERSION = 1;

/** Versions this server can negotiate from the initialize handshake. */
export const ACP_SUPPORTED_PROTOCOL_VERSIONS = [1, 2,] as const;

/** v2 capabilities actually implemented; v2-only methods stay unadvertised. */
export const ACP_ADVERTISED_CAPABILITIES = {
  session: { list: {}, resume: {}, load: {}, setMode: {}, prompt: {}, },
  elicitation: { form: {}, },
} as const;

/** JSON-RPC error codes this server answers with. */
export const ACP_ERRORS = {
  parse: -32700,
  methodNotFound: -32601,
  invalidParams: -32602,
  serverError: -32000,
  unknownSession: -32002,
} as const;

/** Deps one agent connection needs. */
export interface AcpAgentDeps {
  /** The facade op registry (single source of tools/prompts). */
  registry: FacadeRegistry;
  /** The server-resolved inbound principal's facade context. */
  ctx: FacadeContext;
  /** Sink for every JSON-RPC message this server emits (stdio NDJSON). */
  write: (message: unknown,) => void;
  /** Optional human responder for an `elicitation/create` ask. */
  elicit?: (request: AcpElicitationRequest,) => Promise<AcpElicitationAnswer>;
}

/** Typed `elicitation/create` ask the Studio client sends to this agent. */
export interface AcpElicitationRequest {
  sessionId: string;
  message: string;
  mode?: string;
}

/** Typed answer to an elicitation ask (`action` is the ACP wire field). */
export interface AcpElicitationAnswer {
  action: "accept" | "decline" | "cancel";
}

/** Hard bounds on the optional per-session fields. */
const MAX_SESSION_DIRECTORIES = 32;
const MAX_REPLAY_MESSAGES = 20;
const MAX_ELICITATION_MESSAGE_CHARS = 2000;

/** Model config ids both ACP dialects use (omp uppercase, others lowercase). */
const MODEL_CONFIG_IDS = ["model", "MODEL_CONFIG_ID",] as const;

/** One ACP session: the loop-lore chat it maps onto. */
interface AcpSession {
  chatId: string;
  cwd: string | null;
  additionalDirectories: string[];
  modeId: string | null;
  modelId: string | null;
  effortId: string | null;
}

/** Stored session shape; the row carries no client-supplied identity. */
interface AcpSessionRow {
  chat_id: string;
  cwd: string | null;
  additional_directories: string;
  mode_id: string | null;
  model_id: string | null;
  effort_id: string | null;
}

/**
 * Map a stored row to the unchanged v1 session view.
 * @param row - the persisted session row
 * @returns the wire-facing session fields (no new keys)
 */
function toSession(row: AcpSessionRow,): AcpSession {
  const parsed = safeJsonParse<string[]>(row.additional_directories,);
  return {
    chatId: row.chat_id,
    cwd: row.cwd,
    additionalDirectories: parsed.ok && Array.isArray(parsed.value,)
      ? parsed.value.filter((entry,): entry is string => typeof entry === "string")
      : [],
    modeId: row.mode_id,
    modelId: row.model_id,
    effortId: row.effort_id,
  };
}

/** A JSON-RPC request carrying a method (notification when id absent). */
interface JsonRpcRequest {
  jsonrpc?: string;
  id?: number | string | null;
  method?: string;
  params?: unknown;
}

/** Prompt content block the Studio contract sends (text subset). */
interface PromptBlock {
  type?: string;
  text?: string;
}

/**
 * Extract the reply text a `chat.send` result carries. The pipeline answers
 * `replied: true` with a generation envelope (shape varies by provider) and
 * `replied: false` with `{ id, context }`; anything unrecognizable falls
 * back to the serialized JSON so the client still sees the outcome.
 * @param json - the op result body
 * @returns {string} the best-effort reply text
 */
export function extractReplyText(json: unknown,): string {
  if (typeof json === "object" && json !== null) {
    const record = json as Record<string, unknown>;
    for (const key of ["reply", "text", "message",] as const) {
      const value = record[key];
      if (typeof value === "string" && value.length > 0) { return value; }
    }
  }

  const serialized = safeJsonStringify(json ?? null,);
  return serialized.ok ? serialized.value : "null";
}

/**
 * Build the per-connection line handler. Feed it every NDJSON line the
 * client writes; responses/notifications come back through `deps.write`.
 * @param deps - registry, principal context, and the write sink
 * @returns {(line: string) => Promise<void>} the line handler
 */
export function createAcpAgentHandler(deps: AcpAgentDeps,): (line: string,) => Promise<void> {
  // The server-resolved facade principal is the ONLY identity source. Wire
  // params can name a session but never the owner whose rows it selects.
  const serializedOwnerKey = safeJsonStringify([
    deps.ctx.principal.kind,
    deps.ctx.principal.userId,
    deps.ctx.principal.credentialId,
  ],);

  const ownerKey = serializedOwnerKey.ok ? serializedOwnerKey.value : "null";

  const database = deps.ctx.database;

  // Ponytail: configured LLM providers define the allowed model values.
  // chat.send has no model override yet, so the selection is session state
  // (readable via session/list), not a generation override.
  const allowedModelIds = [
    ...new Set(deps.ctx.config.generation.providers.openaiCompatible
      .flatMap((provider,) => [provider.model, ...Object.keys(provider.models ?? {},),]),),
  ];

  const configOptionsFor = (modelId: string | null, effortId: string | null,) => [
    ...(allowedModelIds.length === 0 ? [] : [{
      id: "model",
      name: "Model",
      type: "select" as const,
      currentValue: modelId ?? allowedModelIds[0] ?? "",
      options: allowedModelIds.map((value,) => ({ value, name: value, })),
    },]),
    {
      id: "effort",
      name: "Reasoning effort",
      type: "select" as const,
      currentValue: effortId ?? WIRE_EFFORT_LEVELS[0] ?? "none",
      options: WIRE_EFFORT_LEVELS.map((value,) => ({ value, name: value, })),
    },
  ];

  const send = (message: unknown,): void => {
    deps.write(message,);
  };

  const respond = (id: number | string | null, result: unknown,): void => {
    send({ jsonrpc: "2.0", id, result, },);
  };

  // eslint-disable-next-line local/options-object-params -- JSON-RPC failure helper keeps its (id, code, message, data?) wire shape
  const fail = (
    id: number | string | null,
    code: number,
    message: string,
    data?: unknown,
  ): void => {
    send({ jsonrpc: "2.0", id, error: { code, message, ...(data === undefined ? {} : { data, }), }, },);
  };

  // Shared case guard: resolves params.sessionId to a persisted row owned by
  // THIS principal, failing with unknownSession when it is absent.
  const resolveSession = async (
    id: number | string | null,
    params: Record<string, unknown>,
  ): Promise<{ sessionId: string; session: AcpSession } | undefined> => {
    const sessionId = typeof params.sessionId === "string" ? params.sessionId : "";
    const row = sessionId === "" ? undefined : await database
      .selectFrom("acp_sessions",)
      .selectAll()
      .where("id", "=", sessionId,)
      .where("owner_key", "=", ownerKey,)
      .executeTakeFirst();

    if (row === undefined) {
      fail(id, ACP_ERRORS.unknownSession, `unknown session "${sessionId}"`,);
      return undefined;
    }

    return { sessionId, session: toSession(row,), };
  };

  // One frame shape for both the replay path and the prompt path, so nothing
  // is emitted by one that the other cannot emit.
  const sendAgentMessageChunk = (sessionId: string, text: string,): void => {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text, }, },
      },
    },);
  };

  return async (line: string,) => {
    const trimmed = line.trim();
    if (trimmed === "") { return; }

    const parsed = safeJsonParse<JsonRpcRequest>(trimmed,);
    if (!parsed.ok || typeof parsed.value !== "object" || parsed.value === null) {
      // A line we cannot parse: answer a parse error only when it plausibly
      // carried an id (batch clients hang on silence for requests).
      fail(null, ACP_ERRORS.parse, "parse error",);
      return;
    }

    const request = parsed.value;
    const id = request.id ?? null;
    const method = typeof request.method === "string" ? request.method.toLowerCase() : "";
    const params = (request.params ?? {}) as Record<string, unknown>;

    switch (method) {
      case "initialize": {
        const requested = typeof params.protocolVersion === "number" &&
            Number.isInteger(params.protocolVersion,)
          ? params.protocolVersion
          : ACP_PROTOCOL_VERSION;

        const version = requested === 2 ? 2 : ACP_PROTOCOL_VERSION;

        // v1 keeps its exact result shape; only a v2 handshake adds the
        // version list and the capabilities actually implemented here.
        respond(id, {
          protocolVersion: version,
          agentInfo: { name: "loop-lore", version: APP_VERSION, title: "Loop Lore", },
          authMethods: [],
          ...(version === 1 ? {} : {
            protocolVersions: ACP_SUPPORTED_PROTOCOL_VERSIONS,
            capabilities: ACP_ADVERTISED_CAPABILITIES,
          }),
        },);

        return;
      }

      case "session/new": {
        // Session → chat binding: the client names the loop-lore chat in
        // `loopLoreChatId` (or plain `chatId`). A missing/empty id is an
        // invalid-params error — a session with no chat cannot prompt.
        const chatId = typeof params.loopLoreChatId === "string"
          ? params.loopLoreChatId
          : typeof params.chatId === "string"
          ? params.chatId
          : "";

        if (chatId === "") {
          fail(id, ACP_ERRORS.invalidParams, "session/new requires loopLoreChatId (the loop-lore chat to bind)",);
          return;
        }

        const sessionId = `acp-${crypto.randomUUID()}`;
        const cwd = typeof params.cwd === "string" && params.cwd !== "" ? params.cwd : null;
        const additionalDirectories = Array.isArray(params.additionalDirectories,)
          ? params.additionalDirectories
            .filter((entry,): entry is string => typeof entry === "string" && entry !== "")
            .slice(0, MAX_SESSION_DIRECTORIES,)
          : [];

        const serializedDirectories = safeJsonStringify(additionalDirectories,);

        await database.insertInto("acp_sessions",).values({
          id: sessionId,
          owner_key: ownerKey,
          chat_id: chatId,
          cwd,
          additional_directories: serializedDirectories.ok ? serializedDirectories.value : "[]",
          mode_id: null,
          model_id: null,
          effort_id: null,
        },).execute();

        respond(id, { sessionId, configOptions: configOptionsFor(null, null,), },);
        return;
      }

      case "session/list": {
        const rows = await database
          .selectFrom("acp_sessions",)
          .selectAll()
          .where("owner_key", "=", ownerKey,)
          .orderBy(sql`rowid`,)
          .execute();

        respond(id, {
          sessions: rows.map((row,) => {
            const session = toSession(row,);
            return {
              sessionId: row.id,
              cwd: session.cwd,
              additionalDirectories: session.additionalDirectories,
              modeId: session.modeId,
              modelId: session.modelId,
              effortId: session.effortId,
            };
          },),
        },);

        return;
      }

      case "session/resume": {
        const resolved = await resolveSession(id, params,);
        if (resolved === undefined) { return; }
        const { sessionId, session, } = resolved;

        // Re-attach without replay: the next prompt continues the same chat.
        respond(id, { sessionId, cwd: session.cwd, },);
        return;
      }

      case "session/load": {
        const resolved = await resolveSession(id, params,);
        if (resolved === undefined) { return; }
        const { sessionId, session, } = resolved;

        // Replay reuses the same facade op as the HTTP history surface, so
        // authorization and enrichment stay identical. The page size is the
        // bound — a client cannot ask this agent to stream its whole log.
        const history = await runFacadeOp(deps.registry, deps.ctx, "chat.history", {
          chatId: session.chatId,
          page: 1,
          pageSize: MAX_REPLAY_MESSAGES,
        },);

        if (!history.ok) {
          fail(
            id,
            ACP_ERRORS.serverError,
            `facade op "chat.history" failed with status ${history.status}`,
            history.json,
          );

          return;
        }

        const data = (history.json as { data?: unknown[] } | null)?.data ?? [];
        for (const row of data.slice(0, MAX_REPLAY_MESSAGES,)) {
          const text = typeof row === "object" && row !== null
            ? (row as Record<string, unknown>).content
            : undefined;

          if (typeof text !== "string" || text.length === 0) { continue; }

          sendAgentMessageChunk(sessionId, text,);
        }

        respond(id, { sessionId, },);
        return;
      }

      case "session/set_mode":
      case "set_mode": {
        const resolved = await resolveSession(id, params,);
        if (resolved === undefined) { return; }
        const { sessionId, } = resolved;

        const modeId = typeof params.modeId === "string" ? params.modeId : "";
        if (modeId === "") {
          fail(id, ACP_ERRORS.invalidParams, "session/set_mode requires a modeId",);
          return;
        }

        await database.updateTable("acp_sessions",).set({ mode_id: modeId, },)
          .where("id", "=", sessionId,)
          .where("owner_key", "=", ownerKey,)
          .execute();

        respond(id, { currentModeId: modeId, },);
        return;
      }

      case "session/set_config_option": {
        const resolved = await resolveSession(id, params,);
        if (resolved === undefined) { return; }
        const { sessionId, session, } = resolved;

        const configId = typeof params.configId === "string" ? params.configId : "";
        const value = typeof params.value === "string" ? params.value : "";
        const effortValues: readonly string[] = WIRE_EFFORT_LEVELS;
        if ((MODEL_CONFIG_IDS as readonly string[]).includes(configId,) && allowedModelIds.includes(value,)) {
          await database.updateTable("acp_sessions",).set({ model_id: value, },)
            .where("id", "=", sessionId,)
            .where("owner_key", "=", ownerKey,)
            .execute();

          respond(id, { configOptions: configOptionsFor(value, session.effortId,), },);
          return;
        }

        // Effort parity with the outbound adapter: the same config ids and the
        // same shared wire vocabulary, persisted on the session.
        if (EFFORT_CONFIG_IDS.has(configId.toLowerCase(),) && effortValues.includes(value,)) {
          await database.updateTable("acp_sessions",).set({ effort_id: value, },)
            .where("id", "=", sessionId,)
            .where("owner_key", "=", ownerKey,)
            .execute();

          respond(id, { configOptions: configOptionsFor(session.modelId, value,), },);
          return;
        }

        fail(id, ACP_ERRORS.invalidParams, `unsupported config option "${configId}" value "${value}"`, {
          allowedConfigIds: [...MODEL_CONFIG_IDS, ...EFFORT_CONFIG_IDS,],
          allowedValues: EFFORT_CONFIG_IDS.has(configId.toLowerCase(),) ? [...effortValues,] : allowedModelIds,
        },);

        return;
      }

      case "elicitation/create": {
        const resolved = await resolveSession(id, params,);
        if (resolved === undefined) { return; }
        const { sessionId, } = resolved;

        const message = typeof params.message === "string"
          ? params.message.slice(0, MAX_ELICITATION_MESSAGE_CHARS,)
          : "";

        if (message === "") {
          fail(id, ACP_ERRORS.invalidParams, "elicitation/create requires a message",);
          return;
        }

        // ponytail: stdio has no composed human-decision channel. The optional
        // hook lets a caller supply one; without it the agent fails closed
        // with "decline" instead of inventing a user answer. Upgrade path:
        // compose the Studio elicitation UI into `elicit`.
        const answer: AcpElicitationAnswer = deps.elicit
          ? await deps.elicit({
            sessionId,
            message,
            ...(typeof params.mode === "string" ? { mode: params.mode, } : {}),
          },)
          : { action: "decline", };

        respond(id, answer,);
        return;
      }

      case "session/prompt": {
        const resolved = await resolveSession(id, params,);
        if (resolved === undefined) { return; }
        const { sessionId, session, } = resolved;

        const prompt = Array.isArray(params.prompt,) ? params.prompt as PromptBlock[] : [];
        const content = prompt
          .filter((block,) => typeof block?.text === "string")
          .map((block,) => block.text)
          .join("\n",);

        if (content.length === 0) {
          fail(id, ACP_ERRORS.invalidParams, "session/prompt requires at least one text content block",);
          return;
        }

        const result = await runFacadeOp(deps.registry, deps.ctx, "chat.send", {
          chatId: session.chatId,
          content,
        },);

        if (!result.ok) {
          fail(id, ACP_ERRORS.serverError, `facade op "chat.send" failed with status ${result.status}`, result.json,);
          return;
        }

        const text = extractReplyText(result.json,);
        sendAgentMessageChunk(sessionId, text,);

        respond(id, { stopReason: "end_turn", },);
        return;
      }

      case "session/cancel": {
        // Fire-and-forget per ACP: acknowledged with an empty result when a
        // response id was supplied (the outbound client omits it).
        if (request.id !== undefined) { respond(id, {},); }
        return;
      }

      default: {
        if (request.id === undefined) { return; } // notification: ignore silently
        fail(id, ACP_ERRORS.methodNotFound, `method not found: ${request.method ?? "(none)"}`,);
      }
    }
  };
}
