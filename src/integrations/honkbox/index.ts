// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Honkbox integration — capability registry and Custom-provider wiring. */

export {
  cleanupHonkboxArtifact,
  DEFAULT_HONKBOX_ARTIFACT_MAX_BYTES,
  downloadHonkboxArtifactToTempFile,
  getHonkboxArtifactBytes,
  HONKBOX_ARTIFACTS_PATH,
  honkboxArtifactByteCap,
  HonkboxArtifactDeliveryUnavailableError,
  HonkboxArtifactValidationError,
  putHonkboxArtifact,
} from "./artifacts";
export type {
  DownloadedHonkboxArtifact,
  HonkboxArtifactByteRange,
  HonkboxArtifactClientOptions,
  HonkboxStoredArtifact,
} from "./artifacts";
export {
  assertNoDoubleGpuAdmission,
  clearHonkboxCapabilitiesCache,
  DEFAULT_HONKBOX_PROBE_TIMEOUT_MS,
  getHonkboxCapabilities,
  HONKBOX_CAPABILITIES_PATH,
  HONKBOX_FEATURE_KEYS,
  HONKBOX_PROBE_CACHE_TTL_MS,
  HONKBOX_SUPPORTED_API_MAJOR,
  honkboxAdmissionDecision,
  HonkboxAdmissionError,
  honkboxCacheKey,
  isHonkboxExternalToolAvailable,
  isHonkboxFeatureEnabled,
  normalizeHonkboxBaseUrl,
  parseHonkboxCapabilities,
  peekHonkboxCapabilities,
  probeHonkboxCapabilities,
  refreshHonkboxCapabilities,
} from "./capabilities";
export type {
  GetHonkboxCapabilitiesOptions,
  HonkboxAdmissionDecision,
  HonkboxAdmissionOwner,
  HonkboxAudioCppFeature,
  HonkboxAuth,
  HonkboxCapabilities,
  HonkboxCapabilityKey,
  HonkboxControlNetFeature,
  HonkboxFeatureFlags,
  HonkboxFeatureKey,
  HonkboxFormatLimits,
  HonkboxFormats,
  HonkboxModelCatalogSearchCapability,
  HonkboxModelLifecycle,
  HonkboxModelLifecycleDownloads,
  HonkboxModelLifecycleSharing,
  HonkboxOpenScadLimits,
  HonkboxOutputFormat,
  HonkboxProbeFailure,
  HonkboxProbeReason,
  HonkboxProbeResult,
  HonkboxProbeSuccess,
  HonkboxQueue,
  HonkboxQueueKind,
  HonkboxServerInfo,
  HonkboxVisionFeature,
  ProbeHonkboxOptions,
} from "./capabilities";
export {
  submitHonkboxOpenScadJob,
  validateHonkboxOpenScadRequest,
} from "./openscad";
export { HonkboxOpenScadConflictError, } from "./openscad";
export type {
  OpenScadCompletionArtifact,
  OpenScadJobAccepted,
  OpenScadJobCompletion,
  OpenScadJobRequest,
  OpenScadProp,
  OpenScadRequestValidation,
  SubmitHonkboxOpenScadJobOptions,
} from "./openscad";
export {
  fetchHonkboxOpenScadManifest,
  HonkboxOpenScadManifestError,
  ingestHonkboxOpenScadJobResult,
} from "./openscad-ingest";
export type {
  IngestHonkboxOpenScadJobResultOutcome,
} from "./openscad-ingest";
export {
  cancelHonkboxJob,
  cancelHonkboxJobOnAbort,
  HonkboxAuthError,
  HonkboxCapabilityUnavailableError,
  HonkboxScopeError,
  openHonkboxEventStream,
  readHonkboxFramesResuming,
  runHonkboxChatTurn,
  runHonkboxImageJob,
  setupHonkboxCustomProvider,
} from "./provider";
export type {
  HonkboxArtifactDeliveryOptions,
  HonkboxArtifactDeliveryOutcome,
  HonkboxDispatchOptions,
  HonkboxImageArtifact,
} from "./provider";
export {
  honkboxChatBaseUrl,
  honkboxCustomProviderConfig,
  honkboxImageBaseUrl,
} from "./provider-config";
export type {
  HonkboxCustomProviderOptions,
} from "./provider-config";

