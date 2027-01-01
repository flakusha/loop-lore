// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin System — Barrel exports
 */
export { dispatchPluginEvent, type EmitOptions, emitPluginEvent, type PluginEventDispatchResult, } from "./event-bus";
export { dispatchPluginRoute, loadAllPlugins, registry, unloadAllPlugins, } from "./loader";
export { PLUGIN_ORIGIN_CAPABILITIES, } from "./registry";
export {
  isWriteAuthorityAllowed,
  PLUGIN_ORIGIN_WRITE_AUTHORITY,
  PluginTrustRefusal,
  type PluginTrustRefusalOpts,
  type PluginTrustRefusalReason,
} from "./registry-policy";
export { DEFAULT_TOOL_TIMEOUT_MS, executePluginTool, undoPluginTool, } from "./tool-executor";
export {
  assertToolPolicySatisfied,
  assertToolWriteAuthority,
  DestructiveToolError,
  isStrictCodegenActive,
  STRICT_CODEGEN_CLAIM,
  STRICT_CODEGEN_FLAG,
  ToolPolicyError,
  type ToolPolicyTag,
} from "./tool-policy";

export {
  type BundleValidationOutcome,
  FANTASY_RPG_REQUIREMENTS,
  getRequirementsForBundle,
  validateCharacterForBundle,
} from "./bundles";
export { mergePluginConfig, } from "./config-merge";
export { getDeclaredSandboxTools, } from "./manifest-records";
export { buildConfigForm, validatePluginManifest, warnOnInvalidManifest, } from "./manifest-validator";
export { getComponentsForMountPoint, KNOWN_MOUNT_POINTS, type MountPointLocation, } from "./mount-points";
export {
  canEnablePlugin,
  getPluginTrustConfig,
  resolveTrustTier,
  setPluginTrustConfig,
  verifyPluginProvenance,
} from "./plugin-provenance";
export type { PluginCaller, } from "./route-access";
export { type LoadAllPluginsOpts, warnIfAccessFieldsAreInert, } from "./solo-mode-warning";
export type {
  AgentRoleDefinition,
  BundleCharacterRequirements,
  ConfigField,
  ContentProvenance,
  DestructiveToolSpec,
  EventHandlerDefinition,
  HookMatcher,
  HookPhase,
  HookResult,
  InstallSourceRecord,
  LoadedPlugin,
  MarketplaceEntry,
  MigrationDefinition,
  PluginCapability,
  PluginConfigSchema,
  PluginContext,
  PluginEntrypoint,
  PluginLogger,
  PluginManifest,
  PluginOrigin,
  PromptContribution,
  PromptInterceptContext,
  PromptInterceptorDefinition,
  RouteDefinition,
  SandboxDeclarations,
  ToolDefinition,
  ToolExecutionContext,
  ToolGroup,
  ToolResult,
  UIComponentDefinition,
  UpdateNoticeRecord,
  WriteAuthority,
} from "./types";
