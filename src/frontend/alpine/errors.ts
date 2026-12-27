// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser-safe error-message helpers shared by the admin panels.
 */

import { t, } from "./i18n";
import { jsonParseOr, } from "./json";

/**
 * Read a server error message without swallowing the failure.
 * @param res - failed response
 * @param fallbackKey - translation key when the body has no message
 * @returns {Promise<string>}
 */
export async function errorFromResponse(res: Response, fallbackKey: string,): Promise<string> {
  const body = jsonParseOr<{ message?: string; error?: string }>(await res.text(), {},);
  return body.message ?? body.error ?? t(fallbackKey,); // i18n-dynamic-key
}
