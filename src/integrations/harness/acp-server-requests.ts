// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Server-originated requests: permissions, elicitations and the fs bridge. */

import { AcpAuth, } from "./acp-auth";
import { type ElicitationAnswer, isElicitationParams, } from "./acp-base";
import {
  mcpBudgetTool,
  type PendingPermission,
  PermissionAskGoneError,
  PermissionDecisionRefusedError,
  type PermissionOutcome,
  type WirePermissionOutcome,
} from "./adapter-types";
import { JsonRpcRequestError, } from "./jsonrpc-process";
import { isMcpAcpMethod, } from "./mcp-over-acp";
import { advertisedPermissionOptions, answerCarriesDecision, wirePermissionOutcome, } from "./permission-outcome";
import { isTerminalMethod, } from "./terminal-bridge";

/** JSON-RPC error code for a policy refusal (server error range). */
const REFUSED = -32000;

/**
 * Apply the ACP `fs/read_text_file` range to the text the reader returned.
 * The request shape (vendored v1 schema, `ReadTextFileRequest`): `line` is the
 * 1-based line to start reading from, `limit` the maximum number of lines to
 * read; both nullable.
 * @param text - the file's text
 * @param line - the first line the request asked for
 * @param limit - the maximum number of lines the request asked for
 * @returns the requested slice.
 */
function sliceRequestedLines(text: string, line: unknown, limit: unknown,): string {
  const first = typeof line === "number" && Number.isInteger(line,) && line > 0 ? line - 1 : 0;
  const max = typeof limit === "number" && Number.isInteger(limit,) && limit >= 0 ? limit : null;
  if (first === 0 && max === null) { return text; }

  // The file's DOMINANT terminator, so a CRLF range comes back with `\r\n`
  // instead of a dangling `\r` and a lone-CR file is addressable by line. The
  // EARLIEST match is not enough: a CRLF-majority file whose first line ends
  // in a lone `\n` would split on `\n` and strand a `\r` on every later line.
  const tally: Record<string, number> = { "\r\n": 0, "\n": 0, "\r": 0, };
  for (const [eol,] of text.matchAll(/\r\n|\n|\r/g,)) { tally[eol] = (tally[eol] ?? 0) + 1; }
  // Ties keep `\n`: splitting on `\n` (and dropping the stranded `\r` below)
  // never glues two lines together, while splitting on `\r\n` in an
  // equal-count mixed file would weld an LF-terminated line to the next one.
  // `\n` is also the no-EOL fallback. `\r\n` still wins when it is strictly
  // the most frequent terminator, and `\r` wins only when it beats both.
  let terminator = "\n";
  for (const eol of ["\r\n", "\n", "\r",]) {
    if ((tally[eol] ?? 0) > (tally[terminator] ?? 0)) { terminator = eol; }
  }

  const split = text.split(terminator,);
  // Splitting on `\n` leaves the `\r` of every CRLF pair in the file stranded
  // on its line; drop it so a mixed-EOL range never returns a stray `\r`.
  const lines = terminator === "\n" ? split.map((item,) => item.endsWith("\r",) ? item.slice(0, -1,) : item) : split;
  return lines.slice(first, max === null ? lines.length : first + max,).join(terminator,);
}

/**
 * Map a human decision onto the elicitation answer. Every decision is
 * expressible (the spec's accept/decline needs no option ids), so this
 * never refuses — approvals accept, everything else declines.
 * @param outcome - the client's decision
 */
function elicitationAnswer(outcome: PermissionOutcome,): ElicitationAnswer {
  return outcome.outcome === "allow_once" || outcome.outcome === "allow_always"
    ? { action: "accept", }
    : { action: "decline", };
}

export abstract class AcpServerRequests extends AcpAuth {
  /** The open server-originated permission request, when one awaits an outcome. */
  pendingPermission(): PendingPermission | null {
    return this.permission?.pending ?? null;
  }

