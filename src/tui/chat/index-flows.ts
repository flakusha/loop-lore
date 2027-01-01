// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ChatWidget submit flows (image generation, asset upload, voice note,
 * generation status), split out of `chat/index.ts` so the widget class and
 * the flows stay under the size budget. Each flow takes the widget as its
 * host — same calls, no behavior change.
 */
import { asError, } from "../../utils";
import {
  getGenerationStatus,
  getOwnActiveCount,
  getQuotaState,
  getVideoJobStatus,
  type ImageGenCommandOptions,
  type ImageGenResult,
  type MessageAttachment,
  type UploadResult,
} from "./api";
import type { ChatMessage, } from "./types";

/**
 * The slice of the widget the submit flows need. `ChatWidget` satisfies it
 * structurally; tests can stub it.
 */
export interface FlowHost {
  chatId: string | null;
  sessionToken: string | undefined;
  showTyping(cancelable?: boolean,): void;
  hideTyping(): void;
  showError(message: string,): void;
  addMessage(message: ChatMessage,): void;
  generateImage(prompt: string, options?: ImageGenCommandOptions,): Promise<ImageGenResult>;
  uploadAsset(filePath: string,): Promise<UploadResult>;
  uploadVoiceNote(filePath: string,): Promise<UploadResult>;
  handleSend(text: string, attachments?: MessageAttachment[],): Promise<void>;
}

/**
 * `/image` submit flow: generate, then report the asset in-transcript.
 * @param host - the chat widget
 * @param prompt - the image prompt
 */
export async function generateImageFlow(
  host: FlowHost,
  prompt: string,
  options: ImageGenCommandOptions | undefined,
  onAssetsRefresh: () => void,
): Promise<void> {
  host.showTyping();
  try {
    const result = await host.generateImage(prompt, options,);
    host.hideTyping();
    if (!result.ok) {
      host.showError(result.error,);
      return;
    }

    // The server linked the output to the chat on persist — pull it into
    // the sidebar now so the asset is actually there, not just promised.
    onAssetsRefresh();
    const names = result.assets.map((a,) => a.filename).join(", ",);
    host.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: `Image ready: ${names || "(no assets returned)"} — Enter in the F2 assets sidebar attaches it.`,
    },);
  } catch (error) {
    host.hideTyping();
    host.showError(`Network error: ${asError(error,).message}`,);
  }
}

/**
 * `/gen [videoJobId]` — print active count, quota gauges and chat status,
 * plus one video job's status when an id is supplied.
 * @param host - the chat widget
 * @param jobId - optional video generation job id
 */
export async function generationStatusFlow(host: FlowHost, jobId: string,): Promise<void> {
  const lines: string[] = [];
  const active = await getOwnActiveCount(host.sessionToken,);
  const quota = await getQuotaState(host.sessionToken,);
  lines.push(
    active.ok
      ? `Active generations: ${active.data.count}`
      : `Active generations unavailable: ${active.error}`,
  );

  if (quota.ok) {
    const over = quota.data.resources.filter((r,) => r.overQuota);
    lines.push(
      `Quota resources: ${quota.data.resources.length}${over.length > 0 ? ` · ${over.length} over quota` : ""}`,
    );
  } else {
    lines.push(`Quota state unavailable: ${quota.error}`,);
  }

  if (host.chatId) {
    const status = await getGenerationStatus(host.chatId, host.sessionToken,);
    lines.push(
      status.ok
        ? `This chat: ${status.data.isActive ? `generating (${status.data.generation?.status ?? "active"})` : "idle"}`
        : `Chat status unavailable: ${status.error}`,
    );
  }

  if (jobId) {
    const video = await getVideoJobStatus(jobId, host.sessionToken,);
    lines.push(
      video.ok
        ? `Video job ${video.data.jobId}: ${video.data.status}${video.data.error ? ` (${video.data.error})` : ""}`
        : `Video job unavailable: ${video.error}`,
    );
  }

  host.addMessage({ id: crypto.randomUUID(), role: "system", content: lines.join("\n",), },);
}

/**
 * `/upload` submit flow: upload, link to the chat, report in-transcript.
 * @param host - the chat widget
 * @param filePath - local path to upload
 */
export async function uploadFlow(
  host: FlowHost,
  filePath: string,
  onAssetsRefresh: () => void,
  linkAsset?: (assetId: string,) => Promise<boolean>,
): Promise<void> {
  host.showTyping();
  try {
    const result = await host.uploadAsset(filePath,);
    host.hideTyping();
    if (!result.ok) {
      host.showError(result.error,);
      return;
    }

    // Uploads create unlinked assets, invisible to the chat-scoped
    // sidebar. Linking here keeps upload-to-attach one step; failures
    // surface inline and keep the unlinked id recoverable from the
    // transcript line.
    const linked = await linkUploadedAsset(linkAsset, result.assetId,);
    onAssetsRefresh();
    host.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: linked
        ? `Uploaded ${result.assetId} — Enter in the F2 sidebar attaches it to this chat.`
        : `Uploaded ${result.assetId} but linking to this chat failed — attach it from the Web UI.`,
    },);
  } catch (error) {
    host.hideTyping();
    host.showError(`Network error: ${asError(error,).message}`,);
  }
}

/**
 * `/voice-note <path>` submit flow: upload the audio file, then send it
 * as a mic message (web shape) through the normal send path.
 *
 * Transcription is deferred: no WAV transcode (web `blobToWav`) or ffmpeg
 * step runs in the TUI — the note sends as an attachment only.
 * @param host - the chat widget
 * @param filePath - local path to upload (path argument only, parity with `/upload`)
 */
export async function voiceNoteFlow(host: FlowHost, filePath: string,): Promise<void> {
  host.showTyping();
  try {
    const result = await host.uploadVoiceNote(filePath,);
    host.hideTyping();
    if (!result.ok) {
      host.showError(result.error,);
      return;
    }

    await host.handleSend("🎙", [{ assetId: result.assetId, label: "voice-note", order: 0, },],);
  } catch (error) {
    host.hideTyping();
    host.showError(`Network error: ${asError(error,).message}`,);
  }
}

/**
 * Link a freshly uploaded asset to the active chat.
 * @param host - the chat widget
 * @param assetId - the uploaded asset's id
 * @returns `true` when the link was created
 */
async function linkUploadedAsset(
  linkAsset: ((assetId: string,) => Promise<boolean>) | undefined,
  assetId: string,
): Promise<boolean> {
  // Absent when the widget is built bare (unit tests, or a host without
  // a sidebar) — the caller reports the id and skips the link step.
  if (linkAsset == null) { return false; }
  return linkAsset(assetId,);
}
