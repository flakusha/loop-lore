// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** JSON-schema metadata for the honkbox auto-start sub-config. */
export const honkboxMeta = {
  type: "object",
  description: "Spawn honkbox server as child process at startup",
  properties: {
    enabled: { type: "boolean", description: "Enable auto-start of honkbox server", },
    port: {
      type: "integer",
      description: "Port for `honkbox serve` (default: 9010, matching the honkbox provider example convention)",
    },
    host: {
      type: "string",
      description:
        "Bind host for `honkbox serve` (default: 127.0.0.1). Honkbox refuses unauthenticated non-loopback binds — keep this loopback",
    },
    apiKey: {
      type: "string",
      description: "Bearer credential for the honkbox OpenAI-compatible API (loopback servers usually need none)",
    },
    configPath: { type: "string", description: "Path to an optional honkbox config file, passed as `--config`", },
    binaryPath: { type: "string", description: "Explicit path to honkbox; wins over PATH and must exist", },
    dataDir: {
      type: "string",
      description: "Data dir root, passed as `--data-dir`; config/env/log/jobs/models derive from it",
    },
    envFile: {
      type: "string",
      description:
        "Env file (dotenv KEY=VALUE), passed as `--env-file`; values feed download-token lookups inside honkbox, NOT API auth",
    },
    model: {
      type: "string",
      description: "Model alias exposed through the OpenAI-compatible API (default: local-chat)",
    },
    extraArgs: { type: "array", items: { type: "string", }, description: "Extra CLI args passed to `honkbox serve`", },
  },
  required: ["enabled",],
};
