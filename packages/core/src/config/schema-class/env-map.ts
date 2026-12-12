// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema-class/env-map.ts — flat ENV_VAR → dot.path mapping generation
import { AGE_GATE_DEFAULTS, } from "./age-gate";
import { ASSETS_DEFAULTS, } from "./assets";
import { ASSISTANT_DEFAULTS, } from "./assistant";
import { AUTH_DEFAULTS, } from "./auth";
import { BYO_KEY_DEFAULTS, } from "./byo-key";
import { CRON_DEFAULTS, } from "./cron";
import { DB_DEFAULTS, } from "./db";
import { DOCS_DEFAULTS, } from "./docs";
import { DYNAMIC_RESPONSE_DEFAULTS, } from "./dynamic-response";
import { ENCRYPTION_DEFAULTS, } from "./encryption";
import { FEATURES_DEFAULTS, } from "./features";
import { FEDERATION_DEFAULTS, } from "./federation";
import { FRONTEND_DEFAULTS, } from "./frontend";
import { GENERATION_DEFAULTS, } from "./generation";
import { HEADERS_SECTION_DEFAULTS, } from "./headers";
import { HOOKS_DEFAULTS, } from "./hooks";
import { IDEMPOTENCY_DEFAULTS, } from "./idempotency";
import { INTEGRATIONS_DEFAULTS, } from "./integrations";
import { LOGGING_DEFAULTS, } from "./logging";
import { MCP_DEFAULTS, } from "./mcp";
import { MESSAGES_DEFAULTS, } from "./messages";
import { NSFW_DEFAULTS, } from "./nsfw";
import { OBSERVABILITY_DEFAULTS, } from "./observability";
import { PROMPT_DEFAULTS, } from "./prompt";
import { SERVER_DEFAULTS, } from "./server";
import { TRANSPORT_DEFAULTS, } from "./transport";
import { TUI_DEFAULTS, } from "./tui";
import { WEB_DEFAULTS, } from "./web";

type EnvMap = Record<string, string>;

/**
 * Build flat ENV_VAR → dot.path mapping from all section fields
 * @returns Every config key as an ENV_VAR name paired with its dot path in `Config`.
 */