  /**
   * Answer the open permission request with the protocol's answer shape: the
   * option the decision rides, named by the id the harness advertised
   * (`RequestPermissionOutcome`, vendored ACP v1 schema). A decision no
   * advertised option can carry is refused SPEC-LEGALLY — the harness's own
   * rejection option, or the protocol's `cancelled` outcome — never a
   * JSON-RPC error the agent would have to interpret as a failed request.
   * A `cancelled` answer also tells the agent the TURN was cancelled.
   * @param outcome - the client's choice among the harness's options
   * @returns the answer that went on the wire
   * @throws {PermissionAskGoneError} when nothing is pending
   * @throws {PermissionDecisionRefusedError} when the harness could not
   *   express the decision and refused the tool call instead
   */
  respondPermission(outcome: PermissionOutcome,): WirePermissionOutcome {
    const open = this.permission;
    if (!open) { throw new PermissionAskGoneError(); }
    this.permission = null;
    if (isElicitationParams(open.pending.params,)) {
      // A parked form elicitation answers in its own spec shape, not the
      // permission shape. The return keeps the declared type (the queue only
      // logs it), while the wire carries the spec's accept/decline action.
      const answer = elicitationAnswer(outcome,);
      open.respond(answer,);
      return answer as unknown as WirePermissionOutcome;
    }

    const options = advertisedPermissionOptions(open.pending.params,);
    const answer = wirePermissionOutcome(outcome, options,);
    open.respond({ outcome: answer, },);
    if (!answerCarriesDecision(answer, outcome, options,)) { throw new PermissionDecisionRefusedError(answer,); }
    return answer;
  }

  /**
   * Serve one server-originated request: permission asks park on the engine
   * until `respondPermission`, form elicitations park on the same single
   * slot (approve accepts, deny declines), fs bridge asks go through the
   * injected reader/writer, anything else answers unsupported. The single
   * slot stays SINGLE per connection on purpose (harnesses serialize asks;
   * a concurrent ask is refused with the protocol's `cancelled` outcome) —
   * multiplexing is the runtime queue's job.
   * @param method - wire method the harness invoked
   * @param params - raw request params
   * @returns the response result payload.
   */
  protected override handleServerRequest(method: string, params: unknown,): Promise<unknown> {
    // The spec REQUIRES `sessionId` on the session-scoped requests: a payload
    // naming another session is refused as invalid params, never answered.
    const foreign = this.foreignSessionId(params,);
    if (foreign !== null) {
      return Promise.reject(new JsonRpcRequestError(`${method} names session "${foreign}"`, -32602,),);
    }

    if (method === "session/request_permission") {
      // The spec carries the tool call in `toolCall` (required); its `kind` is
      // the tool-call kind the policy classifies (vendored v1 schema,
      // `RequestPermissionRequest`).
      const p = params as { toolCall?: { kind?: unknown } } | null;

      if (this.permission) {
        // One ask per connection. The concurrent ask is refused SPEC-LEGALLY:
        // the protocol's `cancelled` outcome (vendored v1 schema) — in v1 it
        // tells the agent the TURN was cancelled, so it may abort the turn.
        return Promise.resolve({ outcome: { outcome: "cancelled", }, },);
      }

      const { promise, resolve, } = Promise.withResolvers<unknown>();
      const pending: PendingPermission = {
        params,
        kind: typeof p?.toolCall?.kind === "string" ? p.toolCall.kind : null,
      };

      this.permission = { pending, respond: resolve, };
      this.opts.onPermissionRequest?.(pending,);
      return promise;
    }

    if (method === "elicitation/create") {
      return this.serveElicitation(params,);
    }

    if (method === "fs/read_text_file" || method === "fs/write_text_file") {
      return this.handleFsRequest(method, params,);
    }

    if (this.terminal !== null && isTerminalMethod(method,)) {
      return this.terminal.handle(method, params,);
    }

    if (this.mcp !== null && isMcpAcpMethod(method,)) {
      // MCP requests are budget units too: they can drive facade ops and tool
      // work, so they count through the same seam as fs/terminal requests.
      const refusal = this.budgetRefusal(mcpBudgetTool(method,),);
      if (refusal !== null) { return Promise.reject(refusal,); }
      return this.mcp.handle(method, params,);
    }

    return Promise.reject(new JsonRpcRequestError(`unsupported server request: ${method}`, -32601,),);
  }

