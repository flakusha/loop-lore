// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/config.ts — Top-level Config aggregation
//
// Aggregates every config section. Imports sibling domain types to avoid
// circular dependencies.

import type { TemplatesConfig, } from "../sections/templates";

import type { AgeGateConfig, } from "./age-gate";
import type { AssetsConfig, } from "./assets";
import type { AssistantConfig, } from "./assistant";
import type { AuthConfig, } from "./auth";
import type { ByoKeyConfig, } from "./byo-key";
import type { CharactersConfig, } from "./characters";
import type { CronConfig, } from "./cron";
import type { DbConfig, } from "./db";
import type { DocumentationConfig, } from "./docs";
import type { DynamicResponseConfig, } from "./dynamic-response";
import type { EncryptionConfig, } from "./encryption";
import type { FeaturesConfig, } from "./features";
import type { FederationConfig, } from "./federation";
import type { FrontendConfig, } from "./frontend";
import type { GenerationConfig, } from "./generation";
import type { HarnessConfig, } from "./harness";
import type { HeadersConfig, } from "./headers";
import type { HooksConfig, } from "./hooks";
import type { IdempotencyConfig, } from "./idempotency";
import type { IntegrationsConfig, } from "./integrations";
import type { ItemsConfig, } from "./items";
import type { LoggingConfig, } from "./logging";
import type { McpConfig, } from "./mcp";
import type { MessagesConfig, } from "./messages";
import type { NsfwConfig, } from "./nsfw";
import type { ObservabilityConfig, } from "./observability";
import type { PluginsConfig, } from "./plugins";
import type { PromptConfig, } from "./prompt";
import type { RagConfig, } from "./rag";
import type { SeedingConfig, } from "./seeding";
import type { ServerConfig, } from "./server";
import type { TestingConfig, } from "./testing";
import type { TuiConfig, } from "./tui";
import type { WebConfig, } from "./web";

/** */
export interface Config {
  server: ServerConfig;
  db: DbConfig;
  assets: AssetsConfig;
  assistant: AssistantConfig;
  logging: LoggingConfig;
  tui: TuiConfig;
  docs: DocumentationConfig;
  ageGate: AgeGateConfig;
  auth: AuthConfig;
  web: WebConfig;
  messages: MessagesConfig;
  idempotency: IdempotencyConfig;
  nsfw: NsfwConfig;
  observability: ObservabilityConfig;
  hooks: HooksConfig;
  generation: GenerationConfig;
  byoKey: ByoKeyConfig;
  encryption: EncryptionConfig;
  headers: HeadersConfig;
  seeding: SeedingConfig;
  dynamicResponse: DynamicResponseConfig;
  templates: TemplatesConfig;
  characters: CharactersConfig;
  items: ItemsConfig;
  testing?: TestingConfig;
  frontend: FrontendConfig;
  cron: CronConfig;
  federation: FederationConfig;
  features?: FeaturesConfig;
  integrations: IntegrationsConfig;
  harness: HarnessConfig;
  mcp?: McpConfig;
  prompt: PromptConfig;
  rag: RagConfig;
  plugins?: PluginsConfig;
}
