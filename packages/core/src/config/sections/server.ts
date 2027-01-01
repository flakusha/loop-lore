// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/server.ts — Server config section
//
// Interface + defaults + schema metadata for server configuration.
// Single source of truth for this section's shape and defaults.

import { DATA_DIR, } from "../constants";
import type { TlsConfig, } from "../schema";

export const SERVER_DEFAULTS = {
  port: 3000,
  httpsPort: 0,
  host: "localhost",
  trustProxy: false,
  tls: {
    key: `${DATA_DIR}/certs/key.pem`,
    cert: `${DATA_DIR}/certs/cert.pem`,
  },
};

/** */
export class ServerSection {
  port = SERVER_DEFAULTS.port;
  httpsPort? = SERVER_DEFAULTS.httpsPort;
  host = SERVER_DEFAULTS.host;
  trustProxy? = SERVER_DEFAULTS.trustProxy;
  publicOrigin?: string;
  tls?: TlsConfig = { ...SERVER_DEFAULTS.tls, };

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<ServerSection>,) {
    if (!overrides) { return; }

    const { tls, ...rest } = overrides;
    Object.assign(this, rest,);
    if (tls) {
      this.tls = { ...this.tls, ...tls, };
    }
  }
}

export type ServerConfig = ServerSection;

/** Schema metadata for JSON Schema auto-generation */
export const serverMeta = {
  type: "object" as const,
  description: "HTTP server configuration",
  properties: {
    port: {
      type: "integer",
      minimum: 0,
      maximum: 65_535,
      default: SERVER_DEFAULTS.port,
      description: "Server port (0 = random)",
    },
    httpsPort: {
      type: "integer",
      minimum: 0,
      maximum: 65_535,
      default: SERVER_DEFAULTS.httpsPort,
      description:
        "HTTPS server port (0 = random). Env: SERVER_HTTPS_PORT. Never derived from server.port — port 0 boot must not bind privileged 443.",
    },
    host: { type: "string", default: SERVER_DEFAULTS.host, description: "Server host", },
    trustProxy: {
      type: "boolean",
      default: SERVER_DEFAULTS.trustProxy,
      description: "Honor X-Forwarded-For / X-Real-IP / CF-Connecting-IP for getClientIp. " +
        "Default false (headers are spoofable). Env: SERVER_TRUST_PROXY=1.",
    },
    publicOrigin: {
      type: "string",
      description: "Public origin (scheme + host) when behind a TLS-terminating proxy. " +
        "Used for self-referential URLs. Env: SERVER_PUBLIC_ORIGIN. " +
        "REQUIRED when host is a wildcard address (0.0.0.0, ::): the instance then answers " +
        "under names the config cannot enumerate, and the MCP transport's DNS-rebinding " +
        "allowlist is derived from this origin (it answers 503 naming this knob when unset).",
    },
    tls: {
      type: "object",
      description: "TLS certificate configuration",
      properties: {
        key: {
          type: "string",
          default: SERVER_DEFAULTS.tls.key,
          description: "Path to TLS private key (PEM)",
        },
        cert: {
          type: "string",
          default: SERVER_DEFAULTS.tls.cert,
          description: "Path to TLS certificate (PEM)",
        },
      },
      required: ["key", "cert",],
    },
  },
  required: ["port", "host",] as const,
};
