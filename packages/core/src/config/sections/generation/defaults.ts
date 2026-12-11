// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { GenerationRoutingConfig, } from "../../../../../../src/generation/routing/routing-config";
import type {
  GenerationConfig,
  GenerationFlowControl,
  GenerationLimits,
  GenerationProvidersConfig,
  GenerationQueueHold,
  GenerationRequestRate,
  ModelRoleAssignment,
  ProviderInstanceConfig,
} from "../../schema";

export const GENERATION_PROVIDERS_DEFAULTS = {
  openaiCompatible: [] as ProviderInstanceConfig[],
} satisfies GenerationProvidersConfig;

export const GENERATION_FLOW_CONTROL_DEFAULTS = {
  maxConcurrentGlobal: 0,
  maxConcurrentPerChat: 0,
} satisfies GenerationFlowControl;

export const GENERATION_REQUEST_RATE_DEFAULTS = {
  windowMs: 60_000,
  maxRequests: 0,
} satisfies GenerationRequestRate;

export const GENERATION_QUEUE_HOLD_DEFAULTS = {
  global: false,
  perChat: false,
  perUser: false,
} satisfies GenerationQueueHold;

export const GENERATION_LIMITS_DEFAULTS = {
  maxConcurrentGlobal: 0,
  maxConcurrentPerChat: 0,
  maxConcurrentPerUser: 0,
  requestRate: GENERATION_REQUEST_RATE_DEFAULTS,
  queueHold: GENERATION_QUEUE_HOLD_DEFAULTS,
  queueTimeoutMs: 5_000,
} satisfies GenerationLimits;

export const GENERATION_DEFAULTS = {
  providers: GENERATION_PROVIDERS_DEFAULTS,
  defaultProvider: "",
  defaultModels: {} as Record<string, string>,
  modelRoles: {} as Record<string, ModelRoleAssignment>,
  chatDefaults: { outputStyle: null, },
  flowControl: GENERATION_FLOW_CONTROL_DEFAULTS,
  limits: GENERATION_LIMITS_DEFAULTS,
  // capability-match scores 0 for every unannotated candidate, so the default
  // leaves the pre-routing config order untouched.
  routing: { strategy: "capability-match", } satisfies GenerationRoutingConfig,
} satisfies GenerationConfig;
