// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { applyDirection, getSavedLocale, } from "./i18n";

{
  // Never leave the literal "auto" sentinel in the DOM: resolve the effective
  // locale (explicit pin, else server-negotiated <html lang>, else browser).
  const locale = getSavedLocale();
  applyDirection(locale,);
  globalThis.currentLocale = locale;
}
