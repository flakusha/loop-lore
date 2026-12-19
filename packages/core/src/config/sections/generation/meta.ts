// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { comfyuiMeta, } from "./comfy.js";
import { honkboxMeta, } from "./honkbox.js";
import { llamaSwapMeta, } from "./llama-swap.js";
import { llamaCppMeta, } from "./llama.js";
import { sdCppMeta, } from "./sd.js";

export const generationMeta = {
  type: "object" as const,
  description: "LLM generation provider configuration",
  properties: {
    providers: {
      type: "object",
      properties: {
        openaiCompatible: {
          type: "array",
          description: "OpenAI-compatible provider instances",
        },
      },
    },
    defaultProvider: {
      type: "string",
      description: "Default provider name",
    },
    autorouteScenario: {
      type: "string",
      enum: ["general", "chat", "coding", "local", "observed",],
      description: "Scenario whose ranking rows select unassigned model roles (unset = manual/default)",
    },
    modelRoles: {
      type: "object",
      description: "Default model role assignments (DB overrides take precedence)",
    },
    flowControl: {
      type: "object",
      description: "Concurrency regulation for generation endpoints (0 = unbounded)",
      properties: {
        maxConcurrentGlobal: { type: "number", description: "Max simultaneous tracked generations server-wide", },
        maxConcurrentPerChat: { type: "number", description: "Max simultaneous tracked generations per chat", },
      },
    },
    limits: {
      type: "object",
      description:
        "Unified rate + concurrency regulation for generation endpoints (0 = unbounded; request rate off by default)",
      properties: {
        maxConcurrentGlobal: { type: "number", description: "Max simultaneous tracked generations server-wide", },
        maxConcurrentPerChat: { type: "number", description: "Max simultaneous tracked generations per chat", },
        maxConcurrentPerUser: {
          type: "number",
          description: "Max simultaneous tracked generations per user (actorId === userId)",
        },
        requestRate: {
          type: "object",
          description: "Sliding-window request-rate budget per caller (disabled when maxRequests is 0)",
          properties: {
            windowMs: { type: "number", description: "Trailing window in milliseconds", },
            maxRequests: {
              type: "number",
              description: "Max requests per window per key (user, else client IP); 0 = disabled",
            },
          },
        },
        queueHold: {
          type: "object",
          description: "Queue-hold mode per scope: wait for a slot instead of reject-fast",
          properties: {
            global: {
              type: "boolean",
              description: "Held requests wait for a global slot instead of refusing with 409",
            },
            perChat: {
              type: "boolean",
              description: "Held requests wait for a per-chat slot instead of refusing with 409",
            },
            perUser: {
              type: "boolean",
              description: "Held requests wait for a per-user slot instead of refusing with 409",
            },
          },
        },
        queueTimeoutMs: { type: "number", description: "Max ms a held request waits for a slot before refusing", },
      },
    },
    defaultModels: {
      type: "object",
      description: "Default model per provider",
    },
    routing: {
      type: "object",
      description: "Model routing policy applied to the provider failover order",
      properties: {
        strategy: {
          type: "string",
          description:
            'Ordering strategy: "capability-match" (default, no-op for unannotated models), "cheapest", "fastest", or "round-robin"',
        },
        fallbacks: {
          type: "number",
          description: "Hard cap on the fallback chain; entries past it are dropped",
        },
        characteristicTieBreak: {
          type: "boolean",
          description: "Advisory characteristic tie-break after hard gates (default: false)",
        },
        limitHitEvents: {
          type: "boolean",
          description: "Emit metadata-only limit-hit warn lines (default: false)",
        },
        rules: {
          type: "array",
          description: "Per-task-type strategy overrides (taskType + strategy)",
        },
        maxCostPer1kTokens: {
          type: "number",
          description:
            "Reject candidates priced above this USD per 1k tokens (unknown cost rejected; unset = unconstrained)",
        },
        allowProviders: {
          type: "array",
          description: "When set, only these provider instance names are eligible (empty = none)",
        },
        denyProviders: {
          type: "array",
          description: "Provider instance names that are never eligible",
        },
      },
    },
    autoStart: {
      type: "object",
      description: "Auto-spawn external AI servers at startup",
      properties: {
        llamaCpp: llamaCppMeta,
        llamaSwap: llamaSwapMeta,
        sdCpp: sdCppMeta,
        honkbox: honkboxMeta,
        comfyui: comfyuiMeta,
      },
    },
    effortClassifier: {
      type: "object",
      description: "Zero-shot effort/budget classification via the decision model (default off)",
      properties: {
        enabled: {
          type: "boolean",
          description: "Pre-dispatch reasoning-effort classification before each generation dispatch (default: false)",
        },
      },
    },
    matting: {
      type: "object",
      description: "Background-removal (matting) backend for avatar/sprite cut-outs",
      properties: {
        backend: {
          type: "string",
          description:
            'Matting backend: "none" disables matting; "http" posts bytes to `endpoint`; "rembg" talks to a rembg server; "comfy" runs the native BiRefNet workflow; "honkbox" mints the cut-out through the configured honkbox instance; "auto" prefers honkbox once a cached probe proves it can serve matting; until then it tries the local backends (comfy, rembg, http) first and honkbox last, and a cached probe that proves honkbox cannot serve matting drops it',
        },
        endpoint: {
          type: "string",
          description:
            'HTTP endpoint ("http": URL accepting image bytes, returning PNG; "rembg": server base URL, e.g. http://127.0.0.1:7000)',
        },
        model: {
          type: "string",
          description:
            'Matting model ("rembg": model name, default isnet-general-use; bria-rmbg/RMBG-* weights are non-commercial; "comfy": background_removal weights file, default birefnet.safetensors)',
        },
        apiKey: {
          type: "string",
          description: 'Optional bearer token for the generic "http" backend',
        },
        timeoutMs: {
          type: "number",
          description: "Matting request timeout in ms (default 120000)",
        },
        decontaminate: {
          type: "boolean",
          description: "rembg only: request edge color decontamination (default true)",
        },
        autoEnqueue: {
          type: "boolean",
          description: "Auto-enqueue matting after emotion-avatar generation (default true)",
        },
      },
    },
  },
};
