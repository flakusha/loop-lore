// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 280
// The shared ref guard and the platform-separator tree/ checks add a few code
// lines; splitting the security resolver is out of scope.

/**
 * repo-access/principal-scope.ts — principal-aware scope-root resolution
 * (epic-harness-rsi-repo-access, "Scope-root resolution" + trust boundary).
 *
 * TRUST BOUNDARY: a principal is NEVER caller-supplied. Tool params, chat
 * context, and request bodies cannot assert one — the ONLY constructor input
 * here is the server-resolved principal the auth seam minted
 * (`RequestContext.principalKind`, middleware/types.ts). The AC "a
 * param-supplied principal is ignored" is structural: `assertParamsWithinPrincipalScope`
 * takes the principal as an ARGUMENT and never reads a principal-shaped key
 * out of `params` (asserted in tests).
 *
 * Root resolution per principal kind (epic-verbatim):
 *  - `user` / `user-worktree`: pass-through — the explicit `root` param is
 *    trusted (today's behavior) until project spaces land (epic
 *    project-spaces is the hard prerequisite for the real user resolver;
 *    PROVISIONAL per DECISIONS §5 Q5). Absent root = deny, fail-closed.
 *  - `internal-service`: the repo worktree root (git toplevel) — the only
 *    principal that may touch `src/`, `.plan/`, migrations, workflows.
 *    Git detection failure denies (no cwd fallback: guessing a repo root for
 *    the repo-root tier would fail OPEN).
 *  - `external-agent`: confined to its assigned agent worktree
 *    (`tree/agent-<id>/`), never the repo root. The assigned worktree is
 *    required server-side context, must realpath-resolve under
 *    `<repoRoot>/tree/`, and an absent/escaping path denies.
 */
import { realpath, } from "node:fs/promises";
import { sep, sep as pathSep, } from "node:path";
import { runGit, } from "../../../harness/run-context";
import {
  assertParamsWithinScope,
  resolveWithinScope,
} from "../../../harness/worktree-scope";
import { type PrincipalKind, } from "../../../middleware/principal-kind";

/**
 * A server-resolved principal, shaped for repo-access decisions. Minted only
 * from verified credential evidence at the auth seam; never from tool params.
 */
export interface RepoAccessPrincipal {
  /** The principal kind resolved server-side (closed vocabulary). */
  readonly kind: PrincipalKind;
  /** Attributed user id, when the credential carries one. */
  readonly userId: string | null;
  /**
   * The credential id the principal was resolved from, when the credential
   * carries one. Scopes an approval to the credential that asked for it.
   */
  readonly credentialId?: string | null;
  /**
   * The agent worktree assigned to this principal (`tree/agent-<id>/`),
   * server-side spawn context. Required for `external-agent`; ignored for
   * every other kind.
   */
  readonly agentWorktree?: string;
  /**
   * The harness thread this principal is bound to (the thread's subject).
   * Server-resolved, never caller-supplied: it rides the escalation audit
   * row so a reviewer can attribute the request to the thread.
   */
  readonly threadId?: string | null;
}

/** Success: the resolved scope root plus what it was derived from. */
export type RepoScopeResolution =
  | { ok: true; root: string; basis: "repo-root" | "explicit" | "agent-worktree" }
  | {
    ok: false;
    code: "root_unresolved" | "root_required" | "agent_worktree_required" | "agent_worktree_invalid";
    message: string;
  };

/** Inputs for {@link assertParamsWithinPrincipalScope}. */
export interface PrincipalScopeInput {
  /** Tool name, for the underlying scope guard's escalation log line. */
  toolName: string;
  /** The SERVER-RESOLVED principal; never taken from params. */
  principal: RepoAccessPrincipal;
  /** Handler parameters; only path-named string values are inspected. */
  params: Record<string, unknown>;
  /** Explicit root for user-kind pass-through (until project spaces land). */
  explicitRoot?: string;
}

/** Detector for the repo worktree root; "" or a throw signals failure. */
type RepoRootDetector = () => string;

/** The real detector: the enclosing git worktree toplevel, no cwd fallback. */
const defaultRepoRootDetector: RepoRootDetector = () => runGit(["rev-parse", "--show-toplevel",],);

/** Active detector. Test-only seam replaces it; null restores the default. */
let repoRootDetector: RepoRootDetector = defaultRepoRootDetector;

/**
 * Replace the repo-root detector. Test-only seam (mirrors
 * worktree-scope's `setScopeRootDetectorForTests`).
 * @param detector - replacement detector, or null to restore the default
 */
