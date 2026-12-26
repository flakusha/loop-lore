// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 260

/**
 * ComfyUI Image Edit Provider — Executes templates via ComfyUI API
 *
 * Wraps the existing ComfyUIClient to run workflow templates,
 * download generated images, and store them as assets.
 * @module comfyui-provider
 */

import { randomUUID, } from "node:crypto";
import { loadConfig, } from "../../../../../src/config/load";
import type { Config, } from "../../../../../src/config/schema";
import { pickSdProvider, } from "../../../../../src/config/schema";
import { getDatabase, } from "../../../../../src/db";
import { ComfyUIClient, type ComfyUIWorkflow, } from "../../../../../src/generation/providers/comfyui";
import type { ComfyUIProgressEvent, } from "../../../../../src/generation/providers/comfyui-progress";
import { getLogger, } from "../../../../../src/logger";
import { extractImageMetadata, } from "../../assets/metadata";
import { createAsset, linkAsset, } from "../../assets/service";
import type { NodeDiscovery, } from "../node-availability";
import type {
  ImageEditBackend,
  ImageEditCategory,
  ImageEditExecuteOpts,
  ImageEditProvider,
  ImageEditRequest,
  ImageEditResult,
  WorkflowTemplate,
} from "../types";
import { uploadImageParams, } from "./comfyui-image-upload";

import { applyLoraSlots, resolveLoraSlotNode, } from "../../../../../src/generation/lora/apply-slots";
import { parseLoraString, } from "../templates/builtin/lora";

let _log: ReturnType<typeof getLogger> | null = null;
function log() {
  _log ??= getLogger();
  return _log;
}

/** Node class_type categories that indicate capability */
const CAPABILITY_NODE_MAP: Record<ImageEditCategory, string[]> = {
  txt2img: ["KSampler", "EmptyLatentImage",],
  img2img: ["VAEEncode",],
  inpaint: ["VAEEncodeForInpaint",],
  upscale: ["UpscaleModelLoader", "ImageUpscaleWithModel",],
  controlnet: ["ControlNetLoader", "ControlNetApply",],
};

/** Node discovery is re-queried at most once per minute. */
const NODE_DISCOVERY_TTL_MS = 60_000;

interface CachedNodeDiscovery {
  result: NodeDiscovery;
  expiresAt: number;
}

export class ComfyUIEditProvider implements ImageEditProvider {
  readonly name: ImageEditBackend = "comfyui";

  private nodeCache: CachedNodeDiscovery | null = null;

  /** Where the referenced input assets live. Defaults to the configured upload dir. */
  readonly #uploadDir: string | undefined;
  readonly #nodeCacheTtlMs: number;

  /**
   * @param options - Provider wiring
   * @param options.uploadDir - Directory the input assets live in; the config default when omitted
   * @param options.nodeCacheTtlMs - Discovery cache lifetime; tests shorten it to exercise expiry
   */
  constructor(options: { uploadDir?: string; nodeCacheTtlMs?: number } = {},) {
    this.#uploadDir = options.uploadDir;
    this.#nodeCacheTtlMs = options.nodeCacheTtlMs ?? NODE_DISCOVERY_TTL_MS;
  }

  /**
   * Deliberately not memoized: a cached client is immune to `mock.module`, which
   * rebinds the export but cannot reach an already-built instance — and keying the
   * cache on baseUrl is no better, since it still serves a stale instance when the
   * config is unchanged but the client class is swapped.
   *
   * `protected` so a test can hand the provider a stub client: the ComfyUI
   * protocol is reached through the network, and two test files that both stub
   * `globalThis.fetch` overwrite each other when the suite runs them in
   * parallel.
   * @param config
   */
  /**
   * Config seam: tests stub this instead of the real loader. The real
   * `loadConfig()` auto-seeds the instance env file and exports AUTH_* vars
   * into `process.env`, state that leaks into later test files in the same
   * bun process.
   */
  protected loadConfig(): Config {
    return loadConfig();
  }

