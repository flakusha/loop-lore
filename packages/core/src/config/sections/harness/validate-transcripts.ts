// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness/validate-transcripts.ts — transcript import validation

import { type Stats, statSync, } from "node:fs";
import { isAbsolute, resolve, } from "node:path";
import {
  HARNESS_TRANSCRIPT_SOURCE_KINDS,
  type HarnessTranscriptsConfig,
  type HarnessTranscriptSourceConfig,
} from "../../schema/harness";
import { HARNESS_TRANSCRIPT_MAX_BYTES_CEILING, } from "./defaults.js";

/**
 * Validate `harness.transcripts` after defaults are applied.
 * Absence means disabled. When enabled, sources must be allowlisted, roots
 * absolute/existing dirs with no traversal, and caps bounded.
 * @param transcripts - the `harness.transcripts` sub-config to check
 * @throws {Error} If the config is malformed or unsafe.
 */
export function validateHarnessTranscripts(transcripts: HarnessTranscriptsConfig | undefined,): void {
  if (!transcripts || !transcripts.enabled) { return; }
  if (typeof transcripts.enabled !== "boolean") {
    throw new Error("harness.transcripts.enabled must be a boolean",);
  }

  if (
    !Number.isInteger(transcripts.maxBytes,) || transcripts.maxBytes <= 0 ||
    transcripts.maxBytes > HARNESS_TRANSCRIPT_MAX_BYTES_CEILING
  ) {
    throw new Error(
      `harness.transcripts.maxBytes must be a positive integer <= ${HARNESS_TRANSCRIPT_MAX_BYTES_CEILING}`,
    );
  }

  if (!Number.isInteger(transcripts.maxTurns,) || transcripts.maxTurns <= 0 || transcripts.maxTurns > 10_000) {
    throw new Error("harness.transcripts.maxTurns must be a positive integer <= 10000",);
  }

  const redaction = transcripts.redaction;
  if (!redaction || typeof redaction !== "object") {
    throw new Error("harness.transcripts.redaction is required",);
  }

  if (redaction.mode !== "strict") {
    throw new Error('harness.transcripts.redaction.mode must be "strict"',);
  }

  if (redaction.redactSecrets !== true) {
    throw new Error("harness.transcripts.redaction.redactSecrets must be true",);
  }

  if (redaction.redactAbsoluteHomePaths !== true) {
    throw new Error("harness.transcripts.redaction.redactAbsoluteHomePaths must be true",);
  }

  if (!Array.isArray(transcripts.sources,)) {
    throw new Error("harness.transcripts.sources must be an array",);
  }

  const seenKinds = new Set<string>();
  for (const source of transcripts.sources as HarnessTranscriptSourceConfig[]) {
    validateTranscriptSource(source, seenKinds,);
  }
}

/**
 * Validate one external transcript source entry.
 * @param source - source config
 * @param seenKinds - kinds already observed (for duplicate detection)
 * @throws {Error} If the source is malformed or unsafe.
 */
function validateTranscriptSource(source: HarnessTranscriptSourceConfig, seenKinds: Set<string>,): void {
  if (!source || typeof source !== "object") {
    throw new Error("harness.transcripts.sources[] entry must be an object",);
  }

  if (!HARNESS_TRANSCRIPT_SOURCE_KINDS.includes(source.kind,)) {
    throw new Error(
      `harness.transcripts.sources[]: unknown kind "${String((source as { kind?: unknown }).kind,)}" (allowed: ${
        HARNESS_TRANSCRIPT_SOURCE_KINDS.join(", ",)
      })`,
    );
  }

  if (seenKinds.has(source.kind,)) {
    throw new Error(`harness.transcripts.sources: duplicate source kind "${source.kind}"`,);
  }

  seenKinds.add(source.kind,);
  if (typeof source.enabled !== "boolean") {
    throw new Error(`harness.transcripts.sources["${source.kind}"].enabled must be a boolean`,);
  }

  if (!Array.isArray(source.roots,)) {
    throw new Error(`harness.transcripts.sources["${source.kind}"].roots must be an array`,);
  }

  const seenRoots = new Set<string>();
  for (const root of source.roots) {
    validateTranscriptRoot(source.kind, root, seenRoots,);
  }
}

/**
 * Validate one transcript root path: absolute, no traversal, existing directory.
 * Realpath confinement is enforced again at use time.
 * @param kind - source kind (for the error message)
 * @param root - configured root path
 * @param seenRoots - roots already observed for this source
 * @throws {Error} If the root is malformed or unsafe.
 */
function validateTranscriptRoot(kind: string, root: string, seenRoots: Set<string>,): void {
  if (typeof root !== "string" || root.trim() === "") {
    throw new Error(`harness.transcripts.sources["${kind}"].roots must contain non-empty paths`,);
  }

  if (!isAbsolute(root,)) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots must be absolute (got "${root}")`,);
  }

  if (root.split(/[\\/]+/,).includes("..",)) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots must not contain ".." traversal (got "${root}")`,);
  }

  const resolved = resolve(root,);
  if (seenRoots.has(resolved,)) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots contains duplicate root "${root}"`,);
  }

  seenRoots.add(resolved,);
  let stats: Stats;
  try {
    stats = statSync(resolved,);
  } catch {
    throw new Error(
      `harness.transcripts.sources["${kind}"].roots entry "${root}" does not exist (resolved to "${resolved}")`,
    );
  }

  if (!stats.isDirectory()) {
    throw new Error(`harness.transcripts.sources["${kind}"].roots entry "${root}" is not a directory`,);
  }
}
