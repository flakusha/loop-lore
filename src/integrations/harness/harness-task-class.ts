// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Pure task-class decisions for harness dispatch: which tier pool a declared
 * class prefers, and whether a free model may serve review/grading work.
 * No I/O, no vendor lists, no flags — every result is a tagged verdict.
 */
import type { HarnessTaskClass, } from "../../generation/routing/task-signal";

/** Where a declared class routes. `unspecified` defers to today's defaults. */
export type TaskClassTierVerdict =
  | { kind: "good"; taskClass: HarnessTaskClass }
  | { kind: "fast"; taskClass: HarnessTaskClass }
  | { kind: "unspecified" };

/** Evidence a caller already gathered; this module never fetches any. */
export interface FreeReviewEvidence {
  confidence: number;
  sampleCount: number;
}

/** Admission verdict for a free model on review/grading work. */
export type FreeReviewVerdict =
  | { kind: "not-applicable" }
  | { kind: "denied"; taskClass: HarnessTaskClass; reason: "free_review_default_off" }
  | { kind: "admitted"; taskClass: HarnessTaskClass; evidence: FreeReviewEvidence };

// ponytail: two fixed floors mirror characteristics.ts (DEFAULT_MIN_CONFIDENCE
// and DEFAULT_MIN_SAMPLES). That module does not export them and widening it is
// outside this lane. Add a shared exported constant when a third consumer needs them.
const MIN_CONFIDENCE = 0.5;
const MIN_SAMPLES = 5;

const GOOD_TIER_CLASSES: Readonly<Partial<Record<HarnessTaskClass, true>>> = {
  planning: true,
  design: true,
  review: true,
  grading: true,
};

const FREE_FLOOR_CLASSES: Readonly<Partial<Record<HarnessTaskClass, true>>> = {
  review: true,
  grading: true,
};

/**
 * Decide the preferred pool for a declared class. Absent means "don't decide":
 * the caller keeps its existing task-type default.
 * @param taskClass - declared harness work class, or undefined
 * @returns a tagged tier verdict
 */
export function tierVerdictForTaskClass(taskClass: HarnessTaskClass | undefined,): TaskClassTierVerdict {
  if (taskClass === undefined) { return { kind: "unspecified", }; }
  return { kind: GOOD_TIER_CLASSES[taskClass] === true ? "good" : "fast", taskClass, };
}

/**
 * Gate a free model out of review/grading work unless the caller supplies
 * evidence clearing both floors. Paid models and other classes are unaffected.
 * @param taskClass - declared harness work class, or undefined
 * @param free - the already-resolved free fact (null = unknown)
 * @param evidence - shadow-grading evidence, or undefined when none exists
 * @returns a tagged admission verdict
 */
export function freeReviewFloor(
  taskClass: HarnessTaskClass | undefined,
  free: boolean | null,
  evidence: FreeReviewEvidence | undefined,
): FreeReviewVerdict {
  if (taskClass === undefined || FREE_FLOOR_CLASSES[taskClass] !== true || free !== true) {
    return { kind: "not-applicable", };
  }

  if (
    !evidence || !Number.isFinite(evidence.confidence,) || evidence.confidence < MIN_CONFIDENCE ||
    !Number.isFinite(evidence.sampleCount,) || evidence.sampleCount < MIN_SAMPLES
  ) {
    return { kind: "denied", taskClass, reason: "free_review_default_off", };
  }

  return { kind: "admitted", taskClass, evidence, };
}
