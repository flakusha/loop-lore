// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Reference-generation capability matrix + the shared multi-reference
 * request shape (`TASK-reference-capability-matrix-data-model`,
 * `TASK-multi-reference-conditioning-request-model`).
 *
 * Schema and validator only. Records live here as a TS module because
 * `configs/templates/workflows/model-families.yaml` does not exist
 * (deferred behind `epic-model-family-presets.md`); real probed numbers
 * are `TASK-reference-capability-probe-runtime.md`'s job, so every shipped
 * record below is `unprobed` (`probedAt: null`) until that lands.
 *
 * Over-supply rule (decided here, per the request-model ticket): a family
 * with `maxReferences: 1` given 3 references **rejects** with a typed
 * violation. Silent truncation is not an option.
 */

/** Bounded role union for one reference. Role changes graph construction. */
export const REFERENCE_ROLES = [
  "reference",
  "pose_layout",
  "mask",
  "style",
  "identity",
] as const;
export type ReferenceRole = (typeof REFERENCE_ROLES)[number];

/** One ordered reference: a loop-lore asset id (never a filesystem path). */
export interface ReferenceSpec {
  assetId: string;
  role: ReferenceRole;
  order: number;
}

export interface ReferenceCapability {
  family: string;
  /** Null = unprobed unknown, never a permissive default. */
  maxReferences: number | null;
  supportsMask: boolean | null;
  supportsStrength: boolean | null;
  denoiseRange: { min: number; max: number } | null;
  supportsLora: boolean | null;
  resolution: { min: number; max: number; multipleOf: number } | null;
  vramFloorGb: number | null;
  expectedLatencySec: { min: number; max: number } | null;
  probedAt: string | null;
  probedHost: string | null;
}

const unprobed = (family: string,): ReferenceCapability => ({
  family,
  maxReferences: null,
  supportsMask: null,
  supportsStrength: null,
  denoiseRange: null,
  supportsLora: null,
  resolution: null,
  vramFloorGb: null,
  expectedLatencySec: null,
  probedAt: null,
  probedHost: null,
});

/**
 * Shipped records. Only facts stated in `epic-comfyui-plugin.md`'s
 * 2026-07-28 RX 7900 XT session are filled in (Qwen's >20GB real usage);
 * everything else stays null/unprobed rather than invented.
 */
export const REFERENCE_CAPABILITIES: readonly ReferenceCapability[] = [
  { ...unprobed("qwen-image-edit",), vramFloorGb: 20, },
  unprobed("flux-kontext",),
  unprobed("krea-2",),
  unprobed("klein",),
];

export function findReferenceCapability(
  family: string,
): ReferenceCapability | undefined {
  return REFERENCE_CAPABILITIES.find((c,) => c.family === family);
}

/** A family measured at zero support differs from a never-probed family. */
export function isProbed(cap: ReferenceCapability,): boolean {
  return cap.probedAt !== null;
}

export interface ReferenceRequest {
  references: readonly ReferenceSpec[];
  denoise?: number;
  width?: number;
  height?: number;
  requiresMask?: boolean;
  requiresStrength?: boolean;
  requiresLora?: boolean;
}

export interface ReferenceViolation {
  code:
    | "unknown-family"
    | "unprobed-family"
    | "too-many-references"
    | "unsupported-mask"
    | "unsupported-strength"
    | "unsupported-lora"
    | "denoise-out-of-range"
    | "resolution-out-of-range"
    | "invalid-reference";
  family: string;
  /** Declared ceiling (or requirement), when one exists. */
  limit: string;
  supplied: string;
  message: string;
}

/**
 * Validate a reference-edit request against a family's declared capability
 * before any workflow is submitted. An unknown or unprobed family is an
 * explicit rejection, not a permissive default.
 */
export function validateReferenceRequest(
  cap: ReferenceCapability | undefined,
  req: ReferenceRequest,
): ReferenceViolation[] {
  if (!cap) {
    return [
      {
        code: "unknown-family",
        family: "unknown",
        limit: "a declared capability record",
        supplied: `${req.references.length} reference(s)`,
        message: "unknown reference family — no capability record, refusing to guess support",
      },
    ];
  }

  const violations: ReferenceViolation[] = [];
  const fail = (
    code: ReferenceViolation["code"],
    limit: string,
    supplied: string,
  ): void => {
    violations.push({
      code,
      family: cap.family,
      limit,
      supplied,
      message: `${cap.family}: ${code} — limit ${limit}, supplied ${supplied}`,
    },);
  };

  if (!isProbed(cap,)) {
    fail("unprobed-family", "a probed capability record", "unprobed family",);
  }

  for (const ref of req.references) {
    if (!ref.assetId) {
      fail(
        "invalid-reference",
        "a non-empty assetId per reference",
        "empty assetId",
      );
    }
  }

  if (cap.maxReferences !== null && req.references.length > cap.maxReferences) {
    fail(
      "too-many-references",
      `maxReferences ${cap.maxReferences}`,
      `${req.references.length} references`,
    );
  }

  if (req.requiresMask && cap.supportsMask === false) {
    fail("unsupported-mask", "mask support", "mask required",);
  }

  if (req.requiresStrength && cap.supportsStrength === false) {
    fail("unsupported-strength", "strength support", "strength required",);
  }

  if (req.requiresLora && cap.supportsLora === false) {
    fail("unsupported-lora", "LoRA support", "LoRA required",);
  }

  if (
    req.denoise !== undefined &&
    cap.denoiseRange !== null &&
    (req.denoise < cap.denoiseRange.min || req.denoise > cap.denoiseRange.max)
  ) {
    fail(
      "denoise-out-of-range",
      `denoise ${cap.denoiseRange.min}..${cap.denoiseRange.max}`,
      `denoise ${req.denoise}`,
    );
  }

  if (cap.resolution !== null) {
    for (
      const [name, value,] of [
        ["width", req.width,],
        ["height", req.height,],
      ] as const
    ) {
      if (
        value !== undefined &&
        (value < cap.resolution.min ||
          value > cap.resolution.max ||
          value % cap.resolution.multipleOf !== 0)
      ) {
        fail(
          "resolution-out-of-range",
          `${name} ${cap.resolution.min}..${cap.resolution.max} multiple of ${cap.resolution.multipleOf}`,
          `${name} ${value}`,
        );
      }
    }
  }

  return violations;
}

/** References in submission order: `order` ascending, array order breaks ties. */
export function orderReferences(
  refs: readonly ReferenceSpec[],
): ReferenceSpec[] {
  return refs
    .map((ref, i,) => ({ ref, i, }))
    .sort((a, b,) => a.ref.order - b.ref.order || a.i - b.i)
    .map(({ ref, },) => ref);
}
