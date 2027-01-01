// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 280

/**
 * Remote-media config (env-gated; Phase-0 spikes + Phase-1 TURN/integration knobs).
 *
 * Deliberately NOT the `remoteMedia.*` schema section: no config class, no
 * route wiring. Following the telemetry-config convention, invalid values
 * fail closed (`enabled=false`) and are reported in `issues` instead of
 * throwing at boot. `issues` never contains secret values.
 */
export type RemoteMediaProvider = "none" | "mesh" | "livekit";
export type RemoteMediaTurnMode = "static" | "ephemeral-coturn";
export type RemoteMediaRecording = "off" | "consented";

export interface RemoteMediaConfig {
  enabled: boolean;
  provider: RemoteMediaProvider;
  turnUrls: string[];
  /** From env only; never log — use {@link redactedRemoteMediaConfig}. */
  turnUsername?: string;
  /** From env only; never log — use {@link redactedRemoteMediaConfig}. */
  turnCredential?: string;
  turnMode: RemoteMediaTurnMode;
  /** Ephemeral-turn HMAC secret, from env only; never log. */
  turnSecret?: string;
  turnTtlSec: number;
  maxParticipants: number;
  recording: RemoteMediaRecording;
  consentAllParty: boolean;
  mediamtxWhipBase?: string;
  mediamtxWhepBase?: string;
  federationAllowRemotePublishers: boolean;
  /** Validation problems (secret-free); non-empty implies `enabled=false`. */
  issues: string[];
}

export interface IceServer {
  urls: string[];
  username?: string;
  credential?: string;
}

const DEFAULT_MAX_PARTICIPANTS = 8;
const MIN_MAX_PARTICIPANTS = 2;
const MAX_MAX_PARTICIPANTS = 100;
const DEFAULT_STUN_URL = "stun:stun.cloudflare.com:3478";
const DEFAULT_TURN_TTL_SEC = 3600;
const MIN_TURN_TTL_SEC = 60;
const MAX_TURN_TTL_SEC = 172800;
const TURN_URL_RE = /^(stuns?|turns?):/i;

export const remoteMediaEnvKeys = {
  enabled: "REMOTE_MEDIA_ENABLED",
  provider: "REMOTE_MEDIA_PROVIDER",
  turnUrls: "REMOTE_MEDIA_TURN_URLS",
  turnUsername: "REMOTE_MEDIA_TURN_USERNAME",
  turnCredential: "REMOTE_MEDIA_TURN_CREDENTIAL",
  turnMode: "REMOTE_MEDIA_TURN_MODE",
  turnSecret: "REMOTE_MEDIA_TURN_SECRET",
  turnTtlSec: "REMOTE_MEDIA_TURN_TTL_SEC",
  maxParticipants: "REMOTE_MEDIA_MAX_PARTICIPANTS",
  recording: "REMOTE_MEDIA_RECORDING",
  consentAllParty: "REMOTE_MEDIA_CONSENT_REQUIRE_ALL_PARTY",
  mediamtxWhipBase: "REMOTE_MEDIA_MEDIAMTX_WHIP_BASE",
  mediamtxWhepBase: "REMOTE_MEDIA_MEDIAMTX_WHEP_BASE",
  federationAllowRemotePublishers: "REMOTE_MEDIA_FEDERATION_ALLOW_REMOTE_PUBLISHERS",
} as const;

function parseBoolFlag(
  raw: string | undefined,
  defaultValue: boolean,
  key: string,
  issues: string[],
): boolean {
  const value = raw?.trim().toLowerCase();
  if (value === undefined || value === "") { return defaultValue; }
  if (value === "1" || value === "true") { return true; }
  if (value === "0" || value === "false") { return false; }
  issues.push(`${key} must be 1/true or 0/false`,);
  return defaultValue;
}

function parseMediamtxBase(
  raw: string | undefined,
  key: string,
  issues: string[],
): string | undefined {
  const value = raw?.trim();
  if (value === undefined || value === "") { return undefined; }
  let url: URL;
  try {
    url = new URL(value,);
  } catch {
    issues.push(`${key} must be a valid http(s) URL`,);
    return undefined;
  }

  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    issues.push(`${key} must be an http(s) URL without credentials, query, or fragment`,);
    return undefined;
  }

  return value;
}

