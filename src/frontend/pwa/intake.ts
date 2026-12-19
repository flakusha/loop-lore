// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * PWA shared-card/file intake (W16).
 *
 * Web Share Target links and file_handlers launches land on the characters
 * review screen first: the existing import modal is opened with the shared
 * URL or file names prefilled and nothing is imported until the user confirms
 * through the existing importer form.
 */
import { log as rootLog, } from "../alpine/logger";
import { feFetch, } from "../fe-fetch";

const log = rootLog.child({ module: "pwa-intake", },);
const IMPORT_MODAL_URL = "/partials/characters/import-modal";

export interface PendingFile {
  name: string;
  file: File;
}

export interface PendingShare {
  kind: "url";
  url: string;
  title?: string;
}

export type PendingIntake = { kind: "files"; files: PendingFile[] } | PendingShare;

export interface FileHandleLike {
  getFile(): Promise<File>;
}

export interface IntakeReview {
  heading: string;
  rows: string[];
}

export interface IntakeModalDeps {
  document?: Document;
  loadModal?: () => Promise<string | null>;
  initTree?: (root: HTMLElement,) => void;
  openModal?: (id: string,) => void;
  assignFiles?: (input: HTMLInputElement, files: File[],) => void;
}

interface LaunchParamsLike {
  files?: FileHandleLike[];
}

interface LaunchQueueLike {
  setConsumer(consumer: (params: LaunchParamsLike,) => void,): void;
}

/**
 * Parse a Web Share Target query string. Only http(s) URLs are accepted by
 * the existing URL importer; other shared text stays untouched.
 * @param search - the view URL's query string
 * @returns the pending shared URL, or null when this is not a share intake
 */