export function setRepoScopeRootDetectorForTests(detector: (() => string) | null,): void {
  repoRootDetector = detector ?? defaultRepoRootDetector;
}

/**
 * Detect the repo worktree root; "" on any failure.
 * @returns the absolute repo root, or "" when git fails.
 */
function detectRepoRoot(): string {
  try {
    return repoRootDetector().trim();
  } catch {
    return "";
  }
}

/**
 * Strict `tree/` confinement for an assigned agent worktree: `resolved` must
 * sit under `<root>/tree/` using the platform separator (`realpath` yields
 * `\` on Windows, so a literal `/` prefix denied every scope there).
 * The separator is a parameter so the Windows shape is testable on Linux CI.
 * NOTE: the turn-worktree site (`resolveTurnWorktreeRoot`) uses
 * `isUnderCanonicalTreeDir`; keep both helpers — no literal-prefix site.
 * @param root - canonical (realpath) repo root
 * @param resolved - canonical assigned worktree path
 * @param separator - path separator to use (defaults to the platform one)
 * @returns true when `resolved` is strictly under `<root>/tree/`
 */
export function isUnderTreeDir(root: string, resolved: string, separator: string = pathSep,): boolean {
  return resolved.startsWith(root + separator + "tree" + separator,);
}

/**
 * Resolve the scope root for one server-resolved principal (see the module
 * doc for the per-kind table). Denies are VALUES — never throws.
 * @param principal - the server-resolved principal
 * @param explicitRoot - explicit root for user-kind pass-through
 * @returns the resolution; `ok: false` with a typed code on every refusal
 */
export async function resolveScopeRoot(
  principal: RepoAccessPrincipal,
  explicitRoot?: string,
): Promise<RepoScopeResolution> {
  switch (principal.kind) {
    case "user":
    case "user-worktree": {
      // Pass-through-until-spaces (PROVISIONAL, epic DECISIONS §5 Q5): the
      // explicit root is the current behavior. Absent = deny — a principal
      // without a root never falls back to process cwd (that would widen
      // user scope beyond what the caller declared).
      if (explicitRoot === undefined || explicitRoot === "") {
        return {
          ok: false,
          code: "root_required",
          message: `principal kind "${principal.kind}" needs an explicit root until project spaces land`,
        };
      }

      return { ok: true, root: explicitRoot, basis: "explicit", };
    }

    case "internal-service": {
      const root = detectRepoRoot();
      if (root === "") {
        return {
          ok: false,
          code: "root_unresolved",
          message: "git toplevel detection failed; refusing repo-root scope (no cwd fallback)",
        };
      }

      return { ok: true, root, basis: "repo-root", };
    }

    case "external-agent": {
      const assigned = principal.agentWorktree;
      if (assigned === undefined || assigned === "") {
        return {
          ok: false,
          code: "agent_worktree_required",
          message:
            "external-agent principals are confined to an assigned agent worktree; none was provided server-side",
        };
      }

      const repoRoot = detectRepoRoot();
      if (repoRoot === "") {
        return {
          ok: false,
          code: "root_unresolved",
          message: "git toplevel detection failed; refusing to validate the agent worktree",
        };
      }

      // Symlink-safe resolve under the repo root first (throws on escape),
      // then the tighter confinement: agent worktrees live in `tree/` only.
      // The confinement compares against the CANONICAL repo root (realpath)
      // so a symlinked checkout cannot smuggle a `tree/` prefix past it.
      // Sequential awaits BY DESIGN (no-restricted-syntax: no Promise.all —
      // both rejections mean the same refusal, order is irrelevant).
      let realRepoRoot: string;
      let resolved: string;
      try {
        realRepoRoot = await realpath(repoRoot,);
        resolved = await resolveWithinScope(repoRoot, assigned,);
      } catch {
        return {
          ok: false,
          code: "agent_worktree_invalid",
          message: `assigned worktree "${assigned}" escapes the repo root`,
        };
      }

      if (!isUnderTreeDir(realRepoRoot, resolved,)) {
        return {
          ok: false,
          code: "agent_worktree_invalid",
          message: `assigned worktree "${assigned}" is not under the repo's tree/ directory`,
        };
      }

      return { ok: true, root: resolved, basis: "agent-worktree", };
    }

    default: {
      // Unreachable over the closed kind set (all four kinds are cased above)
      // — kept so an unknown kind FAILS CLOSED instead of resolving a root.
      return {
        ok: false,
        code: "root_unresolved",
        message: `unknown principal kind "${principal.kind}"; refusing scope resolution`,
      };
    }
  }
}

