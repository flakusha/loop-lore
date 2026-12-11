// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The honkbox image wire vocabulary.
 *
 * honkbox speaks sd.cpp vocabulary and validates every forwarded field
 * itself: an unknown sampler/scheduler name, an unknown `output_format` and a
 * numeric value outside the published range are all 400s (never clamps). This
 * module holds the catalogs the request mapping checks against — the sd.cpp
 * sampler and scheduler names (`sd-core` `SAMPLER_NAMES` / `SCHEDULER_NAMES`),
 * the accepted output containers and the published numeric ranges.
 */

/** An inclusive numeric range honkbox accepts. */
export interface HonkboxRange {
  /** Lowest accepted value. */
  readonly min: number;
  /** Highest accepted value. */
  readonly max: number;
}

/** honkbox's sd.cpp sampler catalog (honkbox `sd-core` `SAMPLER_NAMES`). */
export const HONKBOX_SAMPLERS: Readonly<Record<string, true>> = {
  euler: true,
  euler_a: true,
  heun: true,
  dpm2: true,
  "dpm++2s_a": true,
  "dpm++2m": true,
  "dpm++2mv2": true,
  ipndm: true,
  ipndm_v: true,
  lcm: true,
  ddim_trailing: true,
  tcd: true,
  res_multistep: true,
  res_2s: true,
  er_sde: true,
  euler_cfg_pp: true,
  euler_a_cfg_pp: true,
  euler_ge: true,
  "dpm++2m_sde": true,
  "dpm++2m_sde_bt": true,
  lms: true,
};

/** ComfyUI/loop-lore sampler name → honkbox sd.cpp spelling. */
export const SAMPLER_TRANSLATIONS: Readonly<Record<string, string>> = {
  euler_ancestral: "euler_a",
  dpm_2: "dpm2",
  dpm_2_ancestral: "dpm++2s_a",
  dpmpp_2s_ancestral: "dpm++2s_a",
  dpmpp_2m: "dpm++2m",
  dpmpp_2m_sde: "dpm++2m_sde",
  dpmpp_2m_sde_gpu: "dpm++2m_sde",
  dpmpp_2m_v2: "dpm++2mv2",
  ddim: "ddim_trailing",
  res_multistep_ancestral: "res_2s",
};

/** honkbox's sd.cpp scheduler catalog (honkbox `sd-core` `SCHEDULER_NAMES`). */
export const HONKBOX_SCHEDULERS: Readonly<Record<string, true>> = {
  discrete: true,
  karras: true,
  exponential: true,
  ays: true,
  gits: true,
  sgm_uniform: true,
  simple: true,
  smoothstep: true,
  kl_optimal: true,
  lcm: true,
  bong_tangent: true,
  ltx2: true,
  logit_normal: true,
  flux2: true,
  flux: true,
  beta: true,
  llada_image: true,
};

/** ComfyUI/loop-lore scheduler name → honkbox sd.cpp spelling. honkbox's
 * `discrete` schedule is the vendor spelling of ComfyUI's `normal` (and of the
 * `default` spelling loop-lore's own profiles use). */
export const SCHEDULER_TRANSLATIONS: Readonly<Record<string, string>> = {
  normal: "discrete",
  default: "discrete",
};

/** Output containers honkbox accepts (`output_format`); anything else is a 400. */
export const HONKBOX_OUTPUT_FORMATS: Readonly<Record<string, true>> = {
  png: true,
  jpeg: true,
  webp: true,
};

/** The container honkbox falls back to (`png` is the server default). */
export const DEFAULT_HONKBOX_OUTPUT_FORMAT = "png";

/** honkbox's published `cfg_scale` range (`IMAGE_CFG_SCALE_RANGE`). */
export const CFG_SCALE_RANGE: HonkboxRange = { min: 1, max: 30, };

/** honkbox's published `steps` range (`IMAGE_STEPS_RANGE`). */
export const STEPS_RANGE: HonkboxRange = { min: 1, max: 100, };

/** honkbox's published `hires_fix.scale` range (`IMAGE_HIRES_SCALE_RANGE`). */
export const HIRES_SCALE_RANGE: HonkboxRange = { min: 1, max: 4, };

/** Smallest `hires_fix.denoise` honkbox accepts — the range is the open
 * interval `(0, 1]`, so a non-positive request clamps up to this floor. */
export const MIN_HIRES_DENOISE = 0.01;

/** honkbox's image count range (`n` clamps above 4 with a warn). */
export const N_RANGE: HonkboxRange = { min: 1, max: 4, };
