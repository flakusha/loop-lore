// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 290
/**
 * TUI dispatch for command actions returned by POST /messages. Web
 * `src/frontend/alpine/chat-actions/dispatch.ts` is the action-key checklist:
 * every key either runs here against an existing API route or produces an
 * explicit status line — never a silent drop.
 */
import { resolveApiBase, } from "../../utils/api-base";
import { API_BASE, fetchJson, loadMessages, } from "./api";
import { listParticipants, setImpersonation, } from "./group-commands";
import type { ChatHost, } from "./types";

/** One command action returned alongside a command response. */
export interface CommandAction {
  command?: string | null;
  action?: string | null;
  actionPayload?: Record<string, unknown> | null;
  systemMessage?: string | null;
}

/** Generation action → endpoint and human label. */
const GENERATION_TARGETS: Record<string, { endpoint: string; label: string }> = {
  "generate-sfx": { endpoint: "/api/v1/generation/audio", label: "Sound effect", },
  "generate-music": { endpoint: "/api/v1/generation/audio", label: "Music", },
  "generate-voice": { endpoint: "/api/v1/generation/audio", label: "Voice", },
  "generate-video": { endpoint: "/api/v1/generation/video", label: "Video", },
  "generate-image": { endpoint: "/api/v1/generation/image", label: "Image", },
  "imgedit": { endpoint: "/api/v1/image-edit/run", label: "Image edit", },
  "generate-caption": { endpoint: "/api/v1/generation/caption", label: "Caption", },
};

/** Web action keys handled by the web UI's preview/confirm/display surfaces. */
const WEB_UI_ONLY_ACTIONS: Record<string, true> = {
  "generate-emotion-avatars": true,
  "apply-entity": true,
  "add-entity": true,
  "clone-entity": true,
  "modify-entity": true,
  "import-entity": true,
  "duplicate-entity": true,
  "adapt-entity": true,
  "loc-update": true,
  "char-update": true,
  "item-update": true,
  "world-update": true,
  "world-delete": true,
  "item-transfer": true,
  "item-drop": true,
  "item-pickup": true,
  "create-entity-preview": true,
  "wizard-preview": true,
  "wizard-confirm": true,
  "wizard-cancel": true,
  "review-entity": true,
  "harness-open": true,
};

/** Payload fields forwarded verbatim to the generation route. */
const PASS_THROUGH = [
  "prompt",
  "assetIds",
  "text",
  "seconds",
  "seed",
  "provider",
  "workflow",
  "messageId",
  "negative_prompt",
  "width",
  "height",
  "frames",
  "template_id",
  "backend",
  "params",
  "bindActorAvatar",
  "fps",
  "steps",
  "cfg_scale",
  "sampler",
  "negativePrompt",
  "init_image",
  "init_image_asset_id",
  "init_image_strength",
] as const;

/**
 * Build the generation request body for one action.
 * @param action - the command action name
 * @param payload - the action payload from the command response
 * @param chatId - chat the generated asset is linked to
 * @returns the route body
 */
function actionBody(
  action: string,
  payload: Record<string, unknown>,
  chatId: string,
): Record<string, unknown> {
  const body: Record<string, unknown> = { chatId, };
  for (const key of PASS_THROUGH) {
    if (payload[key] !== undefined) { body[key] = payload[key]; }
  }

  // Image-edit carries prompt inside params; keep top-level prompt for guards.
  if (action === "imgedit" && !body.prompt) {
    const params = payload.params as Record<string, unknown> | undefined;
    if (typeof params?.prompt === "string") { body.prompt = params.prompt; }
  }

  if (typeof body.prompt !== "string" && typeof body.text === "string") { body.prompt = body.text; }
  if (action !== "generate-voice") { delete body.text; }
  // A voice action is always TTS: the route then prefers a TTS provider.
  if (action === "generate-voice") {
    body.subtype = "tts";
    // Voice uses `text` as prompt in web; keep prompt as the text.
    if (typeof payload.text === "string") { body.prompt = payload.text; }
  }

  return body;
}

