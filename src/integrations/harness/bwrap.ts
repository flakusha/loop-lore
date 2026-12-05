// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Opt-in OS confinement for harness children: loop-lore owns the bubblewrap
 * argv, the binary is operator-configured, and a missing binary refuses the
 * spawn. This is a wrapper, NOT a claim of full isolation: network stays
 * available (harnesses call providers) and only the profile root is writable.
 *
// TODO(operator, 2026-12-05): landlock needs Linux-specific kernel setup in
// the child before exec (no portable spawn prefix); a dedicated uid needs
// host account/permission provisioning. Both are unimplemented here — bwrap
// is the recommended opt-in seam until either gets an operator-owned host.
 */
import { accessSync, constants, } from "node:fs";

/** Configured bubblewrap binary is not executable — the child must not start. */
export class BubblewrapUnavailableError extends Error {
  /** @param bwrapPath - the configured binary path (never credential material) */
  constructor(bwrapPath: string,) {
    super(`harness OS confinement: bubblewrap at "${bwrapPath}" is not executable; install it or remove bwrapPath`,);
    this.name = "BubblewrapUnavailableError";
  }
}

/** A wrapper was configured without a sandbox root — no cwd fallback. */
export class BubblewrapRootRequiredError extends Error {
  /** No parameters — the message names only the missing configuration. */
  constructor() {
    super("harness OS confinement: bwrapPath requires sandboxRoot (no process.cwd() fallback)",);
    this.name = "BubblewrapRootRequiredError";
  }
}

/** Inputs to the pure argv builder. */
export interface BwrapArgvInput {
  /** Configured bubblewrap binary path. */
  bwrapPath: string;
  /** The one writable directory; also the child's cwd. */
  root: string;
  /** The harness spawn argv being wrapped. */
  command: string[];
}

/**
 * Fail closed when the configured binary is absent or not executable.
 * @param bwrapPath - configured absolute binary path
 * @throws {BubblewrapUnavailableError} when the binary cannot be executed
 */
export function assertBubblewrapAvailable(bwrapPath: string,): void {
  try {
    accessSync(bwrapPath, constants.X_OK,);
  } catch {
    throw new BubblewrapUnavailableError(bwrapPath,);
  }
}

/**
 * Build the bwrap argv without spawning anything (testable seam).
 * @param input - binary path, writable root and the wrapped harness command
 * @returns the complete argv for `spawn`
 */
export function buildBwrapArgv({ bwrapPath, root, command, }: BwrapArgvInput,): string[] {
  return [
    bwrapPath,
    "--ro-bind",
    "/",
    "/",
    "--bind",
    root,
    root,
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--chdir",
    root,
    "--die-with-parent",
    "--",
    ...command,
  ];
}
