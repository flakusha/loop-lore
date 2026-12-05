// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared ComfyUI client factory for video providers — one construction point
 * for the run route and the boot restart provider so credentials and timeout
 * handling cannot drift between the two.
 */
import type { VideoProviderConfig, } from "../../config/schema";
import { ComfyUIClient, } from "./comfyui";

/**
 * Build the ComfyUI client for a configured video provider.
 * @param video - the provider entry (must carry `apiFamily: "comfyui"`)
 * @returns a client speaking the provider's base URL and timeout
 */
export function createComfyUIClient(video: VideoProviderConfig,): ComfyUIClient {
  return new ComfyUIClient({
    baseUrl: video.baseUrl,
    timeout: video.timeout,
    ...(video.apiKey ? { apiKey: video.apiKey, } : {}),
  },);
}
