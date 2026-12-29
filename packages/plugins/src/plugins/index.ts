// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin System — Barrel exports
 */
export { loadAllPlugins, dispatchPluginRoute, unloadAllPlugins, registry } from "./loader";
export { PLUGIN_ORIGIN_CAPABILITIES } from "./registry";
export {
  PluginTrustRefusal,
  PLUGIN_ORIGIN_WRITE_AUTHORITY,
  isWriteAuthorityAllowed,
  type PluginTrustRefusalOpts,
  type PluginTrustRefusalReason,
} from "./registry-policy";
export { emitPluginEvent, type EmitOptions } from "./event-bus";
export { executePluginTool, undoPluginTool, DEFAULT_TOOL_TIMEOUT_MS } from "./tool-executor";
export {
  assertToolPolicySatisfied,
  assertToolWriteAuthority,
  DestructiveToolError,
  isStrictCodegenActive,
  ToolPolicyError,
  STRICT_CODEGEN_CLAIM,
  STRICT_CODEGEN_FLAG,
  type ToolPolicyTag,
} from "./tool-policy";

export type { PluginCaller, } from "./route-access";
export {
  warnIfAccessFieldsAreInert,
  type LoadAllPluginsOpts,
} from "./solo-mode-warning";
export {
  getComponentsForMountPoint,
  KNOWN_MOUNT_POINTS,
  type MountPointLocation,
} from "./mount-points";
export { mergePluginConfig } from "./config-merge";
export { buildConfigForm, validatePluginManifest, warnOnInvalidManifest, } from "./manifest-validator";
export { setPluginTrustConfig, getPluginTrustConfig, verifyPluginProvenance, canEnablePlugin, resolveTrustTier, } from "./plugin-provenance";
export { getDeclaredSandboxTools, } from "./manifest-records";
export {
  validateCharacterForBundle,
  getRequirementsForBundle,
  FANTASY_RPG_REQUIREMENTS,
  type BundleValidationOutcome,
} from "./bundles";
export type {
  PluginManifest,
  PluginContext,
  PluginLogger,
  PluginOrigin,
  PluginCapability,
  LoadedPlugin,
  RouteDefinition,
  ToolDefinition,
  ToolResult,
  ToolExecutionContext,
  AgentRoleDefinition,
  UIComponentDefinition,
  EventHandlerDefinition,
  PromptContribution,
  PromptInterceptContext,
  PromptInterceptorDefinition,
  MigrationDefinition,
  PluginConfigSchema,
  BundleCharacterRequirements,
  ConfigField,
  ContentProvenance,
  MarketplaceEntry,
  PluginEntrypoint,
  InstallSourceRecord,
  UpdateNoticeRecord,
  DestructiveToolSpec,
  ToolGroup,
  WriteAuthority,
  SandboxDeclarations,
} from "./types";
