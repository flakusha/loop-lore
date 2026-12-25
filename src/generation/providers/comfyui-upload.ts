// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ComfyUI input-image upload (split from comfyui.ts for file size).
 * POSTs multipart to `/upload/image` with overwrite and surfaces the
 * stored filename for LoadImage nodes.
 */
import { safeJsonStringify, } from "../../utils";
import { proxyForUrl, safeFetch, } from "../../utils/safe-fetch";

interface ComfyImageUploadOptions {
  baseUrl: string;
  timeoutMs: number;
  buffer: Buffer;
  filename: string;
  apiKey?: string;
}

/**
 * Single-image POST core shared by the single and ordered-multi helpers.
 * @throws {Error} on request failure or a missing stored filename
 */
async function postUploadImage(options: ComfyImageUploadOptions,): Promise<string> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(options.buffer,),], { type: "image/png", },), options.filename,);
  form.append("overwrite", "true",);

  const result = await safeFetch<{ name?: string }>(`${options.baseUrl}/upload/image`, {
    method: "POST",
    headers: options.apiKey ? { authorization: `Bearer ${options.apiKey}`, } : undefined,
    body: form,
    timeout: options.timeoutMs,
    proxy: proxyForUrl(options.baseUrl,),
  },);

  if (!result.ok) {
    throw new Error(
      `ComfyUI image upload failed${result.status ? ` [${result.status}]` : ""}: ${result.error.message}`,
    );
  }

  if (!result.data.name) {
    throw new Error("ComfyUI upload returned no filename",);
  }

  return result.data.name;
}

/**
 * Upload an input image for LoadImage nodes to reference.
 * @param baseUrl - ComfyUI base URL
 * @param timeoutMs - request timeout in ms
 * @param buffer - image bytes
 * @param filename - name the file gets in the ComfyUI input directory
 * @param apiKey - optional Bearer credential for proxy-fronted engines
 * @returns the stored filename (pass to LoadImage's `image` input)
 * @throws {Error} on request failure or a missing stored filename
 */
export async function uploadImageToComfy(
  baseUrl: string,
  timeoutMs: number,
  buffer: Buffer,
  filename: string,
  apiKey?: string,
): Promise<string> {
  return postUploadImage({ baseUrl, timeoutMs, buffer, filename, apiKey, },);
}

export interface ComfyMultiImageUploadOptions {
  timeoutMs: number;
  images: ReadonlyArray<{ buffer: Buffer; filename: string }>;
  apiKey?: string;
}

/**
 * Upload an ordered set of input images as N sequential single-part
 * `/upload/image` POSTs — one `image` part per request with `overwrite=true`
 * (ComfyUI accepts one file per request, so the sequential shape is the
 * delivered wire format).
 * @param baseUrl - ComfyUI base URL
 * @param options - timeout, ordered (buffer, filename) images, optional apiKey
 * @returns stored filenames in the input position order
 * @throws {Error} on the first failing upload, naming the failing index; no
 * retry and no partial list
 */
export async function uploadImagesToComfy(
  baseUrl: string,
  options: ComfyMultiImageUploadOptions,
): Promise<string[]> {
  const stored: string[] = [];
  for (const [index, image,] of options.images.entries()) {
    try {
      stored.push(
        await postUploadImage({
          baseUrl,
          timeoutMs: options.timeoutMs,
          buffer: image.buffer,
          filename: image.filename,
          apiKey: options.apiKey,
        },),
      );
    } catch (cause) {
      throw new Error(
        `ComfyUI upload failed at index ${index}/${options.images.length}: ${
          cause instanceof Error ? cause.message : String(cause,)
        }`,
        { cause, },
      );
    }
  }

  return stored;
}

/** Reference to the ComfyUI input file a mask is overlaid onto. */
export interface ComfyUIMaskOriginalRef {
  filename: string;
  type?: string;
  subfolder?: string;
}

/**
 * POST a mask to ComfyUI's `/upload/mask` endpoint. The mask is applied to the
 * alpha channel of `originalRef`, so a mask cannot be uploaded before its
 * target image has been uploaded in the same run.
 * @param baseUrl - ComfyUI base URL
 * @param timeoutMs - request timeout in ms
 * @param buffer - mask image bytes
 * @param filename - name for the stored mask
 * @param originalRef - uploaded input image the mask overlays
 * @param apiKey - optional Bearer credential for proxy-fronted engines
 * @returns the stored filename
 * @throws {Error}
 */
export async function uploadMaskToComfy(
  baseUrl: string,
  timeoutMs: number,
  buffer: Buffer,
  filename: string,
  originalRef: ComfyUIMaskOriginalRef,
  apiKey?: string,
): Promise<string> {
  const form = new FormData();
  form.append("image", new Blob([new Uint8Array(buffer,),], { type: "image/png", },), filename,);
  const encodedRef = safeJsonStringify(originalRef,);
  if (!encodedRef.ok) { throw new Error("ComfyUI mask original_ref could not be serialized",); }
  form.append("original_ref", encodedRef.value,);
  form.append("overwrite", "true",);

  const result = await safeFetch<{ name?: string }>(`${baseUrl}/upload/mask`, {
    method: "POST",
    headers: apiKey ? { authorization: `Bearer ${apiKey}`, } : undefined,
    body: form,
    timeout: timeoutMs,
    proxy: proxyForUrl(baseUrl,),
  },);

  if (!result.ok) {
    throw new Error(
      `ComfyUI mask upload failed${result.status ? ` [${result.status}]` : ""}: ${result.error.message}`,
    );
  }

  if (!result.data.name) {
    throw new Error("ComfyUI mask upload returned no filename",);
  }

  return result.data.name;
}