/**
 * Surface a command action that has no TUI handler as an explicit status line.
 * @param host - chat host
 * @param name - action name
 * @param payload - action payload
 */
function reportUnsupportedAction(
  host: ChatHost,
  name: string,
  payload: Record<string, unknown> | null,
): void {
  const hint = payload && typeof payload.prompt === "string" && payload.prompt
    ? ` (${payload.prompt.slice(0, 60,)})`
    : "";

  const reason = WEB_UI_ONLY_ACTIONS[name]
    ? "requires the web UI's preview/confirmation flow"
    : "is not available in the TUI";

  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: `Action "${name}"${hint} ${reason}. Use the web UI.`,
  },);
}

/** POST one JSON action body and report the outcome in the transcript. */
async function postAction(
  host: ChatHost,
  path: string,
  body: Record<string, unknown>,
  label: string,
  successLine?: string,
): Promise<void> {
  const result = await fetchJson(`${resolveApiBase(API_BASE,)}${path}`, {
    method: "POST",
    auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
    body,
    handle401: false,
    timeout: host.sendTimeoutMs,
  },);

  if (!result.ok) {
    host.showError(`${label} failed: ${result.error.message}`,);
    return;
  }

  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: successLine ?? `${label} applied.`,
  },);
}

/**
 * Post a music link for `link-music` actions.
 * @param host - chat host
 * @param payload - action payload carrying `url`
 */
async function dispatchLinkMusic(host: ChatHost, payload: Record<string, unknown>,): Promise<void> {
  const chatId = host.chatId;
  const url = typeof payload.url === "string" ? payload.url : "";
  if (!chatId || !url) {
    host.showError("Music link action missing chat or URL.",);
    return;
  }

  const result = await fetchJson(
    `${resolveApiBase(API_BASE,)}/api/v1/chats/${encodeURIComponent(chatId,)}/music-links`,
    {
      method: "POST",
      auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
      body: { url, },
      handle401: false,
      timeout: host.sendTimeoutMs,
    },
  );

  if (!result.ok) {
    host.showError(`Music link failed: ${result.error.message}`,);
    return;
  }

  host.addMessage({ id: crypto.randomUUID(), role: "system", content: `Music link added: ${url}`, },);
}

/** Link an asset to an entity (`link-asset` from the web checklist). */
async function dispatchLinkAsset(host: ChatHost, payload: Record<string, unknown>,): Promise<void> {
  const assetId = typeof payload.assetId === "string" ? payload.assetId : "";
  const entityType = typeof payload.entityType === "string" ? payload.entityType : "";
  const entityId = typeof payload.entityId === "string" ? payload.entityId : "";
  if (!assetId || !entityType || !entityId) {
    host.showError("Link asset action missing assetId, entityType or entityId.",);
    return;
  }

  await postAction(
    host,
    `/api/v1/assets/${encodeURIComponent(assetId,)}/links`,
    { entityType, entityId, },
    "Asset link",
  );
}

/** Create a quest for the active chat's world (`create-quest`). */
async function dispatchCreateQuest(host: ChatHost, payload: Record<string, unknown>,): Promise<void> {
  const chatId = host.chatId;
  const description = typeof payload.description === "string" ? payload.description : "";
  if (!chatId || !description) {
    host.showError("Create quest action missing chat or description.",);
    return;
  }

  const chat = await fetchJson<{ world_id?: string }>(
    `${resolveApiBase(API_BASE,)}/api/v1/chats/${encodeURIComponent(chatId,)}`,
    { auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined, handle401: false, },
  );

  if (!chat.ok) {
    host.showError(`Quest failed: ${chat.error.message}`,);
    return;
  }

  const worldId = chat.data.world_id;
  if (!worldId) {
    host.showError("Quests require a chat with a world.",);
    return;
  }

  await postAction(
    host,
    `/api/v1/worlds/${encodeURIComponent(worldId,)}/quests`,
    { chatId, description, },
    "Quest creation",
    `Quest created: ${description}`,
  );
}

