// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Boot seam against the ComfyUI backend for IVSS restart adoption: the sweep
 * asks it whether an interrupted render's prompt actually finished, and it
 * downloads the finished outputs for persistence. IVSS is optional — a box
 * without a ComfyUI video provider gets a null seam and the sweep fails
 * every interrupted fragment exactly as before.
 */
import type { Config, } from "../../config/schema";
import { getChildLogger, } from "../../logger";
import type { ComfyUIOutputFile, ComfyUIOutputKind, } from "../providers/comfyui";
import { ComfyUIClient, } from "../providers/comfyui";
import { createComfyUIClient, } from "../providers/comfyui-client-factory";

/** What the provider said about one interrupted render. */
export type IvssProviderVerdict =
  | { done: true; refs: Array<{ kind: ComfyUIOutputKind; file: ComfyUIOutputFile }> }
  | { done: false };

/** Provider seam the boot sweep needs; the real client satisfies it. */
export interface IvssRestartProvider {
  /** Ask whether the prompt finished; rejects on an unreachable backend. */
  poll(promptId: string,): Promise<IvssProviderVerdict>;
  /** Download one finished output file. */
  downloadFile(file: ComfyUIOutputFile,): Promise<Buffer>;
  /** Where adopted outputs are persisted. */
  uploadDir: string;
}

/** Wall-clock budget for one boot poll against the backend. */
export const RESTART_PROVIDER_BUDGET_MS = 10_000;

/**
 * Build the boot provider from config.
 * @param options - loaded config; `budgetMs` overrides the poll budget (tests)
 * @returns the provider, or null when no ComfyUI video provider is configured
 * or its client cannot be constructed — IVSS never aborts boot.
 */
export function createIvssRestartProvider(
  options: { config: Config; budgetMs?: number },
): IvssRestartProvider | null {
  const video = options.config.generation?.providers?.video?.find(
    (provider,) => provider.apiFamily === "comfyui",
  );

  if (!video) { return null; }

  let client: ComfyUIClient;
  try {
    client = createComfyUIClient(video,);
  } catch (error) {
    getChildLogger("ivss-restart",)?.warn("IVSS restart provider unavailable", {
      error: error instanceof Error ? error.message : String(error,),
    },);

    return null;
  }

  const budgetMs = options.budgetMs ?? RESTART_PROVIDER_BUDGET_MS;

  return {
    uploadDir: options.config.assets.uploadDir,
    async poll(promptId: string,): Promise<IvssProviderVerdict> {
      let clearBudget: (() => void) | undefined;
      try {
        return await Promise.race([
          client.pollResult(promptId,).then((result,) =>
            result.done && result.files && result.files.length > 0
              ? { done: true, refs: result.files, } as IvssProviderVerdict
              : { done: false, } as IvssProviderVerdict
          ),
          new Promise<never>((_resolve, reject,) => {
            const timer = setTimeout(
              () => reject(new Error(`ComfyUI restart poll exceeded ${budgetMs}ms`,),),
              budgetMs,
            );

            clearBudget = () => clearTimeout(timer,);
          },),
        ],);
      } finally {
        clearBudget?.();
      }
    },
    downloadFile: (file,) => client.downloadFile(file,),
  };
}
