// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import fs from "node:fs";
import path from "node:path";

import { assertNoCredentialMaterial, } from "../integrations/harness/admin-settings-validation";
import { getLogger, } from "../logger";
import { toPrincipalKind, } from "../middleware/principal-kind";
import { jsonParseOr, safeJsonParse, } from "../utils";

export interface WorkPrincipal {
  userId: string | null;
  kind: string;
  isAdmin?: boolean;
  targetUserId?: string | null;
}

export interface WorkCredentials {
  gpgKeyId?: string;
  passphraseRef?: string;
  authorName: string;
  authorEmail: string;
  coAuthors: { name: string; email: string }[];
}

export interface ResolveWorkCredentialsOptions {
  cwd?: string;
  credsDir?: string;
  configPath?: string;
  config?: unknown;
  targetUserId?: string;
  warn?: (message: string,) => void;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CREDENTIAL_VALUE =
  /(?:^|\s)(?:Bearer\s+\S|sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{20,}|github_pat_|xox[baprs]-|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i;

const ALLOWED_KEYS: Record<string, true> = {
  gpgKeyId: true,
  passphraseRef: true,
  authorName: true,
  authorEmail: true,
  coAuthors: true,
};

function warnDefault(message: string,): void {
  try {
    getLogger().child({ module: "harness/work-credentials", },).warn(message,);
  } catch {
    // No logger (early boot, tests) - the warning is best-effort.
  }
}

function declaredString(config: unknown, ...keys: string[]): string | null {
  let cur: unknown = config;
  for (const key of keys) {
    if (typeof cur !== "object" || cur === null) { return null; }
    cur = (cur as Record<string, unknown>)[key];
  }

  return typeof cur === "string" && cur.trim() !== "" ? cur.trim() : null;
}

function declaredCredsPath(config: unknown,): string | null {
  const candidates: string[][] = [
    ["workCredentials", "path",],
    ["workCredentials", "credsPath",],
    ["workCredentials", "credentialsFile",],
    ["credentials", "path",],
    ["credentials", "credsPath",],
    ["credentials", "credentialsFile",],
    ["credentialsFile",],
    ["harness", "workCredentials", "path",],
    ["harness", "workCredentials", "credentialsFile",],
  ];

  for (const keys of candidates) {
    const v = declaredString(config, ...keys,);
    if (v !== null) { return v; }
  }

  return null;
}

function declaredCredsDir(config: unknown,): string | null {
  const candidates: string[][] = [
    ["workCredentials", "credsDir",],
    ["workCredentials", "credentialsDir",],
    ["credentials", "credsDir",],
    ["credentials", "credentialsDir",],
    ["credentialsDir",],
    ["harness", "workCredentials", "credsDir",],
    ["harness", "workCredentials", "credentialsDir",],
  ];

  for (const keys of candidates) {
    const v = declaredString(config, ...keys,);
    if (v !== null) { return v; }
  }

  return null;
}

function loadConfigObject(options: ResolveWorkCredentialsOptions,): unknown {
  if (options.config !== undefined) { return options.config; }
  if (!options.configPath) { return null; }
  try {
    const { loadConfig, } = require("../config/load",);
    return loadConfig(path.dirname(options.configPath,),);
  } catch {
    try {
      return jsonParseOr<unknown>(require("node:fs",).readFileSync(options.configPath, "utf8",), null,);
    } catch {
      return null;
    }
  }
}

function validateCreds(raw: unknown, source: string,): WorkCredentials {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw,)) {
    throw new Error(`work credentials: ${source} must contain a JSON object`,);
  }

  const obj = raw as Record<string, unknown>;

  for (const key of Object.keys(obj,)) {
    if (!(key in ALLOWED_KEYS)) {
      if (/credential|secret|password|passwd|token|api[-_]?key|authorization|bearer|auth/i.test(key,)) {
        throw new Error(`work credentials: credential material in field "${key}"`,);
      }
    }
  }

  const authorName = obj.authorName;
  if (typeof authorName !== "string" || authorName.trim() === "") {
    throw new Error("work credentials: authorName is required",);
  }

  const authorEmail = obj.authorEmail;
  if (typeof authorEmail !== "string" || !EMAIL_RE.test(authorEmail,)) {
    throw new Error("work credentials: authorEmail is required and must be a valid email",);
  }