/** Switch active impersonation through the existing group-chat wrapper. */
async function dispatchImpersonate(
  host: ChatHost,
  name: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const chatId = host.chatId;
  if (!chatId) { return; }
  let actorId: string | null = typeof payload.actorId === "string" ? payload.actorId : null;
  if (name === "impersonate-select" && !actorId && typeof payload.name === "string") {
    const people = await listParticipants(chatId, host.sessionToken,);
    if (!people.ok) {
      host.showError(`Impersonation failed: ${people.error}`,);
      return;
    }

    actorId = people.data.find((person,) => person.display_name === payload.name)?.actor_id ?? null;
  }

  const result = await setImpersonation(chatId, actorId, host.sessionToken,);
  if (!result.ok) {
    host.showError(`Impersonation failed: ${result.error}`,);
    return;
  }

  host.addMessage({
    id: crypto.randomUUID(),
    role: "system",
    content: actorId ? `Impersonating ${actorId}.` : "Impersonation cleared.",
  },);
}

/**
 * Perform the generation or API call behind a command action.
 * @param host - chat host providing token, chat id and transcript sink
 * @param action - the action returned by the command response
 */
export async function dispatchCommandAction(host: ChatHost, action: CommandAction,): Promise<void> {
  const name = action.action ?? undefined;
  const chatId = host.chatId;
  if (!name || !chatId) { return; }

  // Battle payloads are rendered as transcript cards by send.ts
  // (rememberTerminalBattle); no second status line here.
  if (name.startsWith("battle-",)) { return; }
  const payload = action.actionPayload ?? {};
  if (name === "link-music") {
    await dispatchLinkMusic(host, payload,);
    return;
  }

  if (name === "link-asset") {
    await dispatchLinkAsset(host, payload,);
    return;
  }

  if (name === "create-quest") {
    await dispatchCreateQuest(host, payload,);
    return;
  }

  if (name === "impersonate-toggle" || name === "impersonate-select") {
    await dispatchImpersonate(host, name, payload,);
    return;
  }

  // Web-only display, preview and confirmation flows have no TUI equivalent;
  // report explicitly instead of silently dropping them.
  const target = GENERATION_TARGETS[name];
  if (!target) {
    reportUnsupportedAction(host, name, action.actionPayload ?? null,);
    return;
  }

  const result = await fetchJson<{ data?: { id?: string; jobId?: string } }>(
    `${resolveApiBase(API_BASE,)}${target.endpoint}`,
    {
      method: "POST",
      auth: host.sessionToken ? { sessionToken: host.sessionToken, } : undefined,
      body: actionBody(name, payload, chatId,),
      handle401: false,
      timeout: host.sendTimeoutMs,
    },
  );

  if (!result.ok) {
    host.showError(`${target.label} generation failed: ${result.error.message}`,);
    return;
  }

  const jobId = result.data.data?.jobId;
  if (jobId) {
    // The async route queues a job; status polling lives in the web UI.
    host.addMessage({
      id: crypto.randomUUID(),
      role: "system",
      content: `${target.label} job ${jobId} queued; follow it in the web UI.`,
    },);

    return;
  }

  await loadMessages(host,);
}

/**
 * Handle a command response from POST /messages.
 * @param host - chat host
 * @param action - the command response envelope
 * @returns true when the response was a command (no chat row to render)
 */
export async function handleCommandResponse(host: ChatHost, action: CommandAction,): Promise<boolean> {
  if (!action.command) { return false; }
  if (action.systemMessage) {
    host.addMessage({ id: crypto.randomUUID(), role: "system", content: action.systemMessage, },);
  }

  await dispatchCommandAction(host, action,);
  return true;
}
