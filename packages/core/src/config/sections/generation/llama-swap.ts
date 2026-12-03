// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** JSON-schema metadata for the llama-swap auto-start sub-config. */
export const llamaSwapMeta = {
  type: "object",
  description: "Spawn llama-swap proxy as child process at startup",
  properties: {
    enabled: { type: "boolean", description: "Enable auto-start of llama-swap proxy", },
    configPath: { type: "string", description: "Path to llama-swap config YAML", },
    binaryPath: { type: "string", description: "Explicit path to llama-swap; wins over PATH and must exist", },
    listenPort: {
      type: "integer",
      description:
        "Proxy listen port passed as `--listen` (default: 8080). The YAML `startPort` stays the `${PORT}` macro base for the first model — keep them different",
    },
  },
  required: ["enabled", "configPath",],
};
