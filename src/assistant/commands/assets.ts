// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /asset-list, /asset-preview, /asset-search — asset browsing and search.
 */

import { canAccessAsset, getAsset, getAssetLinks, listAssets, } from "../../assets/service";
import { AssetType, } from "../../db/enums-content";
import { requireWorldAccess, } from "../../routes/worlds/access";
import { searchAssets, } from "../../search";
import { quotaGate, } from "../quota/gate";
import { msg, sys, } from "./i18n/system-message";
import { type CommandResult, registerCommand, } from "./registry";

const VALID_KINDS: Record<string, true> = {
  [AssetType.Image]: true,
  [AssetType.Audio]: true,
  [AssetType.Video]: true,
  [AssetType.Memory]: true,
  [AssetType.Other]: true,
};

registerCommand("asset-list", async (args, ctx,): Promise<CommandResult> => {
  const kind = args[0]?.toLowerCase();
  if (kind && !(kind in VALID_KINDS)) {
    return sys("assistant.assets.invalidKind", { kinds: Object.values(AssetType,).join(", ",), },);
  }

  const db = ctx.db;
  if (!db) {
    return sys("assistant.assets.noDatabase",);
  }

  const worldId = ctx.activeChat?.worldId;
  if (worldId) {
    const denied = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
    if (denied) {
      return sys("assistant.assets.deniedList",);
    }
  }

  const { data, total, } = await listAssets(db, {
    actorId: ctx.userId ?? null,
    actorRole: ctx.userRole ?? null,
    pageSize: 50,
  },);

  const filtered = kind ? data.filter((a,) => a.asset_type === kind) : data;
  if (filtered.length === 0) {
    return sys("assistant.assets.none",);
  }

  const list = filtered.map((a,) =>
    msg("assistant.assets.row", { filename: a.filename, type: a.asset_type, id: a.id, },)
  );

  return sys("assistant.assets.list", { count: filtered.length, total, lines: list, }, {
    action: "asset-list",
    actionPayload: { assets: filtered, },
  },);
}, { requiredRole: "member", capabilities: ["read-asset", "cross-user",], },);

registerCommand("asset-preview", async (args, ctx,): Promise<CommandResult> => {
  const quota = quotaGate(ctx.userId ?? null, "asset-preview",);
  if (quota) { return quota; }

  const assetId = args[0];
  if (!assetId) {
    return sys("assistant.assets.previewUsage",);
  }

  const db = ctx.db;
  if (!db) {
    return sys("assistant.assets.noDatabase",);
  }

  const allowed = await canAccessAsset(db, assetId, ctx.userId ?? null, ctx.userRole ?? null,);
  if (!allowed) {
    return sys("assistant.assets.deniedPreview",);
  }

  const asset = await getAsset(db, assetId,);
  if (!asset) {
    return sys("assistant.assets.notFound", { assetId, },);
  }

  const links = await getAssetLinks(db, assetId,);
  const linkStr = links.map((l,) => `${l.entity_type}:${l.entity_id}${l.label ? ` (${l.label})` : ""}`).join(", ",);

  return sys("assistant.assets.preview", {
    lines: [
      msg("assistant.assets.assetLine", { filename: asset.filename, },),
      msg("assistant.assets.typeLine", { type: asset.asset_type, mime: asset.mime_type, },),
      msg("assistant.assets.sizeLine", { size: asset.size_bytes, },),
      ...(asset.alt_text ? [msg("assistant.assets.altLine", { alt: asset.alt_text, },),] : []),
      ...(linkStr ? [msg("assistant.assets.linksLine", { links: linkStr, },),] : []),
    ],
  }, { action: "asset-preview", actionPayload: { asset, links, }, },);
}, { requiredRole: "member", capabilities: ["read-asset", "cross-user",], },);

registerCommand("asset-search", async (args, ctx,): Promise<CommandResult> => {
  const quota = quotaGate(ctx.userId ?? null, "asset-search",);
  if (quota) { return quota; }

  const query = args.join(" ",).trim();
  if (!query) {
    return sys("assistant.assets.searchUsage",);
  }

  const db = ctx.db;
  if (!db) {
    return sys("assistant.assets.noDatabase",);
  }

  const worldId = ctx.activeChat?.worldId;
  if (worldId) {
    const denied = await requireWorldAccess(db, worldId, ctx.userId ?? null, ctx.userRole ?? null,);
    if (denied) {
      return sys("assistant.assets.deniedSearch",);
    }
  }

  const hits = await searchAssets(db, query, {
    userId: ctx.userId ?? "",
    userRole: ctx.userRole ?? null,
  },);

  if (hits.length === 0) {
    return sys("assistant.assets.noResults", { query, },);
  }

  const list = hits.map((h,) => {
    const p = h.payload as { assetId: string; filename: string; assetType: string };
    return msg("assistant.assets.row", { filename: p.filename, type: p.assetType, id: p.assetId, },);
  },);

  return sys("assistant.assets.results", { count: hits.length, lines: list, }, {
    action: "asset-search",
    actionPayload: { hits, },
  },);
}, { requiredRole: "member", capabilities: ["read-asset", "cross-user",], },);
