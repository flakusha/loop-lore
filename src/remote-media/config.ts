// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Phase-0 remote-media config (env-gated spikes only).
 *
 * Deliberately NOT the Phase-1 `remoteMedia.*` schema section: no config
 * class, no route wiring. Following the telemetry-config convention, invalid
 * values fail closed (`enabled=false`) and are reported in `issues` instead
 * of throwing at boot. `issues` never contains secret values.
 */
export type RemoteMediaProvider = "none" | "mesh" | "livekit";

export interface RemoteMediaConfig {
  enabled: boolean;
  provider: RemoteMediaProvider;
  turnUrls: string[];
  /** From env only; never log — use {@link redactedRemoteMediaConfig}. */
  turnUsername?: string;
  /** From env only; never log — use {@link redactedRemoteMediaConfig}. */
  turnCredential?: string;
  maxParticipants: number;
  /** Phase 0 accepts only "off"; anything else fails closed. */
  recording: "off";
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
const TURN_URL_RE = /^(stuns?|turns?):/i;

export const remoteMediaEnvKeys = {
  enabled: "REMOTE_MEDIA_ENABLED",
  provider: "REMOTE_MEDIA_PROVIDER",
  turnUrls: "REMOTE_MEDIA_TURN_URLS",
  turnUsername: "REMOTE_MEDIA_TURN_USERNAME",
  turnCredential: "REMOTE_MEDIA_TURN_CREDENTIAL",
  maxParticipants: "REMOTE_MEDIA_MAX_PARTICIPANTS",
  recording: "REMOTE_MEDIA_RECORDING",
} as const;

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

  const recordingRaw = env[remoteMediaEnvKeys.recording]?.trim().toLowerCase();
  if (recordingRaw !== undefined && recordingRaw !== "" && recordingRaw !== "off") {
    issues.push(`${remoteMediaEnvKeys.recording} only accepts "off" in Phase 0`,);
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

  if (enabled && provider === "none") {
    issues.push(`${remoteMediaEnvKeys.enabled} requires a provider other than "none"`,);
  }

  return {
    enabled: enabled && issues.length === 0,
    provider,
    turnUrls,
    turnUsername,
    turnCredential,
    maxParticipants,
    recording: "off",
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
 * default Cloudflare STUN. Credentials are attached only when both are set.
 */
export function toIceServers(config: RemoteMediaConfig,): IceServer[] {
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
    if (config.turnUsername !== undefined && config.turnCredential !== undefined) {
      turnServer.username = config.turnUsername;
      turnServer.credential = config.turnCredential;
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
  };
}