/**
 * Guard every path-bearing parameter of one tool invocation against the
 * root the SERVER-RESOLVED principal is entitled to. Delegates the path
 * walk to the existing worktree-scope guard; this wrapper contributes only
 * the per-kind root resolution. A `principal`-shaped key inside `params` is
 * inert data — it is never read (the AC: a param-supplied principal is
 * ignored).
 * @param input - see {@link PrincipalScopeInput}.
 * @returns the resolution result; `ok: false` when the root itself was
 *   refused (the caller audits + denies).
 * @throws {PathOutsideScopeError} When a path escapes the resolved root
 *   (rethrown from the underlying guard; escalation stays default-deny).
 */
export async function assertParamsWithinPrincipalScope(
  input: PrincipalScopeInput,
): Promise<RepoScopeResolution> {
  const resolution = await resolveScopeRoot(input.principal, input.explicitRoot,);
  if (!resolution.ok) {
    return resolution;
  }

  await assertParamsWithinScope({
    toolName: input.toolName,
    params: input.params,
    root: resolution.root,
    // The thread-bound subject rides the escalation audit line.
    subject: input.principal.threadId ?? undefined,
  },);

  return resolution;
}

/**
 * One turn's worktree selection. `worktreeRef` is a BARE branch/worktree id,
 * never a filesystem path — the server resolves and confines it.
 */
export interface TurnWorktreeRootInput {
  /** The server-resolved principal the turn is attributed to. */
  principal: RepoAccessPrincipal;
  /** Bare branch/worktree ref (single path segment). */
  worktreeRef: string;
  /** Canonical repo root; the server cwd by default. */
  repoRoot?: string;
}

/** A resolved turn worktree, or a typed refusal (never a throw). */
export type TurnWorktreeRootResolution =
  | { ok: true; root: string; branch: string }
  | {
    ok: false;
    code: "worktree_ref_invalid" | "worktree_not_found" | "worktree_denied" | "repo_root_unresolved";
    message: string;
  };

/** Worktree list seam; the real lister shells out to git at the repo root. */
type WorktreeLister = (repoRoot: string,) => string;

/** Test-only replacements, keyed by the repo root they answer for. */
const turnWorktreeListers = new Map<string, WorktreeLister>();

/**
 * Replace the `git worktree list` seam for one repo root. Test-only.
 * @param lister - replacement lister, or null to remove this root's override
 * @param repoRoot - the root the lister answers for (default process cwd)
 */
export function setTurnWorktreeListerForTests(
  lister: WorktreeLister | null,
  repoRoot: string = process.cwd(),
): void {
  if (lister === null) { turnWorktreeListers.delete(repoRoot,); }
  else { turnWorktreeListers.set(repoRoot, lister,); }
}

/** Single-segment ref: no `/`, no `..`, no absolute or traversal form. */
const TURN_WORKTREE_REF_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;

/**
 * Type guard for a single-segment worktree ref — the shared authority for
 * grant writes and lookups, using the same pattern as the path resolver.
 * @param ref - unknown caller input
 * @returns true when ref is a usable bare worktree ref
 */
export const isTurnWorktreeRef = (ref: unknown,): ref is string =>
  typeof ref === "string" && TURN_WORKTREE_REF_PATTERN.test(ref,);
/** Typed refusal, the only failure shape this resolver returns. */
function denyTurnWorktree(
  code: Exclude<TurnWorktreeRootResolution, { ok: true }>["code"],
  message: string,
): TurnWorktreeRootResolution {
  return { ok: false, code, message, };
}

/** Read one field (`worktree ` or `branch `) from a porcelain stanza. */
function porcelainField(stanza: string, prefix: string,): string | undefined {
  for (const line of stanza.split("\n",)) {
    // A CRLF porcelain line must never leak its `\r` into the candidate path.
    if (line.startsWith(prefix,)) { return line.slice(prefix.length,).replace(/\r$/, "",); }
  }

  return undefined;
}

/**
 * True when a realpath'd worktree root sits strictly under the canonical
 * `tree/` directory. Both sides are `realpath()` results, so the separator
 * must be the PLATFORM one: a literal `/` prefix never matched a Windows
 * `realpath` and denied every worktree there.
 * @param canonicalRepoRoot - realpath of the repo root
 * @param root - realpath of the candidate worktree
 * @param separator - path separator; defaults to the platform's
 * @returns true when the root is below `<canonicalRepoRoot>/tree/`
 */
