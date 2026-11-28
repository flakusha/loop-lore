// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Kind-aware honkbox artifact selection.
 *
 * honkbox tags every emitted artifact with a producer kind (`image`, `model`,
 * `preview`, `map`) and marks one artifact of the job `primary`. A job that
 * emits several images marks only the FIRST one primary, so selection groups
 * the frames of ONE kind: the kind the caller asks for, else the kind of the
 * primary frame. Frames whose kind the asset store cannot consume are never
 * part of a group — the store refuses them instead of writing them as an
 * image. A job whose frames carry no kind metadata keeps the legacy
 * single-frame selection.
 */

import type { AssetType as AssetTypeT, } from "../../db/enums";

/** The selection metadata one job frame carries. */
export interface HonkboxArtifactFrame {
  readonly event: string;
  readonly artifactId?: string;
  readonly artifactKind?: string;
  readonly artifactIndex?: number;
  readonly artifactPrimary?: boolean;
}

/** How the asset store consumes one producer artifact kind. */
export interface HonkboxArtifactKindRule {
  /** Asset type the artifact is stored as. */
  readonly assetType: AssetTypeT;
  /** MIME family the artifact's content type must belong to. */
  readonly mimePrefix: string;
}

/**
 * Kinds the asset store can consume, keyed by the producer's artifact kind.
 *
 * `map` is deliberately absent: it carries Blender texture maps (PNG) and raw
 * image-ops maps (EXR) — neither is a deliverable the store can serve, and an
 * EXR stored as an image hands the chat a file it cannot decode.
 */
export const HONKBOX_ARTIFACT_KIND_RULES: Readonly<Record<string, HonkboxArtifactKindRule>> = {
  image: { assetType: "image", mimePrefix: "image/", },
  preview: { assetType: "image", mimePrefix: "image/", },
  model: { assetType: "model", mimePrefix: "model/", },
};

/** @param kind - producer artifact kind
 * @returns the storage rule, or undefined when the store cannot consume the kind
 */
export function honkboxArtifactKindRule(kind: string,): HonkboxArtifactKindRule | undefined {
  return Object.hasOwn(HONKBOX_ARTIFACT_KIND_RULES, kind,)
    ? HONKBOX_ARTIFACT_KIND_RULES[kind]
    : undefined;
}

/** Options for {@link selectHonkboxArtifactFrames}. */
export interface SelectHonkboxArtifactFramesOptions {
  /** Explicit artifact id requested by the caller; wins when it matches. */
  readonly artifactId?: string;
  /** Producer kind to ingest; defaults to the kind of the primary frame. */
  readonly artifactKind?: string;
}

/** The legacy single-frame winner: primary, then lowest index, then first.
 * @param candidates - result frames that carry an artifact id
 * @returns the winning frame, or undefined when there is none
 */
function legacyWinner<T extends HonkboxArtifactFrame,>(
  candidates: readonly T[],
): T | undefined {
  let first: T | undefined;
  let primary: T | undefined;
  let lowest: T | undefined;
  let lowestIndex = Number.POSITIVE_INFINITY;
  for (const frame of candidates) {
    first ??= frame;
    if (frame.artifactPrimary === true) {
      primary ??= frame;
      continue;
    }

    const index = frame.artifactIndex ?? Number.POSITIVE_INFINITY;
    if (index < lowestIndex) {
      lowestIndex = index;
      lowest = frame;
    }
  }

  return primary ?? lowest ?? first;
}

/** Order one kind group: the primary frame first, then by emission index.
 * @param group - frames of a single kind
 * @returns the ordered frames
 */
function orderBySelection<T extends HonkboxArtifactFrame,>(group: readonly T[],): T[] {
  return [...group,].sort((a, b,) => {
    const primaryDelta = Number(b.artifactPrimary === true,) - Number(a.artifactPrimary === true,);
    if (primaryDelta !== 0) { return primaryDelta; }

    const indexA = a.artifactIndex ?? Number.POSITIVE_INFINITY;
    const indexB = b.artifactIndex ?? Number.POSITIVE_INFINITY;
    if (indexA === indexB) { return 0; }
    return indexA < indexB ? -1 : 1;
  },);
}

/** Select the result frames of one honkbox job to ingest.
 *
 * Rule, in order: an explicitly requested artifact id, then the kind the
 * caller asked for, then the kind of the frame honkbox marked `primary` (a
 * frame without an index ranks last, then the first result frame). The frames
 * of the selected kind come back primary-first, then by emission index. A job
 * whose frames carry no kind metadata keeps the legacy single-frame
 * selection.
 *
 * @param frames - result frames in emission order
 * @param opts - optional explicit artifact id and kind
 * @returns the selected frames, empty when nothing matches
 */
export function selectHonkboxArtifactFrames<T extends HonkboxArtifactFrame,>(
  frames: readonly T[],
  opts: SelectHonkboxArtifactFramesOptions = {},
): T[] {
  const candidates = frames.filter((frame,) => frame.event === "job_result" && Boolean(frame.artifactId,));

  if (opts.artifactId !== undefined) {
    const exact = candidates.find((frame,) => frame.artifactId === opts.artifactId);
    if (exact) { return [exact,]; }
  }

  const winner = legacyWinner(candidates,);
  if (!winner) { return []; }

  const kind = opts.artifactKind ?? winner.artifactKind;
  if (kind === undefined) { return [winner,]; }

  return orderBySelection(candidates.filter((frame,) => frame.artifactKind === kind),);
}
