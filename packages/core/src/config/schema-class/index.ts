// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema-class/index.ts — ConfigSchema factory + barrel
//
// Single source of truth for defaults, env-map, validation, and JSON Schema.
// Replaces hand-duplicated:
//   - generate-schema.ts (JSON schema defaults)
//   - load.ts ENV_MAP (env var → dot.path mapping)
//   - load.ts validateConfig (validation rules)
//
// The section defaults live in sibling modules; the factory deep-clones them so
// each instance stays isolated (matching the original per-instance class fields).
import { AGE_GATE_DEFAULTS, } from "./age-gate";
import { ASSETS_DEFAULTS, } from "./assets";
import { ASSISTANT_DEFAULTS, } from "./assistant";
import { AUTH_DEFAULTS, } from "./auth";
import { BYO_KEY_DEFAULTS, } from "./byo-key";
import { CRON_DEFAULTS, } from "./cron";
import { DB_DEFAULTS, } from "./db";
import { DOCS_DEFAULTS, } from "./docs";
import { DYNAMIC_RESPONSE_DEFAULTS, } from "./dynamic-response";
import { ENCRYPTION_DEFAULTS, } from "./encryption";
import { FEATURES_DEFAULTS, } from "./features";
import { FEDERATION_DEFAULTS, } from "./federation";
import { FRONTEND_DEFAULTS, } from "./frontend";
import { GENERATION_DEFAULTS, } from "./generation";
import { HARNESS_DEFAULTS, } from "./harness";
import { HEADERS_SECTION_DEFAULTS, } from "./headers";
import { HOOKS_DEFAULTS, } from "./hooks";
import { IDEMPOTENCY_DEFAULTS, } from "./idempotency";
import { INTEGRATIONS_DEFAULTS, } from "./integrations";
import { LOGGING_DEFAULTS, } from "./logging";
import { MCP_DEFAULTS, } from "./mcp";
import { MESSAGES_DEFAULTS, } from "./messages";
import { NSFW_DEFAULTS, } from "./nsfw";
import { OBSERVABILITY_DEFAULTS, } from "./observability";
import { PLUGINS_DEFAULTS, } from "./plugins";
import { PROMPT_DEFAULTS, } from "./prompt";
import { RAG_DEFAULTS, } from "./rag";
import { SEEDING_DEFAULTS, } from "./seeding";
import { SERVER_DEFAULTS, } from "./server";
import { TUI_DEFAULTS, } from "./tui";
import { WEB_DEFAULTS, } from "./web";

import type { Config, } from "../schema";
import { CHARACTERS_DEFAULTS, } from "../sections/characters";
import { ITEMS_DEFAULTS, } from "../sections/items";
import { TEMPLATES_DEFAULTS, } from "../sections/templates";

/**
 * Recursively copy plain data so each factory instance owns its own objects.
 * @param value
 */
const deepClone = <T,>(value: T,): T => {
  if (Array.isArray(value,)) {
    return Array.from(value, (item,) => deepClone(item,),) as unknown as T;
  }

  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v,] of Object.entries(value as Record<string, unknown>,)) {
      out[k] = deepClone(v,);
    }

    return out as T;
  }

  return value;
};

export const createConfigSchema = () => {
  const sections = {
    server: deepClone(SERVER_DEFAULTS,),
    db: deepClone(DB_DEFAULTS,),
    assets: deepClone(ASSETS_DEFAULTS,),
    assistant: deepClone(ASSISTANT_DEFAULTS,),
    logging: deepClone(LOGGING_DEFAULTS,),
    tui: deepClone(TUI_DEFAULTS,),
    docs: deepClone(DOCS_DEFAULTS,),
    ageGate: deepClone(AGE_GATE_DEFAULTS,),
    auth: deepClone(AUTH_DEFAULTS,),
    messages: deepClone(MESSAGES_DEFAULTS,),
    mcp: deepClone(MCP_DEFAULTS,),
    nsfw: deepClone(NSFW_DEFAULTS,),
    observability: deepClone(OBSERVABILITY_DEFAULTS,),
    hooks: deepClone(HOOKS_DEFAULTS,),
    idempotency: deepClone(IDEMPOTENCY_DEFAULTS,),
    generation: deepClone(GENERATION_DEFAULTS,),
    byoKey: deepClone(BYO_KEY_DEFAULTS,),
    encryption: deepClone(ENCRYPTION_DEFAULTS,),
    headers: deepClone(HEADERS_SECTION_DEFAULTS,),
    dynamicResponse: deepClone(DYNAMIC_RESPONSE_DEFAULTS,),
    frontend: deepClone(FRONTEND_DEFAULTS,),
    federation: deepClone(FEDERATION_DEFAULTS,),
    features: deepClone(FEATURES_DEFAULTS,),
    seeding: deepClone(SEEDING_DEFAULTS,),
    cron: deepClone(CRON_DEFAULTS,),
    integrations: deepClone(INTEGRATIONS_DEFAULTS,),
    harness: deepClone(HARNESS_DEFAULTS,),
    prompt: deepClone(PROMPT_DEFAULTS,),
    plugins: deepClone(PLUGINS_DEFAULTS,),
    rag: deepClone(RAG_DEFAULTS,),
    templates: deepClone(TEMPLATES_DEFAULTS,),
    characters: deepClone(CHARACTERS_DEFAULTS,),
    items: deepClone(ITEMS_DEFAULTS,),
    web: deepClone(WEB_DEFAULTS,),
  };

  return {
    ...sections,
    get defaults(): Config {
      return {
        server: sections.server,
        db: sections.db,
        assets: sections.assets,
        assistant: sections.assistant,
        logging: sections.logging,
        tui: sections.tui,
        docs: sections.docs,
        ageGate: sections.ageGate,
        auth: sections.auth,
        messages: sections.messages,
        mcp: sections.mcp,
        nsfw: sections.nsfw,
        observability: sections.observability,
        hooks: sections.hooks,
        idempotency: sections.idempotency,
        generation: sections.generation,
        byoKey: sections.byoKey,
        encryption: sections.encryption,
        headers: sections.headers,
        dynamicResponse: sections.dynamicResponse,
        frontend: sections.frontend,
        federation: sections.federation,
        features: sections.features,
        seeding: sections.seeding,
        cron: sections.cron,
        harness: sections.harness,
        templates: sections.templates,
        characters: sections.characters,
        items: sections.items,
        integrations: sections.integrations,
        prompt: sections.prompt,
        rag: sections.rag,
        plugins: sections.plugins,
        web: sections.web,
      };
    },
  };
};

/** */
export type ConfigSchema = ReturnType<typeof createConfigSchema>;

/** Singleton: config class instance for defaults generation */
export const configSchema = createConfigSchema();

export { envMap, } from "./env-map";
export { envJsonSchema, } from "./env-schema";
export { jsonSchema, } from "./json-schema";
export { validate, } from "./validate";
