// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/providers.ts — LLM / image generation provider config types
//
// Enum types sourced from the canonical app DB enums (src/db/enums).

import type { AudioApiFamily, ImageApiFamily, VideoApiFamily, } from "../../../../../src/db/enums";

/**
 * Per-model pricing in USD per 1M tokens, per component. Every component
 * is optional — only what a source actually provides is recorded, nothing
 * is fabricated. Absent entirely = price unknown; the router ranks
 * unknown last and never excludes on price (missing info is not a
 * blocker). Component shape lives here (config seam); derivation to the
 * router's legacy per-1k scalar lives in
 * `src/generation/routing/provider-pricing.ts`.
 */
export interface PricingPer1M {
  /** USD per 1M uncached input tokens */
  input?: number;
  /** USD per 1M output tokens */
  output?: number;
  /** USD per 1M cache-write tokens */
  cacheWrite?: number;
  /** USD per 1M cache-read tokens */
  cacheRead?: number;
}

/** */
export interface ModelLimits {
  /** Context window size in tokens */
  contextLimit: number;
  /** Max output tokens */
  maxOutput: number;
  /** Admin-filled $/1M components (see PricingPer1M); absent = unknown */
  pricingPer1M?: PricingPer1M;
}

/** Proven auth modes for a generation provider instance. `subscription` /
 * `subscription-signin` mark a plan-subscription credential (coding-plan
 * restricted for non-programming surfaces); `api-key` proves an unrestricted
 * API entitlement. Absent = unproven (API endpoint by construction). */
export const PROVIDER_AUTH_MODES = ["api-key", "subscription", "subscription-signin",] as const;

/** One proven auth mode for a generation provider instance. */
export type ProviderAuthMode = (typeof PROVIDER_AUTH_MODES)[number];

