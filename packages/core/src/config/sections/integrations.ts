// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 260
// src/config/sections/integrations.ts — Integrations config section

import type { IntegrationsConfig, } from "../schema";

export const INTEGRATIONS_DEFAULTS = {
  enabled: false,
  inbound: {
    mcpEnabled: false,
    acpEnabled: false,
    principalUserId: "",
    principalScope: "read",
    proxyBind: "127.0.0.1",
  },
  email: {
    enabled: false,
    imapHost: "",
    imapPort: 993,
    imapUser: "",
    imapPass: "",
    smtpHost: "",
    smtpPort: 587,
    smtpUser: "",
    smtpPass: "",
    pgpEnabled: false,
  },
  matrix: {
    enabled: false,
    homeserver: "",
    accessToken: "",
    appservice: false,
  },
  xmpp: {
    enabled: false,
    jid: "",
    password: "",
  },
  telegram: {
    enabled: false,
    botToken: "",
  },
  discord: {
    enabled: false,
    botToken: "",
  },
  gifs: {
    apiKey: "",
  },
  irc: {
    enabled: false,
    server: "",
    nick: "",
    password: "",
  },
  nostr: {
    enabled: false,
    relayUrls: [],
  },
  blender: {
    backend: "honkbox",
    binaryPath: "",
  },
} satisfies IntegrationsConfig;

