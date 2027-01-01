// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * TUI command surface for asset reviews: `/asset-review <assetId>` reads the
 * review state, `/asset-review <assetId> <flag|approve|reject> [reason...]`
 * applies a moderation action through the content-api wrappers. The server
 * record is authoritative; permission failures surface from the response.
 */
import {
  approveAssetReview,
  type ContentResult,
  type ContentRow,
  flagAssetReview,
  getAssetReview,
  rejectAssetReview,
} from "../content-api";
import type { CommandDescriptor, } from "./api";
import type { ChatHost, } from "./types";

/** Client-only commands this module adds to the completion/help strip. */
export const ASSET_REVIEW_COMMANDS: CommandDescriptor[] = [
  { name: "asset-review", descriptionKey: "commands.assetReview", },
];

const USAGE = "Usage: /asset-review <assetId> [flag|approve|reject] [reason...]";

/** Print one system line in the transcript. */
function system(host: ChatHost, content: string,): void {
  host.addMessage({ id: crypto.randomUUID(), role: "system", content, },);
}

/** @param row - server row */
function field(row: ContentRow, ...keys: string[]): string {
  for (const key of keys) {
    const value: unknown = row[key];
    if (typeof value === "string" && value) { return value; }
  }

  return "";
}

/** Render the server-returned review record. */
function formatRecord(assetId: string, record: ContentRow,): string {
  const id = field(record, "asset_id",) || assetId;
  const state = field(record, "state",) || "unknown";
  const details: string[] = [];
  const reviewer = field(record, "reviewer_id",);
  if (reviewer) { details.push(`reviewer: ${reviewer}`,); }
  const reason = field(record, "reason",);
  if (reason) { details.push(`reason: ${reason}`,); }
  return details.length > 0
    ? `Asset review ${id}: ${state} (${details.join(", ",)})`
    : `Asset review ${id}: ${state}`;
}

/** Render one content-api result as a system line or error. */
function report(host: ChatHost, assetId: string, result: ContentResult<ContentRow>,): void {
  if (!result.ok) {
    host.showError(result.error,);
    return;
  }

  const record: ContentRow | null | undefined = result.data;
  if (record === null || record === undefined) {
    system(host, `No review record for ${assetId}.`,);
    return;
  }

  system(host, formatRecord(assetId, record,),);
}

/**
 * Dispatch the asset-review slash command. Returns false for unowned commands.
 * @param host - chat widget host
 * @param text - trimmed input starting with `/`
 */
export async function dispatchAssetReviewCommand(host: ChatHost, text: string,): Promise<boolean> {
  const [cmd, ...rest] = text.trim().split(/\s+/,);
  if (cmd !== "/asset-review") { return false; }

  const assetId = rest[0];
  if (!assetId) {
    host.showError(USAGE,);
    return true;
  }

  const action = rest[1];
  if (action === undefined) {
    report(host, assetId, await getAssetReview({ assetId, sessionToken: host.sessionToken, },),);
    return true;
  }

  if (action !== "flag" && action !== "approve" && action !== "reject") {
    host.showError(`Unknown action "${action}". ${USAGE}`,);
    return true;
  }

  const reason = rest.slice(2,).join(" ",).trim();
  if ((action === "flag" || action === "reject") && !reason) {
    host.showError(`Reason is required. Usage: /asset-review <assetId> ${action} <reason>`,);
    return true;
  }

  const options = { assetId, reason: reason || undefined, sessionToken: host.sessionToken, };
  let result: ContentResult<ContentRow>;
  if (action === "flag") {
    result = await flagAssetReview(options,);
  } else if (action === "approve") {
    result = await approveAssetReview(options,);
  } else {
    result = await rejectAssetReview(options,);
  }

  report(host, assetId, result,);
  return true;
}
