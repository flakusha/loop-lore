// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/index.ts — barrel for Config type definitions
//
// Re-exports the full public surface of the former src/config/schema.ts so
// existing `import ... from "../config/schema"` sites keep resolving.

export * from "./age-gate";
export * from "./assets";
export * from "./assistant";
export * from "./auth";
export * from "./auto-start";
export * from "./byo-key";
export * from "./characters";
export * from "./config";
export * from "./cron";
export * from "./db";
export * from "./docs";
export * from "./dynamic-response";
export * from "./encryption";
export * from "./features";
export * from "./federation";
export * from "./frontend";
export * from "./generation";
export * from "./harness";
export * from "./headers";
export * from "./hooks";
export * from "./integrations";
export * from "./items";
export * from "./logging";
export * from "./mcp";
export * from "./messages";
export * from "./nsfw";
export * from "./observability";
export * from "./plugins";
export * from "./prompt";
export * from "./providers";
export * from "./rag";
export * from "./sd-provider";
export * from "./seeding";
export * from "./server";
export * from "./testing";
export * from "./tui";
export * from "./web";

export type { TemplatesConfig, } from "../sections/templates";
