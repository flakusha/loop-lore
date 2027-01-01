// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser-side inference manifest — advertises which auxiliary tasks may run
 * locally in the browser (opt-in, BYOK-local-models slice).
 *
 * Only cheap auxiliary tasks are eligible (prompt cleanup, draft analysis).
 * Main RPG generation stays server-side for quality. The model list is
 * filtered by the admin download policy (default allow, per-model overrides)
 * so the endpoint never advertises blocked models — shape only, never secrets.
 *
 * Each catalog model lists its downloadable files individually (direct URL
 * plus optional size/checksum). The static entries below carry URLs under
 * the well-known ONNX Community layout; size and checksum are filled by
 * the host when publishing and omitted while unknown. The downloader
 * verifies both when present and records the digest otherwise.
 *
 * Two engine families: transformers.js (ONNX instruct models) and wllama
 * (llama.cpp GGUF models). The user chooses by catalog model — each entry
 * names its engine, and the browser routes to the matching worker.
 *
 * @module inference/manifest
 */

/** Tasks the browser may handle locally when the user opts in. */
export const ELIGIBLE_LOCAL_TASKS = ["prompt-improve", "prompt-analyze",] as const;

/** A task eligible for browser-side inference. */
export type LocalInferenceTask = (typeof ELIGIBLE_LOCAL_TASKS)[number];

/** Local inference gradation levels handled without a server round-trip. */
export const LOCAL_ONLY_LEVELS = ["spellcheck",] as const;

/** Gradation level handled locally without a model download. */
export type LocalOnlyLevel = (typeof LOCAL_ONLY_LEVELS)[number];
/** Per-model download override (by-model config, wins over the default). */
export interface LocalModelDownloadOverride {
  /** False blocks this model even when downloads are allowed by default. */
  allowDownload?: boolean;
}

/**
 * Browser-model download policy — admin default plus per-model overrides.
 * The admin sets the instance default; individual models opt out (or back
 * in) via by-model config. Absent policy means everything is downloadable.
 */
export interface LocalModelDownloadPolicy {
  /** Instance default. Default true when omitted. */
  allowDownloads?: boolean;
  /** Per-model overrides keyed by catalog id. Unknown ids are ignored. */
  models?: Record<string, LocalModelDownloadOverride>;
  /** Advertised enabled sources (array or id->enabled map); absent means HF legacy. */
  enabledSources?: readonly string[] | Readonly<Record<string, boolean | undefined>>;
  /** Preferred source id. Absent means huggingface when enabled. */
  defaultSource?: string;
  /** Tolerant alias for config/capability `sources` shapes. */
  sources?: readonly string[] | Readonly<Record<string, boolean | undefined>> | {
    enabled?: readonly string[] | Readonly<Record<string, boolean | undefined>>;
    default?: string;
  };
}

/**
 * Normalize the advertised/enabled source selection from a policy.
 * Tolerates array, boolean-map and nested `sources` shapes; absent selection
 * keeps the legacy HF-only behavior.
 * @param policy - Download policy carrying optional source selection.
 * @returns Enabled source ids plus the effective default source.
 */
export function resolveSourceSelection(policy?: LocalModelDownloadPolicy,): {
  enabledSources: readonly string[];
  defaultSource: string | undefined;
} {
  const sources = policy?.sources;
  const nested = sources && !Array.isArray(sources,) && "enabled" in sources ? sources : undefined;
  const raw = policy?.enabledSources ?? nested?.enabled ?? sources;
  let enabled: readonly string[] = ["huggingface",];
  if (Array.isArray(raw,)) {
    enabled = raw.filter((id,): id is string => typeof id === "string");
  } else if (raw && typeof raw === "object") {
    enabled = Object.entries(raw,).filter(([, on,],) => on === true).map(([id,],) => id);
  }

  const fallback = typeof nested?.default === "string" ? nested.default : undefined;
  const defaultSource = policy?.defaultSource ?? fallback;
  return {
    enabledSources: enabled,
    defaultSource: defaultSource && enabled.includes(defaultSource,) ? defaultSource : undefined,
  };
}

/**
 * Whether a catalog model may be downloaded under a policy.
 * @param modelId - Catalog model id.
 * @param policy - Download policy; omitted means allow.
 * @returns False only when blocked by per-model config or the default.
 */
export function isModelDownloadable(modelId: string, policy?: LocalModelDownloadPolicy,): boolean {
  const perModel = policy?.models?.[modelId]?.allowDownload;
  if (perModel !== undefined) { return perModel; }
  return policy?.allowDownloads ?? true;
}

