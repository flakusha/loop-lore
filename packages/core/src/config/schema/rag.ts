// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/schema/rag.ts - re-export: single source RagConfig in sections/rag.ts
import type { RagSection, } from "../sections/rag";

export type RagConfig = InstanceType<typeof RagSection>;