/**
 * Parse remote-media config from an explicit env map (parallel-safe: never
 * mutates `process.env`). Invalid values fail closed with `issues` set.
 */
export function parseRemoteMediaConfig(
  env: Readonly<Record<string, string | undefined>>,
): RemoteMediaConfig {
  const issues: string[] = [];

  let enabled = false;
  const enabledRaw = env[remoteMediaEnvKeys.enabled]?.trim().toLowerCase();
  if (enabledRaw === "1" || enabledRaw === "true") {
    enabled = true;
  } else if (
    enabledRaw !== undefined && enabledRaw !== "" && enabledRaw !== "0" && enabledRaw !== "false"
  ) {
    issues.push(`${remoteMediaEnvKeys.enabled} must be 1/true or 0/false`,);
  }

  let provider: RemoteMediaProvider = "none";
  const providerRaw = env[remoteMediaEnvKeys.provider]?.trim().toLowerCase();
  if (providerRaw !== undefined && providerRaw !== "") {
    if (providerRaw === "none" || providerRaw === "mesh" || providerRaw === "livekit") {
      provider = providerRaw;
    } else {
      issues.push(`${remoteMediaEnvKeys.provider} must be one of: none, mesh, livekit`,);
    }
  }

  let recording: RemoteMediaRecording = "off";
  const recordingRaw = env[remoteMediaEnvKeys.recording]?.trim().toLowerCase();
  if (recordingRaw === "consented") {
    recording = "consented";
  } else if (recordingRaw !== undefined && recordingRaw !== "" && recordingRaw !== "off") {
    issues.push(`${remoteMediaEnvKeys.recording} must be one of: off, consented`,);
  }

  let maxParticipants = DEFAULT_MAX_PARTICIPANTS;
  const maxRaw = env[remoteMediaEnvKeys.maxParticipants]?.trim();
  if (maxRaw !== undefined && maxRaw !== "") {
    const parsed = Number(maxRaw,);
    if (
      Number.isInteger(parsed,) && parsed >= MIN_MAX_PARTICIPANTS && parsed <= MAX_MAX_PARTICIPANTS
    ) {
      maxParticipants = parsed;
    } else {
      issues.push(
        `${remoteMediaEnvKeys.maxParticipants} must be an integer between ${MIN_MAX_PARTICIPANTS} and ${MAX_MAX_PARTICIPANTS}`,
      );
    }
  }

  const turnUrls = (env[remoteMediaEnvKeys.turnUrls] ?? "")
    .split(",",)
    .map((u,) => u.trim())
    .filter((u,) => u.length > 0);

  for (const url of turnUrls) {
    if (!TURN_URL_RE.test(url,)) {
      issues.push(
        `${remoteMediaEnvKeys.turnUrls} entries must start with stun:, turn:, or turns:`,
      );

      break;
    }
  }

  const turnUsername = env[remoteMediaEnvKeys.turnUsername]?.trim() || undefined;
  const turnCredential = env[remoteMediaEnvKeys.turnCredential]?.trim() || undefined;
  if ((turnUsername === undefined) !== (turnCredential === undefined)) {
    issues.push(
      `${remoteMediaEnvKeys.turnUsername} and ${remoteMediaEnvKeys.turnCredential} must be set together`,
    );
  }

  let turnMode: RemoteMediaTurnMode = "static";
  const turnModeRaw = env[remoteMediaEnvKeys.turnMode]?.trim().toLowerCase();
  if (turnModeRaw !== undefined && turnModeRaw !== "") {
    if (turnModeRaw === "static" || turnModeRaw === "ephemeral-coturn") {
      turnMode = turnModeRaw;
    } else {
      issues.push(`${remoteMediaEnvKeys.turnMode} must be one of: static, ephemeral-coturn`,);
    }
  }

  const turnSecret = env[remoteMediaEnvKeys.turnSecret]?.trim() || undefined;
  if (turnMode === "ephemeral-coturn" && enabled && turnSecret === undefined) {
    issues.push(
      `${remoteMediaEnvKeys.turnSecret} is required when ${remoteMediaEnvKeys.turnMode} is ephemeral-coturn`,
    );
  }

  let turnTtlSec = DEFAULT_TURN_TTL_SEC;
  const ttlRaw = env[remoteMediaEnvKeys.turnTtlSec]?.trim();
  if (ttlRaw !== undefined && ttlRaw !== "") {
    const parsed = Number(ttlRaw,);
    if (
      Number.isInteger(parsed,) && parsed >= MIN_TURN_TTL_SEC && parsed <= MAX_TURN_TTL_SEC
    ) {
      turnTtlSec = parsed;
    } else {
      issues.push(
        `${remoteMediaEnvKeys.turnTtlSec} must be an integer between ${MIN_TURN_TTL_SEC} and ${MAX_TURN_TTL_SEC}`,
      );
    }
  }

  const consentAllParty = parseBoolFlag(
    env[remoteMediaEnvKeys.consentAllParty],
    true,
    remoteMediaEnvKeys.consentAllParty,
    issues,
  );

  const federationAllowRemotePublishers = parseBoolFlag(
    env[remoteMediaEnvKeys.federationAllowRemotePublishers],
    false,
    remoteMediaEnvKeys.federationAllowRemotePublishers,
    issues,
  );

  const mediamtxWhipBase = parseMediamtxBase(
    env[remoteMediaEnvKeys.mediamtxWhipBase],
    remoteMediaEnvKeys.mediamtxWhipBase,
    issues,
  );

  const mediamtxWhepBase = parseMediamtxBase(
    env[remoteMediaEnvKeys.mediamtxWhepBase],
    remoteMediaEnvKeys.mediamtxWhepBase,
    issues,
  );

  if (enabled && provider === "none") {
    issues.push(`${remoteMediaEnvKeys.enabled} requires a provider other than "none"`,);
  }

  return {
    enabled: enabled && issues.length === 0,
    provider,
    turnUrls,
    turnUsername,
    turnCredential,
    turnMode,
    turnSecret,
    turnTtlSec,
    maxParticipants,
    recording,
    consentAllParty,
    mediamtxWhipBase,
    mediamtxWhepBase,
    federationAllowRemotePublishers,
    issues,
  };
}

