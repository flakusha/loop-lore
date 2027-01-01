// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema-class/json-schema/mcp.ts — re-export: single source
// mcpMeta lives in sections/mcp.ts (alongside its validation).
import { mcpMeta, } from "../../sections/mcp";

export const mcp = mcpMeta;