  protected getClient(
    config?: Config,
    apiKey?: string,
    progress?: { clientId: string; onProgress: (event: ComfyUIProgressEvent,) => void },
  ): ComfyUIClient {
    const sdConfig = pickSdProvider((config ?? this.loadConfig()).generation.providers.sd, "edit",);

    return new ComfyUIClient({
      baseUrl: sdConfig?.baseUrl ?? "http://127.0.0.1:8188",
      timeout: sdConfig?.generationTimeout ?? 120_000,
      pollIntervalMs: 500,
      // A resolved BYO key wins; the operator's static key is the fallback
      // posture. Stock-unauthenticated servers keep undefined.
      apiKey: apiKey ?? sdConfig?.apiKey,
      clientId: progress?.clientId,
      onProgress: progress?.onProgress,
    },);
  }

  async healthCheck(): Promise<boolean> {
    try {
      const client = this.getClient();
      await client.getNodeInfo();
      return true;
    } catch {
      return false;
    }
  }

  async listCapabilities(): Promise<ImageEditCategory[]> {
    const nodes = await this.getInstalledNodes();
    const capabilities: ImageEditCategory[] = [];

    for (const [category, requiredNodeTypes,] of Object.entries(CAPABILITY_NODE_MAP,)) {
      const hasCapability = requiredNodeTypes.some((nodeType,) => nodes.has(nodeType,));
      if (hasCapability) {
        capabilities.push(category as ImageEditCategory,);
      }
    }

    return capabilities;
  }

