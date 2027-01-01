// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { AsyncStore, } from "../../async/store";
import type { ConfigHandlerOpts, } from "../http-utils/handler-context";

/** Shared per-route options threaded into every split sub-plugin. */
export interface HandlerOpts extends ConfigHandlerOpts {
  /** Optional async request-result store; threaded through to routes that emit a requestId. */
  asyncStore?: AsyncStore;
}