/** Load config from `process.env` (or an explicit env map). */
export function loadRemoteMediaConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): RemoteMediaConfig {
  return parseRemoteMediaConfig(env,);
}

/**
 * Derive RTCIceServer-shaped entries. Empty when disabled. STUN comes from an
 * explicit `stun:` URL, else the host part of the first TURN URL, else the
 * default Cloudflare STUN. Credentials are attached only when both are set;
 * `creds` (e.g. ephemeral coturn credentials) override the static env ones.
 */
export function toIceServers(
  config: RemoteMediaConfig,
  creds?: { username: string; credential: string },
): IceServer[] {
  if (!config.enabled) { return []; }

  const stunUrls = config.turnUrls.filter((u,) => /^stuns?:/i.test(u,));
  const turnUrls = config.turnUrls.filter((u,) => /^turns?:/i.test(u,));
  if (stunUrls.length === 0) {
    const firstTurn = turnUrls[0];
    if (firstTurn !== undefined) {
      stunUrls.push(`stun:${firstTurn.replace(/^turns?:/i, "",)}`,);
    } else {
      stunUrls.push(DEFAULT_STUN_URL,);
    }
  }

  const servers: IceServer[] = [{ urls: stunUrls, },];
  if (turnUrls.length > 0) {
    const turnServer: IceServer = { urls: turnUrls, };
    const username = creds?.username ?? config.turnUsername;
    const credential = creds?.credential ?? config.turnCredential;
    if (username !== undefined && credential !== undefined) {
      turnServer.username = username;
      turnServer.credential = credential;
    }

    servers.push(turnServer,);
  }

  return servers;
}

/** Copy safe to log: secrets replaced, never present in the result string. */
export function redactedRemoteMediaConfig(config: RemoteMediaConfig,): RemoteMediaConfig {
  return {
    ...config,
    turnUrls: [...config.turnUrls,],
    issues: [...config.issues,],
    turnUsername: config.turnUsername === undefined ? undefined : "[redacted]",
    turnCredential: config.turnCredential === undefined ? undefined : "[redacted]",
    turnSecret: config.turnSecret === undefined ? undefined : "[redacted]",
  };
}