/** One downloadable model file. */
export interface LocalModelFile {
  /** File name — storage key segment and display name. */
  name: string;
  /** Direct https download URL (default source: huggingface). */
  url: string;
  /** Exact byte size; enforced by the downloader when present. */
  sizeBytes?: number;
  /** Expected SHA-256 hex; verified when present, recorded otherwise. */
  sha256?: string;
  /** Origin source id of `url`; defaults to "huggingface". */
  source?: string;
  /** Direct https URLs for alternate sources (ModelScope resolve, Hugging Bay hosted files). */
  alternateUrls?: Record<string, string>;
}

/** Browser model descriptor (transformers.js or wllama, lazy-loaded, never bundled). */
export interface LocalModelDescriptor {
  id: string;
  label: string;
  engine: "transformers-webgpu" | "transformers-wasm" | "wllama-webgpu" | "wllama-wasm";
  parameters: string;
  quantization: string;
  files: LocalModelFile[];
  /** Preferred source id for this entry; defaults to "huggingface". */
  source?: string;
  /** GGUF source for wllama entries (repo + file for loadModelFromHF). Absent on transformers.js entries. */
  gguf?: {
    repo: string;
    file: string;
    source?: string;
    /** Direct GGUF URLs keyed by alternate source id. */
    alternateUrls?: Record<string, string>;
    /** Direct GGUF URL resolved for the selected source (worker `directUrl` override). */
    url?: string;
  };
}

/**
 * Whether a catalog entry runs on the wllama (llama.cpp) backend.
 * @param engine - Engine identifier from the catalog descriptor.
 * @returns True for wllama engines (GGUF); false for transformers.js (ONNX).
 */
export function isWllamaEngine(engine: string,): boolean {
  return engine === "wllama-webgpu" || engine === "wllama-wasm";
}

/** Small models suitable for auxiliary tasks on consumer hardware. */
export const BROWSER_MODEL_CATALOG: readonly LocalModelDescriptor[] = [
  {
    id: "SmolLM2-360M-Instruct",
    label: "SmolLM2 360M Instruct (fast, low memory)",
    engine: "transformers-webgpu",
    parameters: "360M",
    quantization: "q8f16",
    files: [
      {
        name: "model_q8f16.onnx",
        url: "https://huggingface.co/onnx-community/SmolLM2-360M-Instruct/resolve/main/onnx/model_q8f16.onnx",
        alternateUrls: {
          modelscope:
            "https://modelscope.cn/api/v1/models/onnx-community/SmolLM2-360M-Instruct/repo?Revision=master&FilePath=onnx%2Fmodel_q8f16.onnx",
        },
      },
      {
        name: "tokenizer.json",
        url: "https://huggingface.co/onnx-community/SmolLM2-360M-Instruct/resolve/main/tokenizer.json",
        alternateUrls: {
          modelscope:
            "https://modelscope.cn/api/v1/models/onnx-community/SmolLM2-360M-Instruct/repo?Revision=master&FilePath=tokenizer.json",
        },
      },
      {
        name: "config.json",
        url: "https://huggingface.co/onnx-community/SmolLM2-360M-Instruct/resolve/main/config.json",
        alternateUrls: {
          modelscope:
            "https://modelscope.cn/api/v1/models/onnx-community/SmolLM2-360M-Instruct/repo?Revision=master&FilePath=config.json",
        },
      },
    ],
  },
  {
    id: "Qwen2.5-0.5B-Instruct",
    label: "Qwen2.5 0.5B Instruct (better quality, more memory)",
    engine: "transformers-webgpu",
    parameters: "0.5B",
    quantization: "q4f16",
    files: [
      {
        name: "model_q4f16.onnx",
        url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/onnx/model_q4f16.onnx",
        alternateUrls: {
          modelscope:
            "https://modelscope.cn/api/v1/models/onnx-community/Qwen2.5-0.5B-Instruct/repo?Revision=master&FilePath=onnx%2Fmodel_q4f16.onnx",
        },
      },
      {
        name: "tokenizer.json",
        url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/tokenizer.json",
        alternateUrls: {
          modelscope:
            "https://modelscope.cn/api/v1/models/onnx-community/Qwen2.5-0.5B-Instruct/repo?Revision=master&FilePath=tokenizer.json",
        },
      },
      {
        name: "config.json",
        url: "https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct/resolve/main/config.json",
        alternateUrls: {
          modelscope:
            "https://modelscope.cn/api/v1/models/onnx-community/Qwen2.5-0.5B-Instruct/repo?Revision=master&FilePath=config.json",
        },
      },
    ],
  },
  {
    id: "stories260K-GGUF",
    label: "stories260K GGUF (tiny, llama.cpp — smoke test)",
    engine: "wllama-webgpu",
    parameters: "0.26M",
    quantization: "q8_0",
    // No downloader-managed files: wllama loads GGUF itself via loadModelFromHF.
    files: [],
    gguf: {
      // Upstream wllama README pair; HF redirects ggml-org/models → models-moved.
      repo: "ggml-org/models",
      file: "tinyllamas/stories260K.gguf",
      alternateUrls: {
        modelscope:
          "https://modelscope.cn/api/v1/models/ggml-org/models/repo?Revision=master&FilePath=tinyllamas%2Fstories260K.gguf",
      },
    },
  },
  {
    id: "stories15M-q8_0-GGUF",
    label: "stories15M Q8 GGUF (small, llama.cpp)",
    engine: "wllama-webgpu",
    parameters: "15M",
    quantization: "q8_0",
    // No downloader-managed files: wllama loads GGUF itself via loadModelFromHF.
    files: [],
    gguf: {
      repo: "ggml-org/models",
      file: "tinyllamas/stories15M-q8_0.gguf",
      alternateUrls: {
        modelscope:
          "https://modelscope.cn/api/v1/models/ggml-org/models/repo?Revision=master&FilePath=tinyllamas%2Fstories15M-q8_0.gguf",
      },
    },
  },
];