  /**
   * Single source of truth for `/object_info` discovery. Failures are cached
   * as `reachable: false` for the same bounded TTL, so an unreachable server is
   * never flattened into an empty but reachable node set.
   * @returns the cached-or-fresh discovery result
   */
  async discoverNodes(): Promise<NodeDiscovery> {
    if (this.nodeCache && this.nodeCache.expiresAt > Date.now()) {
      return this.nodeCache.result;
    }

    let result: NodeDiscovery;
    try {
      const client = this.getClient();
      const nodeInfo = await client.getNodeInfo();
      result = { reachable: true, nodes: new Set(Object.keys(nodeInfo,),), };
    } catch (error) {
      log().error({ message: "Failed to discover ComfyUI nodes", error: String(error,), },);
      result = { reachable: false, nodes: new Set(), };
    }

    this.nodeCache = { result, expiresAt: Date.now() + this.#nodeCacheTtlMs, };
    return result;
  }

  /** Legacy node-set view; callers that need failure semantics use `discoverNodes()`. */
  async getInstalledNodes(): Promise<Set<string>> {
    return (await this.discoverNodes()).nodes;
  }

  async getNodeInfo() {
    const client = this.getClient();
    return client.getNodeInfo();
  }

  /** Invalidate the discovery cache; the only explicit refresh hook. */
  refreshNodes(): void {
    this.nodeCache = null;
  }

  /**
   * @param request
   * @param template
   * @param opts
   * @returns the rendered images for this request
   * @throws {Error} when an input image cannot be uploaded to ComfyUI
   * @throws {Error} when the workflow build or the ComfyUI prompt submission fails
   * @throws {SafeBufferError} when an output image exceeds the safe buffer limit during download
   */
  async execute(
    request: ImageEditRequest,
    template: WorkflowTemplate,
    opts: ImageEditExecuteOpts,
  ): Promise<ImageEditResult[]> {
    const onProgress = opts.onProgress;
    // One `loadConfig()` for both the client and the upload dir below.
    const config = this.loadConfig();
    const client = this.getClient(config, opts.apiKey, {
      clientId: randomUUID(),
      onProgress: (event: ComfyUIProgressEvent,) => {
        onProgress?.({
          status: "running",
          progress: event.max > 0 ? Math.min(1, event.value / event.max,) : undefined,
          message: event.node ? `Executing ${event.node}...` : "Executing workflow...",
        },);
      },
    },);

    const database = getDatabase();
    const uploadDir = this.#uploadDir ?? config.assets.uploadDir;

    onProgress?.({ status: "pending", message: "Building workflow...", },);

    // Inject emotion parameter into template params if provided
    const params = { ...request.params, };
    if (params.emotion) {
      params.emotion_modifier = this.getEmotionModifier(params.emotion as string,);
    }

    // A LoadImage node takes the name of a file in ComfyUI's OWN input
    // directory, so the image bytes have to be uploaded before the workflow is
    // built. The upload happens BEFORE the submission: a failed upload must
    // abort the run instead of queueing a filename ComfyUI has no bytes for.
    await uploadImageParams({
      client,
      template,
      params,
      database,
      uploadDir,
      ownerId: opts.ownerId,
      chatId: request.chatId,
    },);

    let workflow = template.build(params,);

    // Slot-style graphs carry their LoRAs in one node's rows. Graphs without
    // such a node are left untouched: their template owns the LoraLoader path.
    const slotNode = resolveLoraSlotNode(workflow,);
    if (slotNode) {
      const loras = parseLoraString((params.loras as string) ?? "",);
      if (loras.length > 0) {
        workflow = applyLoraSlots(
          workflow,
          slotNode,
          loras.map((entry,) => ({ filename: entry.path, strength: entry.strength, })),
        ) as ComfyUIWorkflow;
      }
    }

    onProgress?.({ status: "running", message: "Submitting to ComfyUI...", },);

    const { prompt_id, } = await client.submitWorkflow(workflow,);

    onProgress?.({ status: "running", progress: 0, message: "Executing workflow...", },);

    const filenames = await client.waitForCompletion(prompt_id, 120_000,);

    onProgress?.({ status: "running", progress: 0.9, message: "Downloading images...", },);

    const results: ImageEditResult[] = [];

    for (const filename of filenames) {
      const buffer = await client.downloadImage(filename,);
      const ext = (filename.split(".",).pop() ?? "png").toLowerCase();
      const meta = extractImageMetadata(buffer,);

      const { asset, } = await createAsset({
        database,
        input: {
          ownerId: opts.ownerId,
          filename,
          mimeType: `image/${ext === "jpg" ? "jpeg" : ext}`,
          assetType: "image",
          sizeBytes: buffer.length,
          buffer,
          altText: `ComfyUI ${template.name}: ${meta.width}x${meta.height} ${meta.format}`,
          // Each ComfyUI run is a new item. Without this, a run that returns
          // bytes matching an earlier one collapses onto that row and inherits
          // its id, visibility and shares.
          dedupe: false,
        },
        uploadDir,
        perceptualHash: config.assets.perceptualHash,
      },);

      if (request.chatId) {
        await linkAsset({
          database,
          assetId: asset.id,
          link: { entityType: "chat", entityId: request.chatId, label: template.name, },
        },);
      }

      if (request.messageId) {
        await linkAsset({
          database,
          assetId: asset.id,
          link: { entityType: "message", entityId: request.messageId, label: template.name, },
        },);
      }

      results.push({
        id: asset.id,
        filename: asset.filename,
        url: `/api/v1/assets/${asset.id}/raw`,
        mimeType: asset.mime_type,
      },);
    }

    onProgress?.({ status: "completed", progress: 1, },);

    log().info({
      message: "ComfyUI execution completed",
      prompt_id,
      images: results.length,
    },);

    return results;
  }

  /**
   * Get emotion-based prompt modifier for ComfyUI workflow.
   * Maps emotion types to descriptive prompt suffixes for conditioning nodes.
   * @param emotion
   */
  private getEmotionModifier(emotion: string,): string {
    const modifiers: Record<string, string> = {
      happy: "happy expression, smiling, bright eyes, cheerful",
      sad: "sad expression, downcast eyes, melancholy, sorrowful",
      angry: "angry expression, furrowed brow, intense gaze, furious",
      fearful: "fearful expression, wide eyes, trembling, scared",
      surprised: "surprised expression, raised eyebrows, wide eyes, astonished",
      disgusted: "disgusted expression, wrinkled nose, repulsed",
      neutral: "neutral expression, calm face, natural look",
      excited: "excited expression, enthusiastic, eager, thrilled",
      anxious: "anxious expression, worried brow, nervous, tense",
      calm: "calm expression, serene face, peaceful, composed",
      confused: "confused expression, tilted head, puzzled, bewildered",
      proud: "proud expression, confident, chin up, dignified",
      shameful: "shameful expression, looking away, embarrassed, guilty",
      loving: "loving expression, warm gaze, tender, affectionate",
      jealous: "jealous expression, envious, bitter, resentful",
      grateful: "grateful expression, thankful, appreciative, warm",
      bored: "bored expression, disinterested, vacant stare, apathetic",
      contemptuous: "contemptuous expression, sneering, disdainful look",
    };

    return modifiers[emotion] ?? "";
  }
}