export function isUnderCanonicalTreeDir(
  canonicalRepoRoot: string,
  root: string,
  separator: string = sep,
): boolean {
  return root.startsWith(`${canonicalRepoRoot}${separator}tree${separator}`,);
}

/**
 * Resolve a turn's worktree root from a bare ref, without ever trusting a
 * caller-supplied path. `git worktree list --porcelain` at the canonical repo
 * root supplies the candidate; `realpath` and strict `tree/` confinement
 * reject symlinks and every path outside the giwt worktree convention.
 * Authorization is per principal kind: an authenticated service may use any
 * canonical worktree, while user/agent principals need an explicit assignment
 * that matches the candidate. Unknown kinds fail closed. Refusals are VALUES.
 * @param input - the server-resolved principal and the bare worktree ref
 * @returns the resolved root plus canonical branch, or a typed refusal
 */
export async function resolveTurnWorktreeRoot(
  input: TurnWorktreeRootInput,
): Promise<TurnWorktreeRootResolution> {
  const { principal, worktreeRef, } = input;
  if (!TURN_WORKTREE_REF_PATTERN.test(worktreeRef,)) {
    return denyTurnWorktree("worktree_ref_invalid", `worktree ref "${worktreeRef}" is not a single segment`,);
  }

  const repoRoot = input.repoRoot ?? process.cwd();
  let canonicalRepoRoot: string;
  let porcelain: string;
  try {
    canonicalRepoRoot = await realpath(repoRoot,);
    const lister = turnWorktreeListers.get(repoRoot,);
    porcelain = lister
      ? lister(repoRoot,)
      : runGit(["worktree", "list", "--porcelain",], repoRoot,);
  } catch {
    return denyTurnWorktree("repo_root_unresolved", `cannot list worktrees at repo root "${repoRoot}"`,);
  }

  let candidate: string | undefined;
  let branch = worktreeRef;
  for (const stanza of porcelain.split(/\n\s*\n/,)) {
    const path = porcelainField(stanza, "worktree ",);
    const ref = porcelainField(stanza, "branch ",);
    const segments = path?.split("/",) ?? [];
    const treeBasename = segments.length >= 2 &&
      segments[segments.length - 2] === "tree" &&
      segments[segments.length - 1] === worktreeRef;

    if (ref === `refs/heads/${worktreeRef}` || treeBasename) {
      candidate = path;
      if (ref?.startsWith("refs/heads/",)) { branch = ref.slice("refs/heads/".length,); }
      break;
    }
  }

  if (candidate === undefined) {
    return denyTurnWorktree("worktree_not_found", `no worktree matches ref "${worktreeRef}"`,);
  }

  let root: string;
  try {
    root = await realpath(candidate,);
  } catch {
    return denyTurnWorktree("worktree_not_found", `worktree "${worktreeRef}" cannot be resolved`,);
  }

  if (!isUnderCanonicalTreeDir(canonicalRepoRoot, root,)) {
    return denyTurnWorktree("worktree_denied", `worktree "${worktreeRef}" is not under the canonical tree/ directory`,);
  }

  // ponytail: no shareability/ownership store exists yet (worktree-scope.ts:
  // 217-221), so an assigned worktree is the only explicit user/agent scope
  // and the service tier is trusted to keep within tree/. Upgrade path:
  // consult the approvals store before admitting a cross-user worktree.
  switch (principal.kind) {
    case "internal-service":
      break;
    case "user":
    case "user-worktree":
    case "external-agent": {
      const assigned = principal.agentWorktree;
      if (assigned === undefined || assigned === "") {
        return denyTurnWorktree(
          "worktree_denied",
          `principal kind "${principal.kind}" needs an explicit worktree scope`,
        );
      }

      let assignedRoot: string;
      try {
        assignedRoot = await realpath(assigned,);
      } catch {
        return denyTurnWorktree("worktree_denied", "the assigned worktree cannot be resolved",);
      }

      if (assignedRoot !== root) {
        return denyTurnWorktree(
          "worktree_denied",
          `worktree "${worktreeRef}" is not the principal's assigned worktree`,
        );
      }

      break;
    }

    default:
      return denyTurnWorktree(
        "worktree_denied",
        `unknown principal kind "${principal.kind}"; refusing worktree access`,
      );
  }

  return { ok: true, root, branch, };
}