/** Static manifest payload served at GET /api/local-inference/manifest. */
export interface LocalInferenceManifest {
  version: 1;
  eligibleTasks: LocalInferenceTask[];
  localOnlyLevels: LocalOnlyLevel[];
  models: LocalModelDescriptor[];
  notes: string;
}

/**
 * Build the manifest payload, excluding models blocked by policy or lacking
 * browser-hosted URLs for an enabled source. Blocked models are never
 * advertised, so policy-abiding clients cannot offer them.
 * @param policy - Download policy and optional source selection; omitted advertises the default HF catalog.
 * @returns Versioned manifest of browser-offloadable tasks and models.
 */
export function buildLocalInferenceManifest(policy?: LocalModelDownloadPolicy,): LocalInferenceManifest {
  const { enabledSources, defaultSource, } = resolveSourceSelection(policy,);
  const preferred = [...new Set([...(defaultSource ? [defaultSource,] : []), ...enabledSources,],),];

  const models: LocalModelDescriptor[] = [];
  for (const model of BROWSER_MODEL_CATALOG) {
    if (!isModelDownloadable(model.id, policy,)) { continue; }
    const source = preferred.find((id,) => modelSupportsSource(model, id,));
    if (!source) { continue; }
    models.push(source === (model.source ?? "huggingface") ? model : rewriteModelSource(model, source,),);
  }

  return {
    version: 1,
    eligibleTasks: [...ELIGIBLE_LOCAL_TASKS,],
    localOnlyLevels: [...LOCAL_ONLY_LEVELS,],
    models,
    notes: "Opt-in only. Browser inference never sends prompts to the server for eligible tasks.",
  };
}

/** Whether every browser-facing URL of an entry is available from `source`. */
function modelSupportsSource(model: LocalModelDescriptor, source: string,): boolean {
  const defaultSource = model.source ?? "huggingface";
  const fileFor = (file: LocalModelFile,): string | undefined =>
    file.alternateUrls?.[source] ?? (source === (file.source ?? defaultSource) ? file.url : undefined);

  if (model.gguf) {
    const ggufFor = model.gguf.alternateUrls?.[source] ??
      (source === (model.gguf.source ?? defaultSource)
        ? `https://huggingface.co/${model.gguf.repo}/resolve/main/${model.gguf.file}`
        : undefined);

    if (!ggufFor) { return false; }
  }

  if (model.files.length === 0) { return !!model.gguf; }
  return model.files.every((file,) => !!fileFor(file,));
}

/** Rewrite a catalog entry's download URLs to one non-default source. */
function rewriteModelSource(model: LocalModelDescriptor, source: string,): LocalModelDescriptor {
  return {
    ...model,
    source,
    files: model.files.map((file,) => ({
      ...file,
      url: file.alternateUrls?.[source] ?? file.url,
      source,
    })),
    ...(model.gguf
      ? { gguf: { ...model.gguf, source, url: model.gguf.alternateUrls?.[source], }, }
      : {}),
  };
}

/**
 * Whether a task may run locally in the browser.
 * @param task - Task identifier to check.
 * @returns True for auxiliary tasks listed in the manifest.
 */
export function isEligibleLocalTask(task: string,): task is LocalInferenceTask {
  return (ELIGIBLE_LOCAL_TASKS as readonly string[]).includes(task,);
}

/**
 * Whether a prompt-improve level runs locally without a model download.
 * @param level - Gradation level to check.
 * @returns True for deterministic local-only levels.
 */
export function isLocalOnlyLevel(level: string,): level is LocalOnlyLevel {
  return (LOCAL_ONLY_LEVELS as readonly string[]).includes(level,);
}
