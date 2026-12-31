// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Auto-started image providers as dispatch candidates. An enabled
 * `generation.autoStart.comfyui` / `.sdCpp` block materializes the same
 * provider shape a stored setup would, appended after explicit config and
 * stored setups unless an existing provider shadows it by normalized baseUrl
 * or name (explicit wins).
 */
import type { Config, ImageProviderConfig, } from "../../config/schema";
import { DEFAULT_COMFYUI_BASE_URL, } from "../../services/server-external-manager/start-comfy";
import {
  SD_SETUP_DEFAULTS,
  SD_SETUP_GENERATION_TIMEOUT_MS,
  SD_SETUP_TIMEOUT_MS,
} from "./sd-setup-validation";

/** Stable provider name for an auto-started ComfyUI instance. */
export const AUTO_START_COMFYUI_NAME = "auto-start-comfyui";
/** Stable provider name for an auto-started sd.cpp instance. */
export const AUTO_START_SDCPP_NAME = "auto-start-sdcpp";
/** UI label for an auto-started ComfyUI instance. */
export const AUTO_START_COMFYUI_LABEL = "Auto-started ComfyUI";
/** UI label for an auto-started sd.cpp instance. */
export const AUTO_START_SDCPP_LABEL = "Auto-started sd.cpp";
/** Default sd.cpp port (matches the config schema default). */
export const DEFAULT_SDCPP_PORT = 9010;

/**
 * Normalize a provider base URL for dedupe: strip trailing slashes.
 * @param baseUrl - configured or auto-start base URL
 * @returns the normalized URL
 */
export function normalizeProviderBaseUrl(baseUrl: string,): string {
  return baseUrl.replace(/\/+$/, "",);
}

/**
 * @param config - full config snapshot
 * @returns the auto-started ComfyUI base URL (falls back to the default loopback port)
 */
export function autoStartComfyUIBaseUrl(config: Config,): string {
  return config.generation?.autoStart?.comfyui?.baseUrl ?? DEFAULT_COMFYUI_BASE_URL;
}

/**
 * @param config - full config snapshot
 * @returns the auto-started sd.cpp base URL (default port 9010)
 */
export function autoStartSdCppBaseUrl(config: Config,): string {
  const port = config.generation?.autoStart?.sdCpp?.port ?? DEFAULT_SDCPP_PORT;
  return `http://127.0.0.1:${String(port,)}`;
}

/**
 * @param family - image-engine family
 * @param name - stable provider name
 * @param label - stable UI label
 * @param baseUrl - instance base URL
 * @returns the provider config matching stored-setup defaults
 */
function autoStartProviderConfig(
  family: "comfyui" | "sdcpp",
  name: string,
  label: string,
  baseUrl: string,
): ImageProviderConfig {
  return {
    name,
    label,
    baseUrl,
    apiFamily: family,
    purpose: "both",
    defaults: { ...SD_SETUP_DEFAULTS, },
    timeout: SD_SETUP_TIMEOUT_MS,
    generationTimeout: SD_SETUP_GENERATION_TIMEOUT_MS,
  };
}

/**
 * Build the enabled auto-start provider configs for one config snapshot.
 * @param config - full config snapshot
 * @returns ordered [comfyui?, sdcpp?] candidates for enabled auto-start blocks
 */
export function autoStartProviderConfigs(config: Config,): ImageProviderConfig[] {
  const providers: ImageProviderConfig[] = [];
  const comfyui = config.generation?.autoStart?.comfyui;
  if (comfyui?.enabled) {
    providers.push(
      autoStartProviderConfig(
        "comfyui",
        AUTO_START_COMFYUI_NAME,
        AUTO_START_COMFYUI_LABEL,
        autoStartComfyUIBaseUrl(config,),
      ),
    );
  }

  const sdcpp = config.generation?.autoStart?.sdCpp;
  if (sdcpp?.enabled) {
    providers.push(
      autoStartProviderConfig(
        "sdcpp",
        AUTO_START_SDCPP_NAME,
        AUTO_START_SDCPP_LABEL,
        autoStartSdCppBaseUrl(config,),
      ),
    );
  }

  return providers;
}

/**
 * Whether an existing provider shadows an auto-start candidate.
 * @param existing - configured/stored providers (or anything already merged)
 * @param candidate - the auto-start provider to append
 * @returns true when the normalized baseUrl or the name matches an existing provider
 */
export function isAutoStartProviderShadowed(
  existing: readonly { name: string; baseUrl: string }[],
  candidate: { name: string; baseUrl: string },
): boolean {
  const candidateUrl = normalizeProviderBaseUrl(candidate.baseUrl,);
  return existing.some((provider,) =>
    provider.name === candidate.name ||
    normalizeProviderBaseUrl(provider.baseUrl,) === candidateUrl
  );
}

/**
 * Append enabled auto-start providers to a merged provider chain, skipping
 * any candidate shadowed by an existing provider.
 * @param merged - config providers merged with stored setups (explicit wins)
 * @param config - full config snapshot carrying the autoStart blocks
 * @returns the merged chain plus non-shadowed auto-start candidates
 */
export function appendAutoStartProviders(
  merged: readonly ImageProviderConfig[],
  config: Config,
): ImageProviderConfig[] {
  const result = [...merged,];
  for (const candidate of autoStartProviderConfigs(config,)) {
    if (!isAutoStartProviderShadowed(result, candidate,)) {
      result.push(candidate,);
    }
  }

  return result;
}
