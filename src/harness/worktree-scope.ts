// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Worktree scope guard for harness plugin tools.
 *
 * Plugin tools run in-process with full filesystem access; nothing about the
 * plugin loader isolates them (see `src/plugins/tool-policy.ts` for the same
 * honest framing). What this module adds is a *confinement contract* for the
 * path-bearing arguments a tool receives: every such argument is resolved
 * against the harness worktree root and verified — through `fs.realpath` on
 * both sides — to actually land inside it. A symlink that points outside, or
 * a `../` traversal, is rejected rather than silently honoured. A path whose
 * final component does not exist yet is judged through its nearest EXISTING
 * ancestor (realpath'd, missing tail re-appended), so an intermediate
 * directory symlink cannot smuggle a create-path outside the root either.
 *
 * Cross-scope access is never silently denied to a caller that asked for it:
 * a tool context carrying `requestRootChange: true` opts into escalation, and
 * every escalation is written to the structured logger.
 *
 * After root detection, the project metadata manifest is loaded once per root
 * and its audit events are emitted (observability only; see
 * `src/harness/project-metadata/`). Metadata-based guard ENFORCEMENT
 * (shareability ceilings gating scope changes) is NOT wired here — it depends
 * on the out-of-band approvals store (spec §5.1/§5.2).
 *
 * @module worktree-scope
 */
import {
  type RepoAccessPrincipal,
  resolveScopeRoot,
} from "../integrations/harness/repo-access/principal-scope";
import { getChildLogger, type Logger, } from "../logger";
import { notifyScopeRootMetadata, resetMetadataHookForTests, } from "./project-metadata/audit";
import { runGit, } from "./run-context";
import { PathOutsideScopeError, resolveWithinScope, } from "./scope-path";
import { walkStringLeaves, } from "./string-leaves";

// Back-compat surface: the path primitives moved to scope-path.ts so the
// principal resolver can share them without a module cycle.
export { isWithinScope, PathOutsideScopeError, resolveWithinScope, } from "./scope-path";

/**
 * No worktree scope root could be detected and the caller supplied none.
 * Refuses the tool call instead of confining paths to process.cwd(), which
 * for a harness launched outside a checkout would silently mean $HOME or /.
 * Supply an explicit `root` (scope.root) to proceed.
 */
export class ScopeRootUnavailableError extends Error {
  constructor(reason?: string,) {
    super(
      reason === undefined
        ? "cannot detect the harness worktree scope root — run inside a git checkout or pass an explicit scope root"
        : `cannot resolve the harness worktree scope root for this principal: ${reason}`,
    );

    this.name = "ScopeRootUnavailableError";
  }
}

/** Inputs for {@link assertParamsWithinScope}. */
export interface ScopeGuardInput {
  /** Tool name, for the escalation log line. */
  toolName: string;
  /** Handler parameters; every string leaf is checked as a potential path. */
  params: Record<string, unknown>;
  /** Scope root. Defaults to the detected git worktree root; when detection
   * fails (no checkout, git unavailable) the call is refused with
   * {@link ScopeRootUnavailableError} unless a root is passed explicitly. */
  root?: string;
  /**
   * The SERVER-resolved principal this call runs as, when the auth seam
   * minted one. It selects the scope root per principal kind through the
   * repo-access resolver; `root` then only participates for the user kinds
   * (pass-through). A principal-shaped key inside `params` is inert data and
   * is never read. Omitted = back-compat git-toplevel default.
   */
  principal?: RepoAccessPrincipal;
  /** Explicit escalation: allow outside-scope paths and log the crossing. */
  requestRootChange?: boolean;
  /**
   * The thread-bound subject the call is attributed to (a harness thread's
   * id). It rides the escalation audit line so a reviewer can attribute the
   * crossing; it is never a secret.
   */
  subject?: string;
}

/**
 * Guard every string leaf of one tool invocation as a potential path. A
 * plugin handler can pass any argument to `fs`, so a key name is not a
 * security boundary: `content`, `query`, and nested values are resolved too.
 * @param input - see {@link ScopeGuardInput}.
 * @throws {PathOutsideScopeError} When a string escapes the scope, or the
 *   params are too deep to verify, and the call did not set `requestRootChange`.
 * @throws {ScopeRootUnavailableError} When no root was supplied and detection
 *   failed (no checkout or git unavailable), or the server-resolved principal
 *   is not entitled to a root.
 */
export async function assertParamsWithinScope(input: ScopeGuardInput,): Promise<void> {
  const root = input.principal === undefined
    ? input.root ?? detectScopeRoot()
    : await resolvePrincipalScopeRoot(input.principal, input.root,);

  const strings = walkStringLeaves(input.params, 6, false, false,);
  if (strings.truncated) {
    throw new PathOutsideScopeError(root, "params too deep to verify",);
  }

  // Sequential BY DESIGN (not an async-parallelism miss): the FIRST offending
  // path must be the one reported, and escalation warnings keep their
  // parameter order — parallel rejections would make both nondeterministic.
  for (const value of strings.leaves) {
    try {
      await resolveWithinScope(root, value,);
    } catch (error) {
      if (input.requestRootChange === true) {
        logEscalation(input.toolName, paramKeyFor(input.params, value,), value, root, input.subject,);
        continue;
      }

      throw error;
    }
  }
}

/**
 * Scope root for a server-resolved principal, resolved per kind by the
 * repo-access resolver (user/user-worktree pass through `explicitRoot`;
 * internal-service is the repo worktree root; external-agent is confined to
 * its assigned `tree/` worktree).
 * @param principal - server-resolved principal (never from params)
 * @param explicitRoot - explicit root, honoured only for the user kinds
 * @returns the resolved absolute scope root
 * @throws {ScopeRootUnavailableError} When the resolver refuses a root.
 */
async function resolvePrincipalScopeRoot(
  principal: RepoAccessPrincipal,
  explicitRoot: string | undefined,
): Promise<string> {
  const resolution = await resolveScopeRoot(principal, explicitRoot,);
  if (!resolution.ok) {
    throw new ScopeRootUnavailableError(resolution.message,);
  }

  return resolution.root;
}

/** Name the top-level key carrying `value` for the escalation log. */
function paramKeyFor(params: Record<string, unknown>, value: string,): string {
  for (const [key, candidate,] of Object.entries(params,)) {
    if (candidate === value) { return key; }
  }

  return "param";
}

/** Memoized detected worktree root — the process never changes repos mid-run. */
let detectedRoot: string | null = null;

/**
 * Detector for the default scope root. Returning "" or throwing signals
 * detection failure; the caller refuses the tool call, never falling back to
 * the process cwd (D10 A, operator-approved 2026-12-13).
 */
type ScopeRootDetector = () => string;

/** The real detector: the enclosing git worktree root, "" when git fails. */
const defaultScopeRootDetector: ScopeRootDetector = () => runGit(["rev-parse", "--show-toplevel",],);

/** Active detector. Test-only seam replaces it; null restores the default. */
let scopeRootDetector: ScopeRootDetector = defaultScopeRootDetector;

/**
 * Scope root for calls that do not pass one explicitly: the enclosing git
 * worktree root, not the raw process cwd — a harness launched from a
 * subdirectory must still have its paths judged against the worktree, and
 * one launched outside any checkout must not silently gain `$HOME` as its
 * scope. Detection failure refuses the call; callers must pass an explicit
 * `root` instead of relying on process.cwd().
 * @returns Absolute scope root.
 * @throws {ScopeRootUnavailableError} When no root can be detected.
 */
function detectScopeRoot(): string {
  if (detectedRoot !== null) { return detectedRoot; }

  let detected = "";
  try {
    detected = scopeRootDetector();
  } catch {
    // No checkout / no git — fail closed below, never cwd.
  }

  if (detected !== "") {
    detectedRoot = detected;
    // H1 metadata hook (spec §6.2): audit-only — loads `.metadata.toml` once
    // and emits structured events; never affects guard decisions. Guard
    // ENFORCEMENT (shareability ceilings gating scope changes) is deferred
    // until the out-of-band approvals store exists (spec §5.1/§5.2).
    notifyScopeRootMetadata(detectedRoot,);

    return detectedRoot;
  }

  throw new ScopeRootUnavailableError();
}

/** One structured warn per escalated path. Never console — the app logger. */
function logEscalation(
  toolName: string,
  key: string,
  value: string,
  root: string,
  subject?: string,
): void {
  const log = logSource();
  log?.warn("tool escalated outside worktree scope via requestRootChange", {
    tool: toolName,
    param: key,
    path: value,
    root,
    // The thread-bound subject rides the audit line so a reviewer can
    // attribute the crossing to the thread that asked for it. It is absent
    // (not null) when the caller has no thread.
    ...(subject === undefined ? {} : { subject, }),
  },);
}

/**
 * Logger source for escalation lines. Memoized child by default; a test seam
 * because `getChildLogger` children snapshot their transports at creation, so
 * a transport added to the root mid-suite never sees a pre-existing child's
 * entries.
 */
const defaultLogSource: () => Logger | null = () => getChildLogger("harness/worktree-scope",);
let logSource: () => Logger | null = defaultLogSource;

/**
 * Replace the escalation logger source. Test-only seam.
 * @param source - Replacement source, or null-returning to silence.
 */
export function setScopeLogSourceForTests(source: () => Logger | null,): void {
  logSource = source;
}

/**
 * Reinstate the default escalation logger source. Test-only seam: suites
 * that replace the source via {@link setScopeLogSourceForTests} call this in
 * `afterEach`/`finally` so the module never stays silenced for the rest of
 * the process (parallel-safe contract — the module default must survive
 * tests, not be left as a permanently null-returning stub).
 */
export function resetScopeLogSourceForTests(): void {
  logSource = defaultLogSource;
}

/**
 * Forget the detected scope root. Test-only seam: suites exercising root
 * detection reset between tests so a memoized root cannot leak across tests
 * in one process (parallel-safe contract).
 */
export function resetScopeRootForTests(): void {
  detectedRoot = null;
  resetMetadataHookForTests();
}

/**
 * Replace the default-root detector. Test-only seam (mirrors
 * {@link setScopeLogSourceForTests}): lets suites force detection success or
 * failure WITHOUT process-global tricks like chdir. Passing null reinstates
 * the real `git rev-parse --show-toplevel` detector.
 * @param detector - Replacement detector, or null for the default.
 */
export function setScopeRootDetectorForTests(detector: (() => string) | null,): void {
  scopeRootDetector = detector ?? defaultScopeRootDetector;
}
