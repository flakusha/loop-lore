// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness — External-harness config section
//
// Defaults + section class + JSON-schema meta for `harness`, plus the semantic
// validation the JSON schema cannot express.

export {
  HARNESS_DEFAULT_COOLDOWN_MS,
  HARNESS_DEFAULT_MAX_CONSECUTIVE_FAILURES,
  HARNESS_DEFAULTS,
  HARNESS_QUEUE_MAX_CONCURRENT_CEILING,
  HARNESS_QUEUE_RATE_LIMIT_DEFAULTS,
  HARNESS_TRANSCRIPT_MAX_BYTES_CEILING,
} from "./defaults.js";
export { harnessMeta, } from "./meta.js";
export { HarnessSection, } from "./section.js";
export { isConcreteModelId, validateAcpProfiles, } from "./validate-profile.js";
export { validateHarnessQueue, } from "./validate-queue.js";
export { validateHarnessTranscripts, } from "./validate-transcripts.js";
