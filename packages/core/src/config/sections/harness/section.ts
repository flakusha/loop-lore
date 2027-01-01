// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/config/sections/harness/section.ts — external-harness section class

import { HARNESS_DEFAULTS, } from "./defaults.js";

/** */
export class HarnessSection {
  acp = structuredClone(HARNESS_DEFAULTS.acp,);
  repoAccess = structuredClone(HARNESS_DEFAULTS.repoAccess,);
  transcripts = structuredClone(HARNESS_DEFAULTS.transcripts,);
  queue = structuredClone(HARNESS_DEFAULTS.queue,);

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<HarnessSection>,) {
    Object.assign(this, overrides,);
  }
}
