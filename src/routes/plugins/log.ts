// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { getLogger, type Logger, } from "../../logger";

/** Logger bound to the plugins module namespace. */
export function log(): Logger {
  return getLogger().child({ module: "plugins", },);
}
