// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Blender Local Plugin - Core plugin shipped with loop-lore
 *
 * Registers the local headless Blender backend with the generation seam that
 * POST /api/v1/generation/blender resolves. It registers no API route: the
 * public Blender route already exists in the v1 barrel, and a second
 * un-versioned copy is exactly what the image-editing plugin warns against.
 *
 * License: LGPL-3.0-or-later
 */

import { join, } from "node:path";
import type { PluginManifest, } from "../../../../src/plugins/types";
import { loadConfig, } from "../../../../src/config/load";
import {
  registerBlenderBackend,
  unregisterBlenderBackend,
} from "../../../../src/generation/blender-backend";
import { LocalBlenderBackend, } from "../../../../src/generation/local-blender-backend";

export const plugin: PluginManifest = {
  name: "blender-local",
  version: "1.0.0",
  description: "Local headless Blender backend for environments without honkbox",
  author: "loop-lore team",
  license: "LGPL-3.0-or-later",

  async onLoad(context) {
    const config = loadConfig();
    const selected = config.integrations.blender.backend;
    // Only the selected backend is registered: no silent failover, and an
    // operator switch is a restart, not a hot swap.
    if (selected !== "local") {
      context.logger.info(`Local Blender backend not registered (selected backend: ${selected})`,);
      return;
    }

    registerBlenderBackend(
      new LocalBlenderBackend({
        config,
        scriptPath: join(import.meta.dir, "scripts", "blender_job.py",),
      },),
    );
    context.logger.info("Registered local Blender backend",);
  },

  async onUnload() {
    unregisterBlenderBackend("local",);
  },
};