  /**
   * Serve an `elicitation/create` ask through the single human-decision
   * slot: an elicitation carries no tool kind, so it always requires
   * approval, and the human answer maps to accept/decline via
   * {@link respondPermission}. Only `form` is attended — any other mode is
   * an explicit -32602, never silence (an unanswered request would leave
   * the agent waiting).
   * @param params - the raw elicitation request params
   */
  private serveElicitation(params: unknown,): Promise<unknown> {
    const mode = (params as { mode?: unknown } | null)?.mode;
    if (mode !== "form") {
      return Promise.reject(
        new JsonRpcRequestError(
          `unsupported elicitation mode: ${typeof mode === "string" ? mode : "none"}`,
          -32602,
        ),
      );
    }

    if (this.permission) {
      // One ask per connection, as with permission asks — the concurrent
      // ask is cancelled in its own spec shape.
      return Promise.resolve({ action: "cancel", } satisfies ElicitationAnswer,);
    }

    const { promise, resolve, } = Promise.withResolvers<unknown>();
    const pending: PendingPermission = { params, kind: null, };
    this.permission = { pending, respond: resolve, };
    this.opts.onPermissionRequest?.(pending,);
    return promise;
  }

  /**
   * Serve one server-originated fs bridge request: reads go through the
   * injected reader, writes through the injected writer. Either bridge
   * answers `-32601` unsupported without its handler — the capability is
   * advertised only when the handler exists, so this is the harness
   * ignoring the contract, not a loop-lore gap.
   * @param method - `fs/read_text_file` or `fs/write_text_file`
   * @param params - raw request params
   * @returns the response result payload.
   */
  private handleFsRequest(method: string, params: unknown,): Promise<unknown> {
    if (method === "fs/read_text_file") {
      const reader = this.opts.readTextFile;
      if (!reader) {
        return Promise.reject(new JsonRpcRequestError(`unsupported server request: ${method}`, -32601,),);
      }

      const request = params as { path?: unknown; line?: unknown; limit?: unknown } | null;
      const path = request?.path;
      if (typeof path !== "string") {
        return Promise.reject(new JsonRpcRequestError("fs/read_text_file missing path", -32602,),);
      }

      const refusal = this.budgetRefusal("fs_read",);
      if (refusal !== null) { return Promise.reject(refusal,); }

      return reader(path,).then((content,) => ({
        content: sliceRequestedLines(content, request?.line, request?.limit,),
      }));
    }

    const writer = this.opts.writeTextFile;
    if (!writer) {
      return Promise.reject(new JsonRpcRequestError(`unsupported server request: ${method}`, -32601,),);
    }

    const request = params as { path?: unknown; content?: unknown } | null;
    const path = request?.path;
    if (typeof path !== "string") {
      return Promise.reject(new JsonRpcRequestError("fs/write_text_file missing path", -32602,),);
    }

    const content = request?.content;
    if (typeof content !== "string") {
      return Promise.reject(new JsonRpcRequestError("fs/write_text_file missing content", -32602,),);
    }

    const refusal = this.budgetRefusal("fs_write",);
    if (refusal !== null) { return Promise.reject(refusal,); }

    // The spec's WriteTextFileResponse carries only `_meta`: success is `{}`.
    return writer(path, content,).then(() => ({}));
  }

  /**
   * Count one child-originated request against the turn's session budget.
   * The counter is injected per connection; absent, nothing is counted.
   * @param tool - stable tool name for the budget's repeat key and limits
   * @returns the refusal to reject with, or null to proceed
   */
  private budgetRefusal(tool: string,): JsonRpcRequestError | null {
    const detail = this.opts.countRequest?.(tool,) ?? null;
    return detail === null ? null : new JsonRpcRequestError(`budget_exceeded (${tool}): ${detail}`, REFUSED,);
  }

  /**
   * The session a server-originated payload names, when it is NOT the one
   * this connection established. The spec requires `sessionId` on the
   * session-scoped requests; a payload for another session is refused. A
   * payload without a session id is accepted (the client cannot prove a
   * mismatch, and a harness that omits it still works).
   * @param params - the raw request/notification params
   * @returns the foreign session id, or null when the payload names this session.
   */
  protected foreignSessionId(params: unknown,): string | null {
    const sessionId = (params as { sessionId?: unknown } | null)?.sessionId;
    if (typeof sessionId !== "string" || sessionId === "") { return null; }
    return this.session !== null && sessionId !== this.session.sessionId ? sessionId : null;
  }
}
