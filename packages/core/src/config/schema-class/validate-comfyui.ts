// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ComfyUI model-pin validation, split out of schema-class/validate.ts to keep
// the composition root under its size budget.
import type { Config, } from "../schema";
import { COMFYUI_MODEL_EXTENSIONS, isComfyUIModelName, } from "../schema/providers";

/**
 * @param config - Fully merged config to check, after defaults are applied.
 * @throws {Error} If a pinned ComfyUI model name is incompatible with its slot.
 */
export function validateComfyUIModels(config: Config,): void {
  const providers = [
    ...(config.generation.providers.video ?? []).map((provider,) => ({ provider, kind: "video", })),
    ...(config.generation.providers.sd ?? []).map((provider,) => ({ provider, kind: "image", })),
  ];

  for (const { provider, kind, } of providers) {
    const models = provider.models;
    if (!models) { continue; }
    if (models.noVae && models.vae) {
      throw new Error(`${kind} provider ${provider.name} sets models.noVae and models.vae — pick one`,);
    }

    for (const role of Object.keys(COMFYUI_MODEL_EXTENSIONS,) as (keyof typeof COMFYUI_MODEL_EXTENSIONS)[]) {
      const name = models[role];
      if (name !== undefined && !isComfyUIModelName(role, name,)) {
        throw new Error(
          `Invalid ComfyUI ${role} model "${name}" on ${kind} provider ${provider.name}`,
        );
      }
    }
  }
}
