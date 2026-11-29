// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** JSON-schema metadata for the standalone ComfyUI auto-start sub-config. */
export const comfyuiMeta = {
  type: "object",
  description:
    "Spawn standalone ComfyUI as child process at startup. The launched process must bind the port encoded in `baseUrl` — the operator owns the launch args",
  properties: {
    enabled: { type: "boolean", description: "Enable auto-start of standalone ComfyUI", },
    binary: { type: "string", description: "Launch command (e.g. python or an absolute binary path)", },
    args: {
      type: "array",
      items: { type: "string", },
      description: "Launch args (e.g. main.py --listen --port 8188)",
    },
    baseUrl: {
      type: "string",
      description:
        "Base URL the launched server answers on (default: http://127.0.0.1:8188). Must carry an explicit port — readiness probing and the admin status surface resolve against this URL",
    },
    readinessTimeoutMs: {
      type: "integer",
      description: "Readiness wait budget in ms (default: 120000); expiry = failed state",
    },
  },
  required: ["enabled", "binary", "args",],
};
