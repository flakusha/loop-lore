// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { HttpStatus, jsonError, } from "../http-utils";
import type { HandlerOpts, } from "./types";

import {
  filterMessagesBySpoilerScope,
  resolveSpoilerScope,
  type SpoilerScope,
  UNRESTRICTED_SPOILER_SCOPE,
} from "../../chat/spoiler-free";

/** Shared deps for the message read handlers (list/get + variants). */
export interface ReadHandlerDeps {
  database: HandlerOpts["database"];
  config: HandlerOpts["config"];
  regexTransforms: NonNullable<NonNullable<HandlerOpts["config"]["generation"]>["regexTransforms"]>;
}

/** Route ctx narrowed to what the read handlers consume. */
export interface ReadRouteCtx {
  params: unknown;
  query: unknown;
  body: unknown;
  request: Request;
}

/** Whether the caller opted into branch-scoped spoiler-free reads. */
export function requestSpoilerFree(query: unknown,): boolean {
  return (query as { spoilerFree?: boolean } | null | undefined)?.spoilerFree === true;
}

/** Spoiler scope for a read: unrestricted unless explicitly requested. */
export async function resolveReadSpoilerScope(
  database: ReadHandlerDeps["database"],
  chatId: string,
  spoilerFree: boolean,
): Promise<SpoilerScope> {
  return spoilerFree ? resolveSpoilerScope(database, chatId, { spoilerFree: true, },) : UNRESTRICTED_SPOILER_SCOPE;
}

/** Whether a single message id falls inside the spoiler scope. */
export function isMessageInScope(scope: SpoilerScope, id: string,): boolean {
  return filterMessagesBySpoilerScope([{ id, },], scope,).length > 0;
}

/** Indistinguishable 404 for out-of-scope (spoiler-hidden) messages. */
export function spoilerHiddenResponse(): Response {
  return jsonError({ message: "Message not found", status: HttpStatus.NotFound, },);
}