export function parseShareIntake(search: string,): PendingShare | null {
  const params = new URLSearchParams(search,);
  if (params.get("pwa",) !== "share") { return null; }
  const url = (params.get("url",) ?? "").trim();
  const text = (params.get("text",) ?? "").trim();
  const candidate = url || firstUrl(text,);
  if (!candidate || !/^https?:\/\//i.test(candidate,)) { return null; }
  const title = (params.get("title",) ?? "").trim() || undefined;
  return { kind: "url", url: candidate, ...(title ? { title, } : {}), };
}

/**
 * @param text - shared text that may contain a URL
 * @returns the first http(s) URL in the text, or empty
 */
function firstUrl(text: string,): string {
  const match = /https?:\/\/[^\s]+/i.exec(text,);
  return match?.[0] ?? "";
}

/**
 * Resolve launchQueue file handles to files; a failed handle is skipped
 * rather than blocking the review of its siblings.
 * @param handles - file handles from the launch params
 * @returns the resolved files with their names
 */
export async function fileHandlesToFiles(handles: FileHandleLike[],): Promise<PendingFile[]> {
  const results = await Promise.allSettled(Array.from(handles, (handle,) => handle.getFile(),),);
  const files: PendingFile[] = [];
  for (const result of results) {
    if (result.status !== "fulfilled") { continue; }
    files.push({ name: result.value.name, file: result.value, },);
  }

  return files;
}

/**
 * @param pending - the proposed intake
 * @returns heading and rows for the review screen
 */
export function reviewFor(pending: PendingIntake,): IntakeReview {
  if (pending.kind === "url") {
    return {
      heading: "Import shared link?",
      rows: [
        ...(pending.title ? [`Title: ${pending.title}`,] : []),
        `URL: ${pending.url}`,
        "Nothing is imported until you confirm.",
      ],
    };
  }

  return {
    heading: pending.files.length === 1 ? "Import this file?" : "Import these files?",
    rows: [
      ...Array.from(pending.files, (pendingFile,) => `File: ${pendingFile.name}`,),
      "Nothing is imported until you confirm.",
    ],
  };
}

/** Default loader for the existing import modal partial. */
async function loadImportModal(): Promise<string | null> {
  const response = await feFetch(IMPORT_MODAL_URL, { headers: { "HX-Request": "true", }, allowNon2xx: true, },);
  return response.ok ? response.text() : null;
}

/** Default file-input assignment through the browser's DataTransfer. */
function assignInputFiles(input: HTMLInputElement, files: File[],): void {
  const transfer = new DataTransfer();
  for (const file of files) { transfer.items.add(file,); }
  input.files = transfer.files;
  input.dispatchEvent(new Event("change", { bubbles: true, },),);
}

/**
 * Initialize the lazily mounted partial for both htmx and Alpine.
 * @param root - the modal container holding the newly injected partial
 * @param deps - optional DOM/browser overrides
 */
function initMountedModal(
  root: HTMLElement,
  deps: IntakeModalDeps,
): void {
  if (deps.initTree) {
    deps.initTree(root,);
    return;
  }

  if (typeof globalThis.htmx?.process === "function") { globalThis.htmx.process(root,); }
  if (typeof globalThis.Alpine?.initTree === "function") { globalThis.Alpine.initTree(root,); }
}

/**
 * Apply the review card and prefill to an already-mounted import modal.
 * This never submits the form; the existing Import button is the confirm.
 * @param modal - the import modal element
 * @param pending - the proposed intake
 * @param deps - optional DOM/browser overrides
 * @returns the review element, or null when the modal has no body
 */
export function applyIntakeReview(
  modal: Element,
  pending: PendingIntake,
  deps: IntakeModalDeps = {},
): HTMLElement | null {
  const doc = modal.ownerDocument;
  const body = modal.querySelector(".modal-body",);
  if (!doc || !body) { return null; }

  modal.querySelector('[data-testid="pwa-intake-review"]',)?.remove();
  const card = doc.createElement("div",);
  card.className = "pwa-intake-review";
  card.setAttribute("data-testid", "pwa-intake-review",);
  const review = reviewFor(pending,);
  const heading = doc.createElement("div",);
  heading.className = "pwa-intake-heading";
  heading.textContent = review.heading;
  card.append(heading,);
  for (const row of review.rows) {
    const rowEl = doc.createElement("div",);
    rowEl.className = "pwa-intake-row";
    rowEl.textContent = row;
    card.append(rowEl,);
  }

  body.insertBefore(card, body.firstChild,);

  if (pending.kind === "files") {
    const input = modal.querySelector<HTMLInputElement>("#import-file-input",);
    if (input) {
      const assign = deps.assignFiles ?? assignInputFiles;
      assign(input, Array.from(pending.files, (pendingFile,) => pendingFile.file,),);
    }
  } else {
    const urlInput = modal.querySelector<HTMLInputElement>('input[name="url"]',);
    if (urlInput) { urlInput.value = pending.url; }
  }

  return card;
}

/**
 * Open the existing import modal and show the intake review/prefill.
 * @param pending - the proposed intake
 * @param deps - optional DOM/browser overrides
 * @returns the review element, or null when the modal cannot be opened
 */
export async function showIntakeReview(
  pending: PendingIntake,
  deps: IntakeModalDeps = {},
): Promise<HTMLElement | null> {
  const doc = deps.document ?? (typeof document === "undefined" ? undefined : document);
  if (!doc) { return null; }

  let modal = doc.querySelector("#import-modal",);
  if (!modal) {
    const container = doc.querySelector<HTMLElement>("#modal-container",);
    const html = await (deps.loadModal ?? loadImportModal)();
    if (!container || !html) { return null; }
    // eslint-disable-next-line no-restricted-syntax -- allowlisted static partial (partials/characters/import-modal); no user input in the serving path
    container.innerHTML = html;
    initMountedModal(container, deps,);
    modal = doc.querySelector("#import-modal",);
  }

  if (!modal) { return null; }
  if (deps.openModal) {
    deps.openModal("import-modal",);
  } else if (typeof globalThis.openModal === "function") {
    globalThis.openModal("import-modal",);
  }

  return applyIntakeReview(modal, pending, deps,);
}

/**
 * Process launchQueue file handles into a review screen.
 * @param params - launchQueue consumer params
 * @param deps - optional DOM/browser overrides
 * @returns the review element, or null when there are no readable files
 */
export async function handleLaunchFiles(
  params: LaunchParamsLike,
  deps: IntakeModalDeps = {},
): Promise<HTMLElement | null> {
  const handles = Array.isArray(params.files,) ? params.files : [];
  if (handles.length === 0) { return null; }
  const files = await fileHandlesToFiles(handles,);
  if (files.length === 0) { return null; }
  return showIntakeReview({ kind: "files", files, }, deps,);
}

/**
 * @param value - candidate launchQueue object
 * @returns true when the value exposes setConsumer
 */
function isLaunchQueue(value: unknown,): value is LaunchQueueLike {
  return !!value && typeof value === "object" && "setConsumer" in value &&
    typeof value.setConsumer === "function";
}

/**
 * Bind file_handlers launches to the review screen when the browser exposes
 * launchQueue. Unsupported browsers are a no-op.
 * @param target - global object that may expose launchQueue
 * @param deps - optional DOM/browser overrides
 */
export function initFileHandlerIntake(
  target: object = globalThis,
  deps: IntakeModalDeps = {},
): void {
  if (!("launchQueue" in target)) { return; }
  const queue = target.launchQueue;
  if (!isLaunchQueue(queue,)) { return; }
  queue.setConsumer((params,) => {
    void handleLaunchFiles(params, deps,).catch((error: unknown,) => {
      log.warn("PWA file intake failed", {
        error: error instanceof Error ? error.message : String(error,),
      },);
    },);
  },);
}

/**
 * @param search - query string to inspect, defaults to the current location
 * @param deps - optional DOM/browser overrides
 * @returns the review element, or null when the URL is not a share intake
 */
async function runShareIntake(
  search = typeof location === "undefined" ? "" : location.search,
  deps: IntakeModalDeps = {},
): Promise<HTMLElement | null> {
  const pending = parseShareIntake(search,);
  if (!pending) { return null; }
  return showIntakeReview(pending, deps,);
}

/**
 * Wire both PWA intake entry points (called from register.ts).
 * @param deps - optional DOM/browser overrides
 */
export function initPwaIntake(deps: IntakeModalDeps = {},): void {
  initFileHandlerIntake(globalThis, deps,);
  void runShareIntake(undefined, deps,).catch((error: unknown,) => {
    log.warn("PWA share intake failed", {
      error: error instanceof Error ? error.message : String(error,),
    },);
  },);
}
