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
import { isAbsolute, sep, sep as pathSep, } from "node:path";
import { runGit, } from "../../../harness/run-context";
import { resolveWithinScope, } from "../../../harness/scope-path";
import { type PrincipalKind, } from "../../../middleware/principal-kind";
import {
  isUnderConfiguredTreeDir,
  isValidWorktreeRoot,
  parseWorktreePorcelain,
  readConfiguredTreeDir,
  worktreeBasename,
} from "./worktree-roots";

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

/** Detector for the repo worktree root; "" or a throw signals failure. */
type RepoRootDetector = () => string;

/** The real detector: the enclosing git worktree toplevel, no cwd fallback. */
const defaultRepoRootDetector: RepoRootDetector = () => runGit(["rev-parse", "--show-toplevel",],);

/** Active detector. Test-only seam replaces it; null restores the default. */
let repoRootDetector: RepoRootDetector = defaultRepoRootDetector;

/**
 * Memoized repo root — the process never changes repos mid-run (mirrors
 * worktree-scope's `detectedRoot`). Only a successful detection is cached;
 * a failure retries on the next call so a transient git failure never wedges.
 */
let detectedRepoRoot: string | null = null;
/**
 * Replace the repo-root detector. Test-only seam (mirrors
 * worktree-scope's `setScopeRootDetectorForTests`). Also clears the memo so
 * every seam swap re-detects — that reset is what keeps the tests isolated.
 * @param detector - replacement detector, or null to restore the default
 */
export function setRepoScopeRootDetectorForTests(detector: (() => string) | null,): void {
  repoRootDetector = detector ?? defaultRepoRootDetector;
  detectedRepoRoot = null;
}

/**
 * Detect the repo worktree root; "" on any failure. The root is memoized
 * after the first successful detection — one detector invocation per process
 * instead of one per call; failures are never cached.
 * @returns the absolute repo root, or "" when git fails.
 */
function detectRepoRoot(): string {
  if (detectedRepoRoot !== null) { return detectedRepoRoot; }

  let detected = "";
  try {
    detected = repoRootDetector().trim();
  } catch {
    return "";
  }

  if (detected !== "") { detectedRepoRoot = detected; }

  return detected;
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
export function isUnderTreeDir(
  root: string,
  resolved: string,
  separator: string = pathSep,
  treeDir: string = "tree",
): boolean {
  return isUnderConfiguredTreeDir(root, resolved, treeDir, separator,);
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
        // Sibling placement: an ABSOLUTE assigned path outside the repo root
        // may still be admitted below — but only via porcelain registration.
        // A relative escape never reaches this fallback (cwd-relative realpath
        // could resolve a different directory than the caller meant).
        if (!isAbsolute(assigned,)) {
          return {
            ok: false,
            code: "agent_worktree_invalid",
            message: `assigned worktree "${assigned}" escapes the repo root`,
          };
        }

        try {
          realRepoRoot = await realpath(repoRoot,);
          resolved = await realpath(assigned,);
        } catch {
          return {
            ok: false,
            code: "agent_worktree_invalid",
            message: `assigned worktree "${assigned}" escapes the repo root`,
          };
        }
      }

      const treeDir = readConfiguredTreeDir(realRepoRoot,);
      const registered = await isRegisteredWorktree(repoRoot, resolved,);
      if (!isValidWorktreeRoot({ canonicalRepoRoot: realRepoRoot, root: resolved, registered, treeDir, },)) {
        return {
          ok: false,
          code: "agent_worktree_invalid",
          message:
            `assigned worktree "${assigned}" is neither under the repo's tree/ directory nor a registered worktree`,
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

/** Porcelain listing for one repo root, via the test seam when installed. */
function listWorktrees(repoRoot: string,): string {
  const lister = turnWorktreeListers.get(repoRoot,);
  return lister ? lister(repoRoot,) : runGit(["worktree", "list", "--porcelain",], repoRoot,);
}

/**
 * True when `resolved` (already realpath'd) equals the realpath of a
 * porcelain-registered NON-master worktree. Any probe failure is simply
 * "not registered" — the tree-dir check remains the fallback admission.
 */
async function isRegisteredWorktree(repoRoot: string, resolved: string,): Promise<boolean> {
  let entries: ReturnType<typeof parseWorktreePorcelain>;
  try {
    entries = parseWorktreePorcelain(listWorktrees(repoRoot,),);
  } catch {
    return false;
  }

  for (const entry of entries) {
    if (entry.isMaster) { continue; }
    try {
      if (await realpath(entry.path,) === resolved) { return true; }
    } catch {
      // A prunable/broken registration cannot admit a scope root.
    }
  }

  return false;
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
  treeDir: string = "tree",
): boolean {
  return isUnderConfiguredTreeDir(canonicalRepoRoot, root, treeDir, separator,);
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
    porcelain = listWorktrees(repoRoot,);
  } catch {
    return denyTurnWorktree("repo_root_unresolved", `cannot list worktrees at repo root "${repoRoot}"`,);
  }

  let candidate: string | undefined;
  let branch = worktreeRef;
  // Match on branch name OR path basename (sibling placement: the dir stays a
  // single-segment ref even where the branch is a lane-prefixed name). The
  // master checkout still cannot resolve: isValidWorktreeRoot below refuses
  // root === canonicalRepoRoot, exactly as the old tree/ confinement did.
  for (const entry of parseWorktreePorcelain(porcelain,)) {
    if (entry.branch === worktreeRef || worktreeBasename(entry.path,) === worktreeRef) {
      candidate = entry.path;
      if (entry.branch) { branch = entry.branch; }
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

  // Registered by construction (the candidate came from a non-master
  // porcelain stanza); the tree-dir arm keeps legacy layouts admitted even
  // if a future lister shape changes. Unregistered paths never reach here:
  // they have no stanza to match.
  const treeDir = readConfiguredTreeDir(canonicalRepoRoot,);
  if (!isValidWorktreeRoot({ canonicalRepoRoot, root, registered: true, treeDir, },)) {
    return denyTurnWorktree(
      "worktree_denied",
      `worktree "${worktreeRef}" is not a registered worktree under the canonical tree/ directory`,
    );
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
