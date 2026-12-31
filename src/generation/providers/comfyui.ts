// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 400

/**
 * ComfyUI Provider — HTTP/WebSocket client for ComfyUI API. Submits
 * workflow JSON, polls for execution, and retrieves generated images.
 * Reference: docs/spec/integrations/image-generation.md §ComfyUI
 */

import { proxyForUrl, safeFetch, } from "../../utils";
import { errorDetail, } from "../../utils/safe-fetch";
import { validateProviderUrl, } from "../../utils/url-validation";
import { downloadComfyFile, } from "./comfyui-download";
import {
  type ComfyUIPollResult,
  pollComfyResult,
  waitForComfyFiles,
} from "./comfyui-poll";
import { type ComfyUIProgressEvent, subscribeProgress, } from "./comfyui-progress";
import { type ComfyUIMaskOriginalRef, uploadImageToComfy, uploadMaskToComfy, } from "./comfyui-upload";

/** */
export type ComfyUIWorkflow = Record<
  string,
  {
    inputs: Record<string, unknown>;
    class_type: string;
    _meta?: { title?: string };
  }
>;

/** */
export interface ComfyUIPromptResult {
  prompt_id: string;
  number?: number;
  node_errors?: Record<string, { class_type: string; errors: unknown[] }>;
}

/** Status object ComfyUI actually returns in /history entries. */
export interface ComfyUIHistoryStatus {
  status_str: "success" | "error" | string;
  completed: boolean;
  messages?: Array<[string, Record<string, unknown>,]>;
}

/** */
export interface ComfyUIExecutionStatus {
  prompt_id: string;
  status:
    | "pending"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | ComfyUIHistoryStatus;
  progress?: { value: number; max: number };
  outputs?: Record<string, ComfyUINodeOutput>;
  error?: string;
}

/** One output file entry emitted by a ComfyUI save node. */
export interface ComfyUIOutputFile {
  filename: string;
  subfolder?: string;
  type?: string;
  /** MIME type when the save node supplies one (DaSiWa, VHS). */
  format?: string;
}

/** Media kind of an output bucket (SaveImage / SaveAudio / SaveVideo). */
export type ComfyUIOutputKind = "image" | "audio" | "video" | "other";

/** Per-node execution outputs; buckets vary by save node, not by media type. */
export interface ComfyUINodeOutput {
  images?: ComfyUIOutputFile[];
  audio?: ComfyUIOutputFile[];
  videos?: ComfyUIOutputFile[];
  gifs?: ComfyUIOutputFile[];
  /** KJNodes checkpoint bucket; carries .safetensors latent packages. */
  files?: ComfyUIOutputFile[];
  /** Core SaveVideo marks animated output; JSON delivers the tuple as [true]. */
  animated?: unknown;
}

/** A downloaded output file with the kind of media it holds. */
export interface ComfyUIDownloadedFile {
  kind: ComfyUIOutputKind;
  buffer: Buffer;
}

// Output buckets that are not `images` moved to comfyui-poll.ts with the polling code.

/** */
export interface ComfyUINodeInfo {
  name: string;
  display_name: string;
  category: string;
  input: { required?: Record<string, unknown>; optional?: Record<string, unknown> };
  output: unknown[];
  output_name: string[];
}

/** */
export interface ComfyUIClientOptions {
  baseUrl: string;
  timeout?: number;
  pollIntervalMs?: number;
  /**
   * Optional credential for reverse-proxy-fronted servers — sent as
   * `Authorization: Bearer <apiKey>` on every request when set. Stock
   * ComfyUI is unauthenticated, so this stays undefined for local engines.
   */
  apiKey?: string;
  /** Per-call id echoed in /prompt and in the progress socket's client filter. */
  clientId?: string;
  /** Optional progress sink; events are already filtered to this client's prompt. */
  onProgress?: (event: ComfyUIProgressEvent,) => void;
}

/** */
export class ComfyUIClient {
  readonly baseUrl: string;
  private timeout: number;
  private pollIntervalMs: number;
  private apiKey?: string;
  private clientId?: string;
  private onProgress?: (event: ComfyUIProgressEvent,) => void;