  const gpgKeyId = obj.gpgKeyId;
  if (gpgKeyId !== undefined && typeof gpgKeyId !== "string") {
    throw new Error("work credentials: gpgKeyId must be a string",);
  }

  const passphraseRef = obj.passphraseRef;
  if (passphraseRef !== undefined && typeof passphraseRef !== "string") {
    throw new Error("work credentials: passphraseRef must be a string",);
  }

  for (const v of [gpgKeyId, passphraseRef, authorName, authorEmail,]) {
    if (typeof v === "string" && CREDENTIAL_VALUE.test(v,)) {
      throw new Error("work credentials: credential material detected in value",);
    }
  }

  const coAuthorsRaw = obj.coAuthors;
  const coAuthors: { name: string; email: string }[] = [];
  if (coAuthorsRaw !== undefined) {
    if (!Array.isArray(coAuthorsRaw,)) {
      throw new Error("work credentials: coAuthors must be an array",);
    }

    for (const entry of coAuthorsRaw) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry,)) {
        throw new Error("work credentials: coAuthor entry must be an object",);
      }

      const e = entry as Record<string, unknown>;
      if (typeof e.name !== "string" || e.name.trim() === "") {
        throw new Error("work credentials: coAuthor name is required",);
      }

      if (typeof e.email !== "string" || !EMAIL_RE.test(e.email,)) {
        throw new Error("work credentials: coAuthor email is required and must be valid",);
      }

      coAuthors.push({ name: e.name, email: e.email, },);
    }
  }

  const safeCopy: Record<string, unknown> = {};
  if (obj.authorName !== undefined) { safeCopy["personName"] = obj.authorName; }
  if (obj.authorEmail !== undefined) { safeCopy["personEmail"] = obj.authorEmail; }
  if (obj.coAuthors !== undefined) { safeCopy["collaborators"] = obj.coAuthors; }
  assertNoCredentialMaterial(safeCopy,);

  return {
    gpgKeyId: gpgKeyId as string | undefined,
    passphraseRef: passphraseRef as string | undefined,
    authorName,
    authorEmail,
    coAuthors,
  };
}

function readCredsFile(filePath: string, warn: (m: string,) => void,): WorkCredentials | null {
  const fsMod = require("node:fs",);
  if (!fsMod.existsSync(filePath,)) { return null; }
  let stat: fs.Stats;
  try {
    stat = fsMod.statSync(filePath,);
  } catch {
    return null;
  }

  const mode = stat.mode & 0o777;
  if (mode !== 0o600) {
    warn(`work credentials: ${filePath} has mode ${mode.toString(8,)}; expected 0600`,);
  }

  const parsed = safeJsonParse<unknown>(fsMod.readFileSync(filePath, "utf8",),);
  if (!parsed.ok) {
    throw new Error(`work credentials: ${filePath} is not valid JSON`,);
  }

  return validateCreds(parsed.value, filePath,);
}

export async function resolveWorkCredentials(
  principal: WorkPrincipal,
  options: ResolveWorkCredentialsOptions = {},
): Promise<WorkCredentials | null> {
  if (toPrincipalKind(principal.kind,) === null) {
    return null;
  }

  const warn = options.warn ?? warnDefault;
  const cwd = options.cwd ?? process.cwd();
  const config = loadConfigObject(options,);
  const targetUserId = options.targetUserId ?? principal.targetUserId ?? principal.userId;

  if (
    targetUserId !== null &&
    targetUserId !== principal.userId &&
    principal.isAdmin !== true
  ) {
    return null;
  }

  const credsDir = options.credsDir ??
    declaredCredsDir(config,) ??
    path.join(cwd, ".loop-lore", "creds",);

  if (targetUserId !== null && targetUserId !== "") {
    const userFile = path.join(credsDir, `${targetUserId}.json`,);
    const found = readCredsFile(userFile, warn,);
    if (found !== null) { return found; }
  }

  const declared = declaredCredsPath(config,);
  if (declared !== null) {
    const resolved = path.isAbsolute(declared,)
      ? declared
      : path.join(cwd, declared,);

    const found = readCredsFile(resolved, warn,);
    if (found !== null) { return found; }
  }

  return null;
}
