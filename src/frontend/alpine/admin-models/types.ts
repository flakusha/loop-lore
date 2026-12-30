// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { ResolvedModelCapabilities, } from "../../../admin/model-capabilities-types";
import type { ModelInfo, } from "../../../generation/providers/types";

/** */
export interface ProviderInfo {
  name: string;
  label: string;
  capabilities: {
    type: string;
    text: boolean;
    image: boolean;
    embeddings: boolean;
    streaming: boolean;
    tools: boolean;
    thinking: boolean;
  };
  status: string;
  modelCount: number;
  latencyMs?: number;
  lastChecked?: string;
  error?: string;
}

/** */
export interface ModelRolesResponse {
  roles: { role: string; provider: string; model: string; source: string }[];
  overrides: Record<string, { provider: string; model: string; temperature: number | null; maxTokens: number | null }>;
  validRoles: string[];
}

/** */
export interface PluginInfo {
  name: string;
  version: string;
  description: string;
  author: string;
  origin: string;
  enabled: boolean;
  routeCount: number;
}

/** A plugin manifest present on disk but not registered yet. */
export interface DiscoverInfo {
  name: string;
  version: string;
  description: string;
  author: string;
  origin: string;
}

export type { ModelInfo, };

/** Effective capability entry as the admin models panel renders it. */
export type ModelCapabilityEntry = ResolvedModelCapabilities;

/** A flat, deduplicated fine-tune candidate row (provider × model). */
export interface FineTuneCandidate {
  provider: string;
  model: string;
  paramSize: string | null;
  contextWindow: number | null;
  maxOutput: number | null;
  modalities: string[];
  thinking: boolean;
  toolCalling: boolean;
  ownedBy: string | null;
}

/** One ranking source row rendered in the admin panel. */
export interface RankingSourceInfo {
  name: string;
  authority: string;
  description: string;
}

/** GET/PUT payload for the ranking override document. */
export interface RankingOverridesDocument {
  overrides: Record<string, unknown>;
  sources?: RankingSourceInfo[];
}

/** */
export interface ModelsState {
  providers: ProviderInfo[];
  providerModels: Record<string, ModelInfo[]>;
  modelRoleList: { role: string; provider: string; model: string }[];
  overrides: Record<string, { provider: string; model: string; temperature: number | null; maxTokens: number | null }>;
  roleTuning: Record<string, { temperature: string; maxTokens: string }>;
  loadingModels: boolean;
  scanning: boolean;
  expandProvider: string;
  pluginList: PluginInfo[];
  loadingPlugins: boolean;
  pluginsError: string;
  discoverList: DiscoverInfo[];
  loadingDiscover: boolean;
  discoverError: string;
  sdStatus: "running" | "stopped" | "unknown";
  sdPort: number;
  sdLatencyMs: number | null;
  showSdConfig: boolean;
  sdConfig: {
    enabled: boolean;
    port: number;
    modelPath: string;
    modelType: string;
    llmPath: string;
    preferredBackend: string;
  };
  comfyuiConfig: { url: string; enabled: boolean };
  modelCapabilities: ModelCapabilityEntry[];
  loadingCapabilities: boolean;
  editingCapability: string | null;
  capabilityFilter: string;
  rankingOverridesJson: string;
  rankingOverridesError: string;
  rankingSources: RankingSourceInfo[];
  loadModels(): Promise<void>;
  loadProviderModels(name: string,): Promise<void>;
  modelRolesError: string;
  loadModelRoles(): Promise<void>;
  getModelsForRole(role: string,): ModelInfo[];
  getProviderModels(name: string,): ModelInfo[];
  getSelectedModel(role: string,): ModelInfo | undefined;
  modelSummary(m: ModelInfo | undefined,): string;
  modelSuitability(m: ModelInfo | undefined,): string;
  roleHintLabels(m: ModelInfo | undefined,): string[];
  onRoleProviderChange(role: string,): void;
  saveModelRole(role: string,): Promise<void>;
  clearModelRole(role: string,): Promise<void>;
  rescanProviders(): Promise<void>;
  loadSdStatus(): Promise<void>;
  loadPlugins(): Promise<void>;
  togglePlugin(name: string, enable: boolean,): Promise<void>;
  loadDiscover(): Promise<void>;
  installPlugin(name: string,): Promise<void>;
  uninstallPlugin(name: string,): Promise<void>;
  loadSdConfig(): Promise<void>;
  saveSdConfig(): Promise<void>;
  loadModelCapabilities(): Promise<void>;
  saveCapabilityOverride(providerId: string, modelId: string, fields: Record<string, unknown>,): Promise<void>;
  clearCapabilityOverride(providerId: string, modelId: string,): Promise<void>;
  loadRankingOverrides(): Promise<void>;
  saveRankingOverrides(): Promise<void>;
  formatCtxWindow(val: number | null,): string;
  trainingDispatchWired: boolean;
  fineTuneCandidates(): FineTuneCandidate[];
  fineTuneReadiness(c: FineTuneCandidate,): string;
  loadComparisonHistory(): Promise<void>;
  runComparison(): Promise<void>;
  addComparisonModel(): void;
  removeComparisonModel(index: number,): void;
  rateComparison(resultIndex: number,): Promise<void>;
  modelNews: NewsFamily[];
  loadingNews: boolean;
  triageBusyId: string;
  weightChangeStatus: Record<string, WeightChangeStatus>;
  loadModelNews(): Promise<void>;
  refreshModelNews(): Promise<void>;
  visibleNewsItems(f: NewsFamily,): NewsItem[];
  dismissedNewsItems(f: NewsFamily,): NewsItem[];
  triageNewsItem(itemId: string, dismissed: boolean,): Promise<void>;
  checkModelWeightChange(modelId: string,): Promise<void>;
  weightChangeLabel(status: string,): string;
}

/** One normalized model-news item. */
export interface NewsItem {
  id: string;
  title: string;
  url: string | null;
  publishedAt: string | null;
  author: string | null;
}

/** One feed family as returned by GET /api/admin/model-news. */
export interface NewsFamily {
  family: string;
  refreshedAt: string | null;
  items: NewsItem[];
  dismissedIds: string[];
}

export type WeightChangeStatus = "checking" | "changed" | "unchanged" | "error";