export const envMap = (): EnvMap => {
  const map: EnvMap = {};
  const s = {
    server: SERVER_DEFAULTS,
    db: DB_DEFAULTS,
    assets: ASSETS_DEFAULTS,
    assistant: ASSISTANT_DEFAULTS,
    logging: LOGGING_DEFAULTS,
    tui: TUI_DEFAULTS,
    docs: DOCS_DEFAULTS,
    ageGate: AGE_GATE_DEFAULTS,
    auth: AUTH_DEFAULTS,
    transport: TRANSPORT_DEFAULTS,
    messages: MESSAGES_DEFAULTS,
    mcp: MCP_DEFAULTS,
    nsfw: NSFW_DEFAULTS,
    observability: OBSERVABILITY_DEFAULTS,
    hooks: HOOKS_DEFAULTS,
    idempotency: IDEMPOTENCY_DEFAULTS,
    generation: GENERATION_DEFAULTS,
    byoKey: BYO_KEY_DEFAULTS,
    encryption: ENCRYPTION_DEFAULTS,
    headers: HEADERS_SECTION_DEFAULTS,
    dynamicResponse: DYNAMIC_RESPONSE_DEFAULTS,
    frontend: FRONTEND_DEFAULTS,
    cron: CRON_DEFAULTS,
    federation: FEDERATION_DEFAULTS,
    features: FEATURES_DEFAULTS,
    integrations: INTEGRATIONS_DEFAULTS,
    prompt: PROMPT_DEFAULTS,
    web: WEB_DEFAULTS,
  };

  const add = (prefix: string, obj: object,) => {
    for (const [key, val,] of Object.entries(obj as Record<string, unknown>,)) {
      const path = `${prefix}.${key}`;
      const envKey = path.replaceAll(".", "_",).toUpperCase();
      if (val && typeof val === "object" && !Array.isArray(val,)) {
        add(path, val as Record<string, unknown>,);
      } else {
        map[envKey] = path;
      }
    }
  };

  add("server", s.server,);
  add("db", s.db,);
  add("assets", s.assets,);
  add("assistant", s.assistant,);
  add("logging", s.logging,);
  add("tui", s.tui,);
  add("docs", s.docs,);
  add("ageGate", s.ageGate,);
  add("auth", s.auth,);
  add("transport", s.transport,);
  add("messages", s.messages,);
  add("mcp", s.mcp,);
  add("nsfw", s.nsfw,);
  add("observability", s.observability,);
  add("hooks", s.hooks,);
  add("idempotency", s.idempotency,);
  add("generation", s.generation,);
  add("byoKey", s.byoKey,);
  add("encryption", s.encryption,);
  add("headers", s.headers,);
  add("dynamicResponse", s.dynamicResponse,);
  add("frontend", s.frontend,);
  add("cron", s.cron,);
  add("federation", s.federation,);
  add("features", s.features,);
  add("integrations", s.integrations,);
  add("prompt", s.prompt,);
  add("web", s.web,);

  // Manual overrides for renamed/mapped env vars
  map.PORT = "server.port";
  map.HOST = "server.host";
  map.DB_TYPE = "db.type";
  map.SQLITE_FILENAME = "db.sqliteFilename";
  map.DATABASE_URL = "db.url";
  map.ENABLE_ASSETS = "assets.enabled";
  map.ASSETS_UPLOAD_DIR = "assets.uploadDir";
  map.ASSETS_MAX_FILE_SIZE = "assets.maxFileSize";
  map.ASSETS_COMPRESSION = "assets.compression";
  map.ASSETS_DOWNLOAD_NAMING = "assets.downloadNaming";
  map.ASSETS_SIGNED_URL_SECRET = "assets.signedUrlSecret";
  map.ASSETS_SIGNED_URL_EXPIRY_SECONDS = "assets.signedUrlExpirySeconds";
  map.ENABLE_ASSISTANT = "assistant.enabled";
  map.LOG_LEVEL = "logging.level";
  map.ENABLE_TUI = "tui.enabled";
  map.TUI_SEND_TIMEOUT_MS = "tui.sendTimeoutMs";
  map.ENABLE_DOCS = "docs.enabled";
  map.AGE_GATE_ENABLED = "ageGate.enabled";
  map.AGE_GATE_MINIMUM_AGE = "ageGate.minimumAge";
  map.AGE_GATE_MODE = "ageGate.mode";
  map.TLS_CERT = "server.tls.cert";
  map.TLS_KEY = "server.tls.key";
  map.SERVER_TRUST_PROXY = "server.trustProxy";
  map.SERVER_HTTPS_PORT = "server.httpsPort";
  map.SERVER_PUBLIC_ORIGIN = "server.publicOrigin";
  map.MESH_PSK = "federation.meshPsk";
  map.AUTH_REQUIRED = "auth.required";
  map.AUTH_GUEST_ACCESS = "auth.guestAccess";
  map.AUTH_GUEST_READ_LIMIT = "auth.guestReadLimit";
  map.AUTH_GUEST_READ_WINDOW_SEC = "auth.guestReadWindowSec";
  map.AUTH_REGISTRATION_OPEN = "auth.registrationOpen";
  map.SESSION_TIMEOUT_HOURS = "auth.sessionTimeoutHours";
  map.SESSION_MAX_PER_USER = "auth.maxSessionsPerUser";
  map.DEMO_USERNAME = "auth.demoUsername";
  map.DEMO_AUTO_SETUP = "auth.demoAutoSetup";
  map.AUTH_ADMIN_USERNAME = "auth.adminUsername";

  map.AUTH_ADMIN_PASSWORD = "auth.adminPassword";
  map.AUTH_LEGACY_OPAQUE_TOKEN_FALLBACK = "auth.legacyOpaqueTokenFallback";
  // Documented spellings (docs/config examples, safety.ts error strings,
  // authMeta descriptions): primary names for the auth secrets. The
  // auto-generated AUTH_JWTSECRET/AUTH_CSRFSECRET entries above remain as
  // legacy aliases; these documented entries are applied AFTER them, so an
  // operator setting both spellings gets the documented one.
  map.AUTH_JWT_SECRET = "auth.jwtSecret";
  map.AUTH_CSRF_SECRET = "auth.csrfSecret";
  map.TRANSPORT_DEFAULT_PROTOCOL = "transport.defaultProtocol";
  map.TRANSPORT_ENABLE_WEBSOCKET = "transport.enableWebSocket";
  map.TRANSPORT_ENABLE_WEBTRANSPORT = "transport.enableWebTransport";
  map.TRANSPORT_ENABLE_H2 = "transport.enableH2";
  map.TRANSPORT_ENABLE_H3 = "transport.enableH3";
  map.TRANSPORT_COMPRESSION_ENABLED = "transport.compression.enabled";
  map.TRANSPORT_COMPRESSION_DEFAULT = "transport.compression.default";
  map.TRANSPORT_COMPRESSION_THRESHOLD = "transport.compression.threshold";
  map.TRANSPORT_MAX_FRAME_SIZE = "transport.limits.maxFrameSize";
  map.TRANSPORT_MAX_PAYLOAD = "transport.limits.maxPayload";
  map.TRANSPORT_MAX_CONCURRENT_STREAMS = "transport.limits.maxConcurrentStreams";
  map.MESSAGE_AUTO_HIDE_INVALID = "messages.autoHideInvalid";
  map.MESSAGE_HIDE_CONFIRMATION = "messages.hideConfirmation";
  map.MESSAGE_MAX_LENGTH = "messages.maxLength";
  map.MESSAGE_MAX_GENERATION_RETRIES = "messages.maxGenerationRetries";
  map.MESSAGE_GENERATION_TIMEOUT_MS = "messages.generationTimeoutMs";
  map.MESSAGE_IDEMPOTENCY_EXPIRY_HOURS = "messages.idempotencyExpiryHours";
  map.ALLOW_NSFW = "nsfw.allowNsfw";
  map.NSFW_MIN_AGE = "nsfw.nsfwMinAge";
  map.NSFW_DEFAULT_SCOPE = "nsfw.defaultNsfwScope";
  map.NSFW_CONSENT_REQUIRED = "nsfw.consentRequired";
  map.NSFW_AUDIT_LOGGING = "nsfw.auditLogging";
  map.NSFW_USE_LLM_CLASSIFIER = "nsfw.useLlmClassifier";
  map.ENABLE_MOOD_HOOKS = "hooks.enableMoodHooks";
  map.ENABLE_EMOTION_HOOKS = "hooks.enableEmotionHooks";
  map.ENABLE_NSFW_HOOKS = "hooks.enableNsfwHooks";
  map.ENABLE_MODERATION_HOOKS = "hooks.enableModerationHooks";
  map.ENABLE_IMMERSION_GATE = "hooks.enableImmersionGate";
  map.IMMERSION_LLM_CLASSIFIER = "hooks.enableImmersionLlmClassifier";
  map.MODERATION_LLM_CLASSIFIER = "hooks.enableModerationLlmClassifier";
  map.LLM_DEFAULT_PROVIDER = "generation.defaultProvider";
  map.LLM_MAX_CONCURRENT_GLOBAL = "generation.flowControl.maxConcurrentGlobal";
  map.LLM_MAX_CONCURRENT_PER_CHAT = "generation.flowControl.maxConcurrentPerChat";
  map.GENERATION_LIMITS_MAX_CONCURRENT_GLOBAL = "generation.limits.maxConcurrentGlobal";
  map.GENERATION_LIMITS_MAX_CONCURRENT_PER_CHAT = "generation.limits.maxConcurrentPerChat";
  map.GENERATION_LIMITS_MAX_CONCURRENT_PER_USER = "generation.limits.maxConcurrentPerUser";
  map.GENERATION_LIMITS_REQUEST_WINDOW_MS = "generation.limits.requestRate.windowMs";
  map.GENERATION_LIMITS_REQUEST_MAX = "generation.limits.requestRate.maxRequests";
  map.GENERATION_LIMITS_QUEUE_TIMEOUT_MS = "generation.limits.queueTimeoutMs";
  map.GENERATION_LIMITS_HOLD_GLOBAL = "generation.limits.queueHold.global";
  map.GENERATION_LIMITS_HOLD_PER_CHAT = "generation.limits.queueHold.perChat";
  map.GENERATION_LIMITS_HOLD_PER_USER = "generation.limits.queueHold.perUser";
  map.LLM_TRANSLATOR_PROVIDER = "generation.modelRoles.translator.provider";
  map.LLM_TRANSLATOR_MODEL = "generation.modelRoles.translator.model";
  map.BYO_KEY_ENABLED = "byoKey.enabled";
  map.BYO_KEY_ENCRYPTION_KEY = "byoKey.encryptionKey";
  map.SERVER_ENCRYPTION_KEY = "encryption.serverEncryptionKey";
  map.ENCRYPTION_REQUIRED = "encryption.required";
  map.COMPRESS_THRESHOLD = "encryption.compressThreshold";
  map.COMPRESS_ALGORITHM = "encryption.compressAlgorithm";
  map.KEY_ROTATION_DAYS = "encryption.keyRotationDays";
  map.TESTING_LLAMA_MODEL = "testing.llamaModel";
  map.TESTING_SD_MODEL = "testing.sdModel";
  map.TESTING_LLAMA_PORT = "testing.llamaPort";
  map.TESTING_SD_PORT = "testing.sdPort";
  map.CRON_ENABLED = "cron.enabled";
  map.NSFW_PII_SECRET = "nsfw.piiSecret";
// hint: Logic changed on both sides. Requires understanding intent of each change.
  // Legacy alias first: the primary variable must win when both are set.
  map.NSFW_MODERATION_HMAC_SECRET = "nsfw.reporterHashSecret";
  map.NSFW_FLAG_REPORTER_HASH_SECRET = "nsfw.reporterHashSecret";
  map.TELEMETRY_PII_SECRET = "observability.telemetry.piiSecret";

  // Integrations: family-prefixed env names (spec integrations-architecture §8.2)
  map.EMAIL_IMAP_HOST = "integrations.email.imapHost";
  map.EMAIL_IMAP_PORT = "integrations.email.imapPort";
  map.EMAIL_IMAP_USER = "integrations.email.imapUser";
  map.EMAIL_IMAP_PASS = "integrations.email.imapPass";
  map.EMAIL_SMTP_HOST = "integrations.email.smtpHost";
  map.EMAIL_SMTP_PORT = "integrations.email.smtpPort";
  map.EMAIL_SMTP_USER = "integrations.email.smtpUser";
  map.EMAIL_SMTP_PASS = "integrations.email.smtpPass";
  map.EMAIL_PGP_ENABLED = "integrations.email.pgpEnabled";
  map.MATRIX_ENABLED = "integrations.matrix.enabled";
  map.MATRIX_HOMESERVER = "integrations.matrix.homeserver";
  map.MATRIX_ACCESS_TOKEN = "integrations.matrix.accessToken";
  map.MATRIX_APPSERVICE = "integrations.matrix.appservice";
  map.XMPP_ENABLED = "integrations.xmpp.enabled";
  map.XMPP_JID = "integrations.xmpp.jid";
  map.XMPP_PASSWORD = "integrations.xmpp.password";
  map.TELEGRAM_ENABLED = "integrations.telegram.enabled";
  map.TELEGRAM_BOT_TOKEN = "integrations.telegram.botToken";
  map.DISCORD_ENABLED = "integrations.discord.enabled";
  map.DISCORD_BOT_TOKEN = "integrations.discord.botToken";
  map.TENOR_API_KEY = "integrations.gifs.apiKey";
  map.IRC_ENABLED = "integrations.irc.enabled";
  map.IRC_SERVER = "integrations.irc.server";
  map.IRC_NICK = "integrations.irc.nick";
  map.IRC_PASSWORD = "integrations.irc.password";
  map.NOSTR_ENABLED = "integrations.nostr.enabled";
  map.NOSTR_RELAY_URLS = "integrations.nostr.relayUrls";

  return map;
};
