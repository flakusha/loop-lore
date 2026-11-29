// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type {
  GenerationConfig,
  GenerationFlowControl,
  GenerationLimits,
  GenerationProvidersConfig,
  MattingConfig,
  ModelRoleAssignment,
} from "../../schema";
import { GENERATION_DEFAULTS, } from "./defaults.js";

/** */
export class GenerationSection implements GenerationConfig {
  providers: GenerationProvidersConfig = {
    openaiCompatible: [],
  };
  defaultProvider = GENERATION_DEFAULTS.defaultProvider;
  defaultModels: Record<string, string> = {};
  autorouteScenario?: GenerationConfig["autorouteScenario"];
  modelRoles: Record<string, ModelRoleAssignment> = {};
  routing = GENERATION_DEFAULTS.routing;
  flowControl: GenerationFlowControl | undefined;
  limits: GenerationLimits | undefined;
  autoStart: GenerationConfig["autoStart"];
  localModels: GenerationConfig["localModels"];
  matting: MattingConfig | undefined;
  effortClassifier: GenerationConfig["effortClassifier"];

  /**
   * @param overrides
   */
  constructor(overrides?: Partial<GenerationConfig>,) {
    if (!overrides) { return; }

    const { providers, ...rest } = overrides;
    Object.assign(this, rest,);
    if (providers) {
      this.providers = { ...this.providers, ...providers, };
    }
  }
}
