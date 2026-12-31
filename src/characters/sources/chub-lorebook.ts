// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

//
// src/characters/sources/chub-lorebook.ts
//
// Chub lorebook mapping: remoteId validation, search-result mapping,
// and downloaded-payload normalisation to LorebookData. Extracted
// verbatim from chub.ts; ChubSource delegates to these functions.

import { asNumber, asRecord, asString, } from "../../utils";
import type { LorebookData, LorebookEntry, } from "../spec";
import { httpError, } from "./http";
import type { SourceCharacter, } from "./types";

export const LOREBOOK_API_BASE = "https://api.chub.ai/api/lorebooks";
const LOREBOOK_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

export function assertValidLorebookRemoteId(remoteId: string,): string[] {
  const segments = remoteId.split("/",);
  const valid = segments.length === 2 &&
    segments.every((segment,) => LOREBOOK_SEGMENT_RE.test(segment,) && segment !== "." && segment !== "..");

  if (!valid) {
    throw httpError(`invalid chub lorebook remoteId: ${remoteId}`, 400, undefined,);
  }

  return segments;
}

function stringList(value: unknown,): string[] {
  if (Array.isArray(value,)) { return value.filter((item,): item is string => typeof item === "string"); }
  return typeof value === "string" && value ? [value,] : [];
}

function lorebookRemoteIdOf(node: Record<string, unknown>,): string | undefined {
  const raw = asString(node.fullpath,) ?? asString(node.path,) ?? asString(node.fullPath,);
  if (raw === undefined) { return undefined; }
  let segments = raw.replace(/^\/+/, "",).replace(/\/+$/, "",).split("/",).filter(Boolean,);
  if (segments[0] === "lorebooks") { segments = segments.slice(1,); }
  else if (segments[1] === "lorebooks") { segments = [segments[0]!, ...segments.slice(2,),]; }

  if (segments.length !== 2) { return undefined; }
  if (!segments.every((s,) => LOREBOOK_SEGMENT_RE.test(s,) && s !== "." && s !== "..")) { return undefined; }
  return segments.join("/",);
}

export function toSourceLorebook(node: Record<string, unknown>,): SourceCharacter | undefined {
  const remoteId = lorebookRemoteIdOf(node,);
  if (remoteId === undefined) { return undefined; }
  const creatorRecord = asRecord(node.creator,);
  const tags = Array.isArray(node.topics,)
    ? node.topics.filter((tag,): tag is string => typeof tag === "string")
    : stringList(node.tags,);

  return {
    provider: "chub",
    remoteId,
    name: asString(node.name,) ?? remoteId.split("/",).pop() ?? remoteId,
    creator: asString(creatorRecord?.name,) ?? asString(node.creator,) ?? asString(node.username,) ??
      remoteId.split("/",)[0],
    description: asString(node.description,)?.slice(0, 500,),
    tags,
    nsfw: !!node.nsfw,
  };
}

function toLorebookEntry(raw: unknown, idx: number,): LorebookEntry | undefined {
  const record = asRecord(raw,);
  if (record === undefined) { return undefined; }
  const comment = asString(record.comment,);
  const extensions = asRecord(record.extensions,);
  const keyGroupsRaw = record.key_groups ?? record.secondary_keys;
  const keyGroups = Array.isArray(keyGroupsRaw,) && keyGroupsRaw.every((g,) => Array.isArray(g,))
    ? keyGroupsRaw.map((g,) => stringList(g,))
    : undefined;

  const caseSensitive = record.caseSensitive ?? record.case_sensitive;
  return {
    keys: stringList(record.key ?? record.keys,),
    content: asString(record.content,) ?? "",
    ...(comment === undefined ? {} : { comment, }),
    name: asString(record.name,) ?? comment ?? "",
    enabled: record.enabled === undefined ? true : !!record.enabled,
    selective: !!record.selective,
    constant: !!record.constant,
    case_sensitive: !!caseSensitive,
    insertion_order: asNumber(record.insertion_order,) ?? asNumber(record.order,) ?? idx,
    priority: asNumber(record.priority,) ?? 10,
    id: asNumber(record.id,) ?? idx,
    position: record.position === 0 || record.position === "before_char" ? "before_char" : "after_char",
    use_regex: !!extensions?.use_regex,
    ...(keyGroups === undefined ? {} : { key_groups: keyGroups, }),
  };
}

export function toLorebookData(payload: unknown,): LorebookData {
  let root = asRecord(payload,);
  const wrapped = root === undefined ? undefined : asRecord(root.data,);
  if (root?.entries === undefined && wrapped !== undefined) { root = wrapped; }
  const rawEntries = root?.entries;
  let list: unknown[];
  if (Array.isArray(rawEntries,)) {
    list = rawEntries;
  } else if (rawEntries !== null && typeof rawEntries === "object") {
    list = Object.keys(rawEntries,).sort((a, b,) => (Number(a,) - Number(b,)) || a.localeCompare(b,))
      .map((key,) => (rawEntries as Record<string, unknown>)[key]);
  } else {
    throw httpError("unexpected chub lorebook response shape", 502, undefined,);
  }

  const entries = list.flatMap((raw, idx,) => {
    const entry = toLorebookEntry(raw, idx,);
    return entry === undefined ? [] : [entry,];
  },);

  const name = asString(root?.name,);
  const description = asString(root?.description,);
  return {
    ...(name === undefined ? {} : { name, }),
    ...(description === undefined ? {} : { description, }),
    entries,
  };
}