export type IntegrationsSection = IntegrationsConfig;
export const integrationsMeta = {
  type: "object" as const,
  description: "External integrations (email, Matrix, XMPP, Telegram, Discord, IRC, Nostr)",
  sensitive: [
    "email.imapPass",
    "email.smtpPass",
    "matrix.accessToken",
    "xmpp.password",
    "telegram.botToken",
    "discord.botToken",
    "gifs.apiKey",
    "irc.password",
  ] as const,
  properties: {
    enabled: {
      type: "boolean",
      default: INTEGRATIONS_DEFAULTS.enabled,
      description: "Master switch. No adapter loads unless this is true.",
    },
    inbound: {
      type: "object",
      description:
        "Inbound MCP/ACP agentic servers (external tools drive loop-lore). Deny-by-default: disabled and principal-less until explicitly configured.",
      properties: {
        mcpEnabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.inbound.mcpEnabled, },
        acpEnabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.inbound.acpEnabled, },
        principalUserId: { type: "string", default: INTEGRATIONS_DEFAULTS.inbound.principalUserId, },
        principalScope: { type: "string", default: INTEGRATIONS_DEFAULTS.inbound.principalScope, },
        proxyBind: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.inbound.proxyBind,
          description:
            "Loopback bind for the stdio-proxy listener. Non-loopback is refused; remote bind is a future ticket.",
        },
      },
      required: ["mcpEnabled", "acpEnabled", "principalUserId", "principalScope", "proxyBind",] as const,
    },
    email: {
      type: "object",
      description: "Email (IMAP/SMTP) integration. Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.email.enabled, },
        imapHost: { type: "string", default: INTEGRATIONS_DEFAULTS.email.imapHost, },
        imapPort: { type: "integer", default: INTEGRATIONS_DEFAULTS.email.imapPort, },
        imapUser: { type: "string", default: INTEGRATIONS_DEFAULTS.email.imapUser, },
        imapPass: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.email.imapPass,
          description: "IMAP password. Env-only: EMAIL_IMAP_PASS. SECRET — never log or echo.",
        },
        smtpHost: { type: "string", default: INTEGRATIONS_DEFAULTS.email.smtpHost, },
        smtpPort: { type: "integer", default: INTEGRATIONS_DEFAULTS.email.smtpPort, },
        smtpUser: { type: "string", default: INTEGRATIONS_DEFAULTS.email.smtpUser, },
        smtpPass: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.email.smtpPass,
          description: "SMTP password. Env-only: EMAIL_SMTP_PASS. SECRET — never log or echo.",
        },
        pgpEnabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.email.pgpEnabled, },
      },
      required: [
        "enabled",
        "imapHost",
        "imapPort",
        "imapUser",
        "imapPass",
        "smtpHost",
        "smtpPort",
        "smtpUser",
        "smtpPass",
        "pgpEnabled",
      ] as const,
    },
    matrix: {
      type: "object",
      description: "Matrix integration (client or appservice). Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.matrix.enabled, },
        homeserver: { type: "string", default: INTEGRATIONS_DEFAULTS.matrix.homeserver, },
        accessToken: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.matrix.accessToken,
          description: "Matrix access token. Env-only: MATRIX_ACCESS_TOKEN. SECRET — never log or echo.",
        },
        appservice: { type: "boolean", default: INTEGRATIONS_DEFAULTS.matrix.appservice, },
      },
      required: ["enabled", "homeserver", "accessToken", "appservice",] as const,
    },
    xmpp: {
      type: "object",
      description: "XMPP integration. Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.xmpp.enabled, },
        jid: { type: "string", default: INTEGRATIONS_DEFAULTS.xmpp.jid, },
        password: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.xmpp.password,
          description: "XMPP password. Env-only: XMPP_PASSWORD. SECRET — never log or echo.",
        },
      },
      required: ["enabled", "jid", "password",] as const,
    },
    telegram: {
      type: "object",
      description: "Telegram bot integration. Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.telegram.enabled, },
        botToken: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.telegram.botToken,
          description: "Telegram bot token. Env-only: TELEGRAM_BOT_TOKEN. SECRET — never log or echo.",
        },
      },
      required: ["enabled", "botToken",] as const,
    },
    discord: {
      type: "object",
      description: "Discord bot integration. Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.discord.enabled, },
        botToken: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.discord.botToken,
          description: "Discord bot token. Env-only: DISCORD_BOT_TOKEN. SECRET — never log or echo.",
        },
      },
      required: ["enabled", "botToken",] as const,
    },
    gifs: {
      type: "object",
      description: "GIF provider (Tenor) for the chat GIF picker. Unconfigured = picker answers 501.",
      properties: {
        apiKey: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.gifs.apiKey,
          description: "Tenor API key. Env-only: TENOR_API_KEY. SECRET — never log or echo.",
        },
      },
      required: ["apiKey",] as const,
    },
    irc: {
      type: "object",
      description: "IRC integration. Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.irc.enabled, },
        server: { type: "string", default: INTEGRATIONS_DEFAULTS.irc.server, },
        nick: { type: "string", default: INTEGRATIONS_DEFAULTS.irc.nick, },
        password: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.irc.password,
          description: "Optional SASL password. Env-only: IRC_PASSWORD. SECRET — never log or echo.",
        },
      },
      required: ["enabled", "server", "nick", "password",] as const,
    },
    nostr: {
      type: "object",
      description: "Nostr integration. Opt-in; disabled by default.",
      properties: {
        enabled: { type: "boolean", default: INTEGRATIONS_DEFAULTS.nostr.enabled, },
        relayUrls: {
          type: "array",
          items: { type: "string", },
          default: INTEGRATIONS_DEFAULTS.nostr.relayUrls,
        },
      },
      required: ["enabled", "relayUrls",] as const,
    },
    blender: {
      type: "object",
      description:
        "Blender generation backend. honkbox (default) uses the sibling service; local runs the pinned binary on this host; none disables the route.",
      properties: {
        backend: {
          type: "string",
          enum: ["honkbox", "local", "none",],
          default: INTEGRATIONS_DEFAULTS.blender.backend,
        },
        binaryPath: {
          type: "string",
          default: INTEGRATIONS_DEFAULTS.blender.binaryPath,
          description: "Optional absolute Blender binary path; empty = PATH/common install dirs.",
        },
      },
      required: ["backend", "binaryPath",] as const,
    },
  },
  required: [
    "enabled",
    "inbound",
    "email",
    "matrix",
    "xmpp",
    "telegram",
    "discord",
    "irc",
    "nostr",
    "blender",
  ] as const,
};
