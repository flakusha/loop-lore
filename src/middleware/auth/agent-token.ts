// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Agent-token (`llra_`) bridge seam for the scoped project reads.
 *
 * SIBLING of the integration-token seam (`integration-token.ts`), never a
 * parallel verification path: a presented `llra_` bearer is verified by
 * the RSI agent API's OWN verifier (`verifyAgentToken` in
 * `src/agent/api/auth.ts` — same SHA-256 hash lookup, revoked/expiry/scope
 * fail-closed checks, throttled usage stamp; no new hash scheme) and
 * yields an external-agent RequestContext whose `credentialId` is the
 * `agent_tokens.id`, so `resolveProjectScope` scopes the caller to its own
 * live `rsi_agent_worktrees` rows.
 *
 * Surface confinement is STRICTER than the integration seam: the bridge
 * engages ONLY on the scoped project shapes (`isScopedProjectPath`,
 * the same predicate the guard whitelist uses). An `llra_` bearer anywhere
 * else is not this seam's business — it falls through to the unchanged JWT
 * chain (which rejects it as a presented-but-invalid token), exactly as
 * before this bridge existed.
 *
 * SUBJECT BINDING: `agent_tokens` rows carry no issuing user, so — like
 * the RSI commit-route principal (`commit-credentials.ts`) — the context
 * is attributed to the token id itself, with `userRole: null` so the
 * principal never inherits RBAC and can never reach admin.
 *
 * SCOPE CHOICE: `AgentTokenScope` tiers (`agent:worktree`, `agent:check`,
 * `agent:commit`, `agent:finalize`, `agent:tickets`) gate the agent-API
 * mutation surfaces via `requireAgentScope`'s exact-tier check. This
 * bridge deliberately does NOT gate on tier: the project shapes (reads
 * and the D-5 enrolment writes) are already confined to the token's OWN
 * worktree rows — the narrowest scope available — so any valid `llra_`
 * tier may use them, with per-request project-scope checks in the
 * handlers. Gating on a tier would invent a mapping no evidence supports.
 */
import type { Kysely, } from "kysely";
import {
  AGENT_TOKEN_PREFIX,
  type ResolvedAgentToken,
  verifyAgentToken,
} from "../../agent/api/auth";
import type { DB, } from "../../db/schema";
import { principalKind, } from "../principal-kind";
import { isScopedProjectPath, } from "../require-auth-guard";
import type { RequestContext, } from "../types";
import { createRequestContext, } from "../types";
import { extractBearerToken, } from "./token";

/** Outcome of the agent-token branch of the auth chain. */
export type AgentTokenAuthResult =
  | { kind: "not-agent-token" }
  | { kind: "rejected" }
  | { kind: "resolved"; token: ResolvedAgentToken };

/**
 * Resolve the presented bearer as an agent token, or defer to the JWT
 * chain. Only an `llra_` bearer ON a scoped project shape engages the
 * bridge: every other bearer (or an `llra_` bearer off those shapes)
 * returns `not-agent-token` and the caller proceeds untouched. On-path,
 * a bearer the verifier refuses (unknown/revoked/expired) is `rejected`
 * so the caller fails closed instead of downgrading.
 * @param opts - request + database handle
 * @returns the branch outcome
 */
export async function resolveAgentTokenAuth(opts: {
  request: Request;
  database: Kysely<DB>;
},): Promise<AgentTokenAuthResult> {
  const bearer = extractBearerToken(opts.request,);
  if (bearer === null || !bearer.startsWith(AGENT_TOKEN_PREFIX,)) {
    return { kind: "not-agent-token", };
  }

  if (!isScopedProjectPath(new URL(opts.request.url,).pathname,)) {
    return { kind: "not-agent-token", };
  }

  const token = await verifyAgentToken(opts.database, bearer,);
  if (token === null) {
    return { kind: "rejected", };
  }

  return { kind: "resolved", token, };
}

/**
 * Build the external-agent RequestContext for a resolved agent token.
 * @param token - the verified token row (id + validated scope tier)
 * @returns the RequestContext for the external-agent principal
 */
export function agentTokenContext(token: ResolvedAgentToken,): RequestContext {
  return createRequestContext({
    // No issuing user exists on an `agent_tokens` row; attribute to the
    // token id itself (the RSI commit-route precedent). Never an admin:
    // userRole stays null and scope comes solely from rsi rows.
    userId: token.id,
    userRole: null,
    sessionId: null,
    // Server-side, never client-asserted: a verified `agent_tokens` row
    // IS the external-agent credential evidence.
    principalKind: principalKind("external-agent",),
    credentialId: token.id,
    credentialName: null,
    credentialScope: token.scope,
  },);
}