/** */
export interface ProviderInstanceConfig {
  /** Unique provider instance name (referenced in registry) */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Base URL (e.g. http://localhost:8080/v1) */
  baseUrl: string;
  /** Server-level API key (overridden by user BYO key) */
  apiKey?: string;
  /** Env var supplying `apiKey` (read at provider construction; the value never lives in config). When set it wins over `apiKey` and must be present + non-empty in the process env. */
  apiKeyEnv?: string;
  /** Proven auth mode for this instance (see `PROVIDER_AUTH_MODES`). Subscription modes classify the instance `coding-plan-restricted` in the routing pool and keep BYO subscription turns on the per-user ledger pool. Absent = unproven API endpoint. */
  authMode?: ProviderAuthMode;
  /** Env var supplying the subscription credential (read at provider construction; the value never lives in config or shared chat/actor/harness state). Name only — same convention as `apiKeyEnv`; implies subscription auth when `authMode` is absent. */
  subscriptionCredentialEnv?: string;
  /** Default model ID */
  model: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Max retries for transient failures */
  retries: number;
  /** Allow user API key override for this provider */
  allowUserApiKey: boolean;
  /** Extra headers sent with every request */
  headers?: Record<string, string>;
  /** Operator-declared native locale of this provider's models (LOCALE_REGISTRY code) */
  locale?: string;
  /**
   * Hosts the operator explicitly approves for this provider instance.
   * Used to permit remote provider endpoints under the SSRF validator —
   * without an entry the validator rejects every remote host.
   * Omitted = no remote host is approved (default behaviour unchanged).
   */
  allowedHosts?: string[];
  /** Known models (name → limits) */
  models: Record<string, ModelLimits>;
  /**
   * Rolling 24h token cap for auto-routed calls against this instance
   * (shared token ledger, instance pool). Absent = no cap (quota-only).
   * Applied uniformly per instance; BYO-key turns debit the per-user
   * ledger pool and do not count toward this instance cap.
   */
  tokensPerDay?: number;
}

/** */
export interface ImageProviderDefaults {
  /** Default image width */
  width: number;
  /** Default image height */
  height: number;
  /** Default sampling steps */
  steps: number;
  /** Default CFG scale */
  cfgScale: number;
  /** Default sampler name (euler, euler_a, dpmpp_2m, etc.) */
  sampler: string;
  /** Default scheduler (discrete, karras, etc.) */
  scheduler?: string;
  /** Default negative prompt */
  negativePrompt?: string;
  /** LoRA model directory for relative path resolution */
  loraModelDir?: string;
  /** Default LoRA entries (path relative to loraModelDir) */
  loras?: { path: string; multiplier: number; isHighNoise?: boolean }[];
}

/** */
export interface ImageProviderConfig {
  /** Unique provider name */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Base URL */
  baseUrl: string;
  /** API family: openai-compatible, SD WebUI, or SD cpp native */
  apiFamily: ImageApiFamily;
  /** Optional API key */
  apiKey?: string;
  /** Env var holding the API key (wins over inline apiKey when set in env) */
  apiKeyEnv?: string;
  /** Model for openai-family legs (e.g. an sd-cpp model pulled on Lemonade) */
  model?: string;
  /** Allow user API key override for this provider (default true) */
  allowUserApiKey?: boolean;
  /** Provider purpose — determines which use-case picks this provider */
  purpose?: "generate" | "edit" | "both";
  /**
   * ComfyUI workflow file under configs/workflows/ (name without extension,
   * e.g. "qwen-image-edit"). When set on an edit-purpose instance, the
   * operator's workflow graph is registered as an image-edit template: the
   * graph encodes the model (Qwen-Image-Edit or any edit checkpoint); the run
   * substitutes only the prompt and input-image nodes. BYOK credential is
   * resolved per instance name as usual.
   */
  workflow?: string;
  /** Default generation parameters */
  defaults: ImageProviderDefaults;
  /** Optional model folder pins; discovery fills any role left unset */
  models?: ComfyUIModelSelection;
  /** Connection timeout in ms */
  timeout: number;
  /** Image generation timeout in ms */
  generationTimeout: number;
}

/** Audio generation provider (ComfyUI workflow based). */
export interface AudioProviderConfig {
  /** Unique provider instance name */
  name: string;
  /** Base URL of the ComfyUI server */
  baseUrl: string;
  /** API family: comfyui (audio workflow) */
  apiFamily: AudioApiFamily;
  /** ComfyUI workflow file under configs/workflows/ (e.g. "txt2audio") */
  workflow: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Audio generation timeout in ms */
  generationTimeout: number;
}

/**
 * Video generation provider (ComfyUI workflow based) — the operator (or a
 * BYO-key user, when `allowUserApiKey` permits) points at a ComfyUI server
 * running a video workflow (WAN/Hunyuan-style t2v/i2v graphs live in the
 * operator's `configs/workflows/` directory; none ship with the repo).
 */
export interface ComfyUIModelSelection {
  /** Text encoder file name in a ComfyUI model folder */
  clip?: string;
  /** Diffusion / UNET file name in a ComfyUI model folder */
  diffusion?: string;
  /** VAE file name in a ComfyUI model folder */
  vae?: string;
  /** Checkpoint file name (checkpoint loaders; distinct from a bare diffusion model) */
  checkpoint?: string;
  /** CLIP-vision file name (image-conditioned models) */
  clip_vision?: string;
  /** LoRA file name */
  loras?: string;
  /** Set for no-VAE models: skip VAE discovery and selection entirely */
  noVae?: boolean;
}

/** File extensions ComfyUI accepts per model slot (`supported_pt_extensions`). */
export const COMFYUI_MODEL_EXTENSIONS = {
  clip: [".safetensors", ".gguf", ".sft",],
  diffusion: [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".bin", ".pth",],
  vae: [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".bin", ".pth",],
  checkpoint: [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".bin", ".pth",],
  clip_vision: [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".bin", ".pth",],
  loras: [".safetensors", ".gguf", ".sft", ".ckpt", ".pt", ".bin", ".pth",],
} as const;

/** @param role - model slot
 * @param name - configured file name
 * @returns whether the file extension fits the role */
export function isComfyUIModelName(
  role: keyof typeof COMFYUI_MODEL_EXTENSIONS,
  name: string,
): boolean {
  const dot = name.lastIndexOf(".",);
  return dot > 0 && (COMFYUI_MODEL_EXTENSIONS[role] as readonly string[]).includes(name.slice(dot,).toLowerCase(),);
}

export interface VideoProviderConfig {
  /** Unique provider instance name */
  name: string;
  /** Base URL of the ComfyUI server */
  baseUrl: string;
  /** API family: comfyui (video workflow) */
  apiFamily: VideoApiFamily;
  /** ComfyUI workflow file under configs/workflows/ (e.g. "txt2video") */
  workflow: string;
  /** Optional credential for reverse-proxy-fronted ComfyUI servers (Bearer) */
  apiKey?: string;
  /** Allow user API key override for this provider (default true) */
  allowUserApiKey?: boolean;
  /**
   * Local box identity: names the weak box this provider shares a GPU with.
   * Providers WITH `localBox` serialize one render at a time per box via
   * the video dispatch gate; providers WITHOUT it are external and bypass
   * the gate with zero added latency. Optional — absent means external, so
   * every existing config keeps today's unserialized behaviour.
   */
  localBox?: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Video generation timeout in ms */
  generationTimeout: number;
  /** Optional model folder pins; discovery fills any role left unset */
  models?: ComfyUIModelSelection;
}

/** */
export interface GenerationProvidersConfig {
  /** OpenAI-compatible providers (llama.cpp, vLLM, Ollama, LM Studio, etc.) */
  openaiCompatible: ProviderInstanceConfig[];
  /** Anthropic native API provider */
  anthropic?: ProviderInstanceConfig;
  /** Ollama native API provider (separate from openai-compatible mode) */
  ollamaNative?: ProviderInstanceConfig;
  /** Image generation providers (SD, FLUX, etc.) — first entry is default */
  sd?: ImageProviderConfig[];
  /** Video generation providers (ComfyUI video workflows) — first entry is default */
  video?: VideoProviderConfig[];
  /** AWS Bedrock provider (Claude, Llama, Titan models) */
  bedrock?: BedrockProviderConfig;
  /** Audio generation providers (ComfyUI); empty means local synthesis only */
  audio?: AudioProviderConfig[];
  /** DeepL translation API provider (POST /v2/translate) */
  deepl?: DeepLProviderConfig;
  /** LibreTranslate translation API provider (POST /translate) */
  libretranslate?: LibreTranslateProviderConfig;
  /** Google Cloud Translation v2 provider (translate/v2 endpoint) */
  googleTranslate?: GoogleTranslateProviderConfig;
}

/**
 * DeepL translation API provider. The `model` field carries the DEFAULT
 * TARGET language (DeepL has no model concept) — e.g. "en-us" or "de";
 * per-request `model` overrides it in the complete() shim.
 */
export interface DeepLProviderConfig {
  /** Unique provider instance name (referenced in registry) */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** DeepL authentication key (sent as the `DeepL-Auth-Key` header) */
  authKey: string;
  /** true → free endpoint (api-free.deepl.com); false → pro (api.deepl.com) */
  freeTier: boolean;
  /** Default target language code (e.g. "en-us", "de") — the shim's "model" */
  model: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Max retries for transient failures */
  retries: number;
  /** Allow user API key override for this provider */
  allowUserApiKey: boolean;
}

/**
 * LibreTranslate translation API provider. The `model` field carries the
 * DEFAULT TARGET language (LibreTranslate has no model concept).
 */
export interface LibreTranslateProviderConfig {
  /** Unique provider instance name (referenced in registry) */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Base URL of the LibreTranslate instance (e.g. https://libretranslate.com) */
  baseUrl: string;
  /** API key (optional — many instances run without one) */
  apiKey?: string;
  /** Default target language code (e.g. "en", "pt") — the shim's "model" */
  model: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Max retries for transient failures */
  retries: number;
  /** Allow user API key override for this provider */
  allowUserApiKey: boolean;
}

/**
 * Google Cloud Translation v2 provider. The `model` field carries the
 * DEFAULT TARGET language (the v2 API has no model concept).
 */
export interface GoogleTranslateProviderConfig {
  /** Unique provider instance name (referenced in registry) */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** Google Cloud API key with the Translation API enabled */
  apiKey: string;
  /** Default target language code (e.g. "en", "zh-CN") — the shim's "model" */
  model: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Max retries for transient failures */
  retries: number;
  /** Allow user API key override for this provider */
  allowUserApiKey: boolean;
}

/** */
export interface BedrockProviderConfig {
  /** Unique provider instance name */
  name: string;
  /** Human-readable label for UI */
  label: string;
  /** AWS region (e.g., us-east-1) */
  region: string;
  /** AWS access key ID (optional - uses env vars if not set) */
  accessKeyId?: string;
  /** AWS secret access key (optional - uses env vars if not set) */
  secretAccessKey?: string;
  /** Default model ID/alias */
  model: string;
  /** Connection timeout in ms */
  timeout: number;
  /** Max retries for transient failures */
  retries: number;
  /** Whether user API keys can override */
  allowUserApiKey: boolean;
  /** Operator-declared native locale of these models (LOCALE_REGISTRY code) */
  locale?: string;
  /** Known models (name → limits) */
  models: Record<string, ModelLimits>;
}
