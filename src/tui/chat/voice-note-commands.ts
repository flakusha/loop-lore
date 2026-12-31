// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for chat voice notes: `/voice-note <path>` uploads a
 * local audio file to POST /api/v1/chats/:id/voice-notes (audio-mime-gated,
 * returns the stored asset id), and `/transcribe <path>` posts a local WAV
 * to .../voice-notes/transcribe and prints the transcript. File-based only —
 * live microphone capture is terminal-specific and stays out of scope.
 */
import { safeFetch as _realFetch, } from "../../utils";
import { API_BASE, type CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const VOICE_NOTE_COMMANDS: CommandDescriptor[] = [
  { name: "voice-note", descriptionKey: "commands.voice-note", },
  { name: "transcribe", descriptionKey: "commands.transcribe", },
];

/** Result of one voice-note API call. */
export type VoiceNoteResult<T,> = { ok: true; data: T } | { ok: false; error: string };

let _fetch = _realFetch;

/** Swap the HTTP client (tests only) — mirrors `chat/api.ts setFetch`. */
export function setFetch(fn: typeof _realFetch,): void {
  _fetch = fn;
}

/** Extension → audio mime the voice routes allowlist (server re-checks). */
const AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".oga": "audio/ogg",
  ".ogg": "audio/ogg",
  ".webm": "audio/webm",
  ".mp4": "audio/mp4",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
};

/** Read a local audio path into a typed `File`, or the error line to render. */
async function readAudioFile(
  filePath: string,
): Promise<{ ok: true; file: File } | { ok: false; error: string }> {
  const slash = filePath.lastIndexOf("/",);
  const name = slash >= 0 ? filePath.slice(slash + 1,) : filePath;
  const dot = name.lastIndexOf(".",);
  const mime = dot >= 0 ? AUDIO_MIME_BY_EXT[name.slice(dot,).toLowerCase()] : undefined;
  if (!mime) {
    return {
      ok: false,
      error: `Unsupported audio type for ${name} (use .ogg/.webm/.mp4/.m4a/.mp3/.wav)`,
    };
  }

  try {
    const buf = await Bun.file(filePath,).arrayBuffer();
    return { ok: true, file: new File([buf,], name, { type: mime, },), };
  } catch (error) {
    return {
      ok: false,
      error: `Cannot read ${filePath}: ${error instanceof Error ? error.message : String(error,)}`,
    };
  }
}

/** One authenticated multipart POST carrying a single `file` field. */
async function postFile<T,>(
  path: string,
  file: File,
  sessionToken: string | undefined,
): Promise<VoiceNoteResult<T>> {
  try {
    const form = new FormData();
    form.append("file", file,);
    const result = await _fetch<unknown>(`${API_BASE}${path}`, {
      method: "POST",
      auth: sessionToken ? { sessionToken, } : undefined,
      body: form,
      handle401: false,
    },);

    if (!result.ok) {
      return {
        ok: false,
        error: result.status !== undefined
          ? `HTTP ${result.status}`
          : result.error.message,
      };
    }

    const data = result.data;
    if (data !== null && typeof data === "object" && !Array.isArray(data,) && "data" in data) {
      return { ok: true, data: data.data as T, };
    }

    return { ok: true, data: data as T, };
  } catch (error: unknown) {
    return { ok: false, error: error instanceof Error ? error.message : String(error,), };
  }
}

/** Upload a local audio file as a chat voice note; resolves to the asset id. */
export async function uploadVoiceNote(
  chatId: string,
  filePath: string,
  sessionToken: string | undefined,
): Promise<VoiceNoteResult<string>> {
  const read = await readAudioFile(filePath,);
  if (!read.ok) { return read; }

  const result = await postFile<{ id?: string }>(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/voice-notes`,
    read.file,
    sessionToken,
  );

  if (!result.ok) { return result; }

  return result.data.id
    ? { ok: true, data: result.data.id, }
    : { ok: false, error: "Upload succeeded but returned no asset id", };
}

/** Transcribe a local WAV file; resolves to the transcript text. */
export async function transcribeFile(
  chatId: string,
  filePath: string,
  sessionToken: string | undefined,
): Promise<VoiceNoteResult<string>> {
  const read = await readAudioFile(filePath,);
  if (!read.ok) { return read; }
  if (read.file.type !== "audio/wav") {
    return { ok: false, error: "Transcription needs a WAV file (.wav)", };
  }

  const result = await postFile<{ transcript?: string }>(
    `/api/v1/chats/${encodeURIComponent(chatId,)}/voice-notes/transcribe`,
    read.file,
    sessionToken,
  );

  if (!result.ok) { return result; }

  return result.data.transcript !== undefined
    ? { ok: true, data: result.data.transcript, }
    : { ok: false, error: "Transcription returned no transcript", };
}

/** Print one system line in the transcript. */
function status(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/**
 * Dispatch voice-note slash commands. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchVoiceNoteCommand(
  host: ChatHost,
  text: string,
): Promise<boolean> {
  const [cmd, ...rest] = text.split(/\s+/,);
  if (cmd !== "/voice-note" && cmd !== "/transcribe") { return false; }

  const chatId = host.chatId;
  if (!chatId) {
    host.showError("Open a chat first, then attach or transcribe a voice note.",);
    return true;
  }

  const filePath = rest.join(" ",).trim();
  if (!filePath) {
    host.showError(
      cmd === "/voice-note"
        ? "Usage: /voice-note <path> — upload a local audio file as a voice note"
        : "Usage: /transcribe <path> — transcribe a local WAV file",
    );

    return true;
  }

  if (cmd === "/voice-note") {
    const result = await uploadVoiceNote(chatId, filePath, host.sessionToken,);
    if (!result.ok) {
      host.showError(`Voice note upload failed: ${result.error}`,);
      return true;
    }

    status(host, `Voice note uploaded (asset ${result.data}).`,);
    return true;
  }

  const result = await transcribeFile(chatId, filePath, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Transcription failed: ${result.error}`,);
    return true;
  }

  status(host, result.data,);
  return true;
}