  /**
   * @param options - client options (baseUrl, timeout, poll interval, credential)
   * @throws when the base URL fails provider validation
   */
  constructor(options: ComfyUIClientOptions,) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "",);
    this.timeout = options.timeout ?? 120_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 500;
    this.apiKey = options.apiKey;
    this.clientId = options.clientId;
    this.onProgress = options.onProgress;

    const validated = validateProviderUrl(this.baseUrl,);
    if (!validated.ok) {
      throw new Error(`Invalid ComfyUI URL: ${validated.error}`,);
    }
  }

  /** Auth headers for proxy-fronted engines; empty for stock ComfyUI. */
  private authHeaders(): Record<string, string> {
    return this.apiKey ? { authorization: `Bearer ${this.apiKey}`, } : {};
  }

  /**
   * Submit a workflow for execution.
   * @param workflow - ComfyUI API-format workflow JSON
   * @returns prompt_id for tracking execution
   * @throws {Error} When ComfyUI rejects the prompt with a non-OK status.
   */
  async submitWorkflow(workflow: ComfyUIWorkflow,): Promise<ComfyUIPromptResult> {
    const url = `${this.baseUrl}/prompt`;
    const result = await safeFetch<ComfyUIPromptResult>(url, {
      method: "POST",
      headers: this.authHeaders(),
      body: { prompt: workflow, ...(this.clientId ? { client_id: this.clientId, } : {}), },
      timeout: this.timeout,
      includeErrorBody: true,
      handle401: false,
      proxy: proxyForUrl(url,),
    },);

    if (!result.ok) {
      if (result.status === undefined) { throw result.error; }
      throw new Error(`ComfyUI prompt submission failed [${result.status}]: ${errorDetail(result.error, "unknown",)}`,);
    }

    return result.data;
  }

  /**
   * Poll for execution result by prompt_id.
   *
   * Returns null if not yet complete, throws on failure.
   * @param promptId - prompt id from submitWorkflow
   * @returns completion state with images or error
   * @throws {Error} When the history fetch returns a non-OK status.
   */
  async pollResult(promptId: string,): Promise<ComfyUIPollResult> {
    return pollComfyResult(this.baseUrl, promptId, this.apiKey,);
  }

  /**
   * Wait for workflow completion with polling.
   * @param promptId - the prompt_id from submitWorkflow
   * @param timeoutMs - max wait time in ms (overrides client timeout)
   * @param cancel - abort signal / cancel probe so Stop interrupts the wait
   * @returns list of generated image filenames
   * @throws {Error} When execution reports failure, is cancelled, or the deadline elapses first.
   */
  async waitForFiles(
    promptId: string,
    timeoutMs?: number,
    cancel?: { signal?: AbortSignal; isCancelled?: () => boolean },
  ): Promise<{ kind: ComfyUIOutputKind; file: ComfyUIOutputFile }[]> {
    const progress = this.clientId
      ? subscribeProgress({
        baseUrl: this.baseUrl,
        clientId: this.clientId,
        promptId,
        onProgress: (event,) => this.onProgress?.(event,),
        timeoutMs: this.timeout,
      },)
      : undefined;

    try {
      return await waitForComfyFiles(this.baseUrl, promptId, {
        timeoutMs: timeoutMs ?? this.timeout,
        pollIntervalMs: this.pollIntervalMs,
        apiKey: this.apiKey,
        signal: cancel?.signal,
        isCancelled: cancel?.isCancelled,
      },);
    } finally {
      progress?.close();
    }
  }

  /**
   * Wait for workflow completion, returning image filenames (back-compat view
   * of `waitForFiles`).
   * @param promptId - the prompt_id from submitWorkflow
   * @param timeoutMs - max wait time in ms (overrides client timeout)
   * @returns list of generated image filenames
   * @throws {Error} When execution reports failure or the deadline elapses first.
   */
  async waitForCompletion(promptId: string, timeoutMs?: number,): Promise<string[]> {
    const files = await this.waitForFiles(promptId, timeoutMs,);
    return files.filter((f,) => f.kind === "image").map((f,) => f.file.filename);
  }

  /**
   * Cancel a running execution.
   * @param promptId - when provided, targets that prompt via
   * `{ prompt_id }`; when omitted, interrupts box-globally.
   */
  async cancelExecution(promptId?: string,): Promise<void> {
    const url = `${this.baseUrl}/interrupt`;
    const hasPrompt = promptId !== undefined && promptId.length > 0;
    await safeFetch<string>(url, {
      method: "POST",
      headers: hasPrompt
        ? { ...this.authHeaders(), "Content-Type": "application/json", }
        : this.authHeaders(),
      ...(hasPrompt ? { body: { prompt_id: promptId, }, } : {}),
      timeout: 10_000,
      parseJson: false,
      handle401: false,
      proxy: proxyForUrl(url,),
    },);
  }

  /**
   * Discover available nodes and their inputs.
   * @returns node info keyed by node name
   * @throws {Error} When object_info returns a non-OK status.
   */
  async getNodeInfo(): Promise<Record<string, ComfyUINodeInfo>> {
    const url = `${this.baseUrl}/object_info`;
    const result = await safeFetch<Record<string, ComfyUINodeInfo>>(url, {
      headers: this.authHeaders(),
      timeout: 10_000,
      handle401: false,
      proxy: proxyForUrl(url,),
    },);

    if (!result.ok) {
      if (result.status === undefined) { throw result.error; }
      throw new Error(`ComfyUI object_info failed [${result.status}]`,);
    }

    return result.data;
  }

  /**
   * List model folder names advertised by `/models`.
   * @returns folder names (e.g. `diffusion_models`, `clip`, `vae`)
   * @throws {Error} When the models endpoint returns a non-OK status.
   */
  async listModelFolders(): Promise<string[]> {
    const result = await safeFetch<string[]>(`${this.baseUrl}/models`, {
      headers: this.authHeaders(),
      timeout: 10_000,
      handle401: false,
      proxy: proxyForUrl(this.baseUrl,),
    },);

    if (!result.ok) {
      if (result.status === undefined) { throw result.error; }
      throw new Error(`ComfyUI models failed [${result.status}]`,);
    }

    return result.data;
  }

  /**
   * List model file names in one folder (including subfolders, ComfyUI's
   * `recursive: true` default).
   * @param folder - ComfyUI model folder name
   * @returns file names; nested files use `<subfolder>/<file>`
   * @throws {Error} When the folder endpoint returns a non-OK status.
   */
  async listModelFolder(folder: string,): Promise<string[]> {
    const url = `${this.baseUrl}/models/${encodeURIComponent(folder,)}`;
    const result = await safeFetch<string[]>(url, {
      headers: this.authHeaders(),
      timeout: 10_000,
      handle401: false,
      proxy: proxyForUrl(url,),
    },);

    if (!result.ok) {
      if (result.status === undefined) { throw result.error; }
      throw new Error(`ComfyUI model folder ${folder} failed [${result.status}]`,);
    }

    return result.data;
  }

  /**
   * Download a generated image by filename.
   * @param filename - as returned from pollResult / waitForCompletion
   * @param subfolder - optional subfolder from ComfyUI output
   * @param type - output type ("output" default, "temp")
   * @returns the image bytes
   * @throws {Error} When the image fetch returns a non-OK status.
   * @throws {SafeBufferError} When the bytes exceed the safe buffer limit.
   */
  async downloadImage(
    filename: string,
    subfolder?: string,
    type: "output" | "temp" = "output",
  ): Promise<Buffer> {
    return this.downloadFile({ filename, subfolder, type, },);
  }

  /**
   * Download any ComfyUI output file (image, audio, video) by reference.
   * @param file - output file reference from pollResult / waitForFiles
   * @returns the file bytes
   * @throws {Error} When the view fetch returns a non-OK status.
   * @throws {SafeBufferError} When the bytes exceed the safe buffer limit.
   */
  async downloadFile(file: ComfyUIOutputFile,): Promise<Buffer> {
    return downloadComfyFile(this.baseUrl, file, this.apiKey,);
  }

  /**
   * Run a workflow end-to-end: submit → wait → download images.
   * @param workflow
   * @returns array of image buffers
   */
  async runWorkflow(workflow: ComfyUIWorkflow,): Promise<Buffer[]> {
    const { prompt_id, } = await this.submitWorkflow(workflow,);
    const filenames = await this.waitForCompletion(prompt_id,);

    const buffers: Buffer[] = [];
    for (const filename of filenames) {
      buffers.push(await this.downloadImage(filename,),);
    }

    return buffers;
  }

  /**
   * Run a workflow end-to-end: submit → wait → download every output file.
   * @param workflow
   * @returns downloaded files tagged with their media kind
   */
  async runWorkflowFiles(workflow: ComfyUIWorkflow,): Promise<ComfyUIDownloadedFile[]> {
    const { prompt_id, } = await this.submitWorkflow(workflow,);
    const refs = await this.waitForFiles(prompt_id,);

    const files: ComfyUIDownloadedFile[] = [];
    for (const { kind, file, } of refs) {
      files.push({ kind, buffer: await this.downloadFile(file,), },);
    }

    return files;
  }

  /**
   * Upload an input image for LoadImage nodes.
   * @param buffer - image bytes
   * @param filename - name the file gets in the ComfyUI input directory
   * @returns the stored filename (pass to LoadImage's `image` input)
   */
  async uploadImage(buffer: Buffer, filename: string,): Promise<string> {
    return uploadImageToComfy(this.baseUrl, this.timeout, buffer, filename, this.apiKey,);
  }

  /**
   * Upload a mask for a previously uploaded input image.
   * @param buffer - mask image bytes
   * @param filename - name for the stored mask
   * @param originalRef - the input image the mask overlays
   * @returns the stored mask filename
   */
  async uploadMask(
    buffer: Buffer,
    filename: string,
    originalRef: ComfyUIMaskOriginalRef,
  ): Promise<string> {
    return uploadMaskToComfy(this.baseUrl, this.timeout, buffer, filename, originalRef, this.apiKey,);
  }
}