export {
  ingestHonkboxJobResult,
  parseHonkboxJobEvent,
  parseSseEnvelope,
  readHonkboxFrames,
  reconcileJobArtifacts,
  selectHonkboxArtifact,
} from "./result-ingest";
export type {
  HonkboxJobEvent,
  IngestHonkboxJobResultOptions,
  IngestHonkboxJobResultOutcome,
  SseEnvelope,
} from "./result-ingest";

export {
  HONKBOX_BLENDER_JOB_PATH,
  HONKBOX_BLENDER_TOOL_CAPABILITY,
  HONKBOX_BLENDER_TOOL_ID,
  HONKBOX_MESH_REROUTE_PATH,
  HonkboxBlenderUnavailableError,
  submitHonkboxBlenderJob,
  submitHonkboxMeshReroute,
} from "./blender";
export type {
  BlenderJobAccepted,
  BlenderJobRequest,
  BlenderMeshFormat,
  BlenderStage,
  MeshRerouteHints,
  MeshRerouteOutcome,
  MeshRerouteRequest,
  SubmitHonkboxBlenderOptions,
} from "./blender";
export {
  HONKBOX_BLENDER_ARTIFACT_KIND,
  ingestBlenderJobArtifact,
  selectBlenderArtifact,
} from "./blender-ingest";
export type {
  BlenderArtifactIngest,
  IngestBlenderJobArtifactOptions,
  IngestBlenderJobArtifactOutcome,
} from "./blender-ingest";
export {
  createHonkboxCatalogSearchBridge,
  DEFAULT_HONKBOX_CATALOG_READ_TIMEOUT_MS,
  HONKBOX_CATALOG_DETAIL_PATH,
  HONKBOX_CATALOG_SEARCH_PATH,
  honkboxCatalogDetailPath,
  honkboxCatalogSearchPath,
  parseHonkboxCatalogDetail,
  parseHonkboxCatalogSearchResponse,
} from "./catalog-search";
export type {
  HonkboxCatalogDetailResult,
  HonkboxCatalogFailure,
  HonkboxCatalogOperation,
  HonkboxCatalogSearchBridge,
  HonkboxCatalogSearchBridgeOptions,
  HonkboxCatalogSearchResponse,
  HonkboxCatalogSearchResult,
  HonkboxRemoteCatalogDownloadRef,
  HonkboxRemoteCatalogFile,
  HonkboxRemoteCatalogModel,
} from "./catalog-search";
export {
  buildHonkboxDownloadRequest,
  buildHonkboxDownloadRequestFromRef,
  createHonkboxDownloadClient,
  DEFAULT_HONKBOX_DOWNLOAD_TIMEOUT_MS,
  HONKBOX_DOWNLOAD_KINDS,
  HONKBOX_DOWNLOAD_VERIFY_PATH,
  parseHonkboxDownloadAccepted,
  parseHonkboxDownloadDryRunPlan,
  parseHonkboxDownloadVerifyResult,
} from "./downloads";
export type {
  HonkboxDownloadAccepted,
  HonkboxDownloadCancelResult,
  HonkboxDownloadClient,
  HonkboxDownloadClientOptions,
  HonkboxDownloadCreateInput,
  HonkboxDownloadCreateResult,
  HonkboxDownloadDryRunFile,
  HonkboxDownloadDryRunPlan,
  HonkboxDownloadFailure,
  HonkboxDownloadKind,
  HonkboxDownloadOperation,
  HonkboxDownloadRequestBody,
  HonkboxDownloadVerifyCallResult,
  HonkboxDownloadVerifyInput,
  HonkboxDownloadVerifyResult,
} from "./downloads";
export {
  createHonkboxModelLifecycleBridge,
  DEFAULT_HONKBOX_MODEL_READ_TIMEOUT_MS,
  HONKBOX_CATALOG_PATH,
  HONKBOX_DOWNLOADS_PATH,
  HONKBOX_MODELS_FIT_PATH,
} from "./model-lifecycle";
export type {
  HonkboxModelLifecycleBridge,
  HonkboxModelLifecycleBridgeOptions,
  HonkboxModelReadOperation,
  HonkboxModelReadResult,
} from "./model-lifecycle";
export { honkboxModelRoleHints, } from "./models";
export type {
  HonkboxModelCapabilities,
  HonkboxModelRoleHints,
} from "./models";
