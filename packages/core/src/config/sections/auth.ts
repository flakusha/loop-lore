// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/auth.ts — Auth config section

export const AUTH_DEFAULTS = {
  required: false,
  guestAccess: false,
  guestReadLimit: 60,
  guestReadWindowSec: 60,
  registrationOpen: true,
  sessionTimeoutHours: 24,
  maxSessionsPerUser: 10,
  demoUsername: "demo",
  demoAutoSetup: true,
  adminUsername: "",
  adminPassword: "",
  jwtSecret: "",
  csrfSecret: "",
  jwtExpiresIn: 86_400,
  jwtIssuer: "",
  legacyOpaqueTokenFallback: false,
};

/** */
export class AuthSection {
  required = AUTH_DEFAULTS.required;
  /**
   * Opt-in guest tier: an unauthenticated visitor derives a synthetic,
   * read-mostly `guest` context (no account, no session) instead of a 401.
   * Only consulted when `required` is true — solo mode always yields the
   * solo user. Optional so config files written before the flag still
   * validate (it is not part of the schema's `required` list).
   */
  guestAccess? = AUTH_DEFAULTS.guestAccess;
  /** Per-IP guest read budget per sliding window. */
  guestReadLimit? = AUTH_DEFAULTS.guestReadLimit;
  /** Sliding-window length in seconds for the per-IP guest read budget. */
  guestReadWindowSec? = AUTH_DEFAULTS.guestReadWindowSec;
  registrationOpen = AUTH_DEFAULTS.registrationOpen;
  sessionTimeoutHours = AUTH_DEFAULTS.sessionTimeoutHours;
  maxSessionsPerUser = AUTH_DEFAULTS.maxSessionsPerUser;
  demoUsername = AUTH_DEFAULTS.demoUsername;
  demoAutoSetup = AUTH_DEFAULTS.demoAutoSetup;
  adminUsername? = AUTH_DEFAULTS.adminUsername;
  adminPassword? = AUTH_DEFAULTS.adminPassword;
  jwtSecret? = AUTH_DEFAULTS.jwtSecret;
  csrfSecret? = AUTH_DEFAULTS.csrfSecret;
  jwtExpiresIn? = AUTH_DEFAULTS.jwtExpiresIn;
  /** JWT `iss` claim; empty = legacy mode (no issuer stamped or checked). */
  jwtIssuer? = AUTH_DEFAULTS.jwtIssuer;
  legacyOpaqueTokenFallback? = AUTH_DEFAULTS.legacyOpaqueTokenFallback;

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<AuthSection>,) {
    Object.assign(this, overrides,);
  }
}

export type AuthConfig = AuthSection;

export const authMeta = {
  type: "object" as const,
  description: "Authentication configuration",
  properties: {
    required: {
      type: "boolean",
      default: AUTH_DEFAULTS.required,
      description: "Require remote multi-user auth. Solo/demo mode (false) is allowed only in " +
        "`bun dev` run mode with AUTH_REQUIRED unset; every other run mode must set true " +
        "(registration + admin bootstrap).",
    },
    guestAccess: {
      type: "boolean",
      default: AUTH_DEFAULTS.guestAccess,
      description: "Opt-in guest tier: unauthenticated visitors derive a read-mostly guest " +
        "context (no account, no session row) instead of a 401. Requires auth.required = true; " +
        "solo mode (auth.required = false) always yields the solo user.",
    },
    guestReadLimit: {
      type: "integer",
      default: AUTH_DEFAULTS.guestReadLimit,
      description: "Per-IP budget of guest GET reads per guestReadWindowSec " +
        "(sliding window; enforced by src/middleware/guest-rate-limit.ts).",
    },
    guestReadWindowSec: {
      type: "integer",
      default: AUTH_DEFAULTS.guestReadWindowSec,
      description: "Sliding-window length in seconds for the per-IP guest read budget.",
    },
    registrationOpen: {
      type: "boolean",
      default: AUTH_DEFAULTS.registrationOpen,
      description: "Allow new user registration",
    },
    sessionTimeoutHours: {
      type: "integer",
      default: AUTH_DEFAULTS.sessionTimeoutHours,
      description: "Idle session timeout in hours",
    },
    maxSessionsPerUser: {
      type: "integer",
      default: AUTH_DEFAULTS.maxSessionsPerUser,
      description: "Max simultaneous sessions per user",
    },
    demoUsername: { type: "string", default: AUTH_DEFAULTS.demoUsername, description: "Demo username", },
    demoAutoSetup: {
      type: "boolean",
      default: AUTH_DEFAULTS.demoAutoSetup,
      description: "Auto-create sample data on first demo run (solo mode only; see auth.required)",
    },
    adminUsername: {
      type: "string",
      default: AUTH_DEFAULTS.adminUsername,
      description: "Bootstrap admin username (multi-user mode). Set via config or AUTH_ADMIN_USERNAME env.",
    },
    adminPassword: {
      type: "string",
      default: AUTH_DEFAULTS.adminPassword,
      description: "Bootstrap admin password (multi-user mode). Env-only preferred: AUTH_ADMIN_PASSWORD. Never commit.",
    },
    jwtSecret: {
      type: "string",
      default: AUTH_DEFAULTS.jwtSecret,
      description: "HMAC-SHA256 secret for JWT signing. Env-only: AUTH_JWT_SECRET. Required when auth.required=true.",
    },
    csrfSecret: {
      type: "string",
      default: AUTH_DEFAULTS.csrfSecret,
      description: "HMAC secret for Bun.CSRF token issuance + verification. " +
        "Env-only: AUTH_CSRF_SECRET. Falls back to auth.jwtSecret when unset.",
    },
    jwtExpiresIn: {
      type: "integer",
      default: AUTH_DEFAULTS.jwtExpiresIn,
      description: "JWT token expiry in seconds (default: 86400 = 24h)",
    },
    jwtIssuer: {
      type: "string",
      default: AUTH_DEFAULTS.jwtIssuer,
      description: "JWT issuer (`iss`) claim for signed tokens. Empty = legacy mode " +
        "(tokens carry no iss and no issuer is required on verify). Env override: AUTH_JWT_ISSUER.",
    },
    legacyOpaqueTokenFallback: {
      type: "boolean",
      default: AUTH_DEFAULTS.legacyOpaqueTokenFallback,
      description: "Permit sha256(token) lookup when JWT verify fails. Default false. " +
        "Set AUTH_LEGACY_OPAQUE_TOKEN_FALLBACK=1 only for one-shot legacy migrations.",
    },
  },
  required: [
    "required",
    "registrationOpen",
    "sessionTimeoutHours",
    "maxSessionsPerUser",
    "demoUsername",
    "demoAutoSetup",
  ] as const,
};
