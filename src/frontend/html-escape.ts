// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Frontend entry point for the canonical HTML escaper. The implementation is
 * runtime-pure and lives in `../utils/html-escape`; re-exported here for the
 * many frontend modules that already import this path.
 */
export { escapeCellOrUnknown, escapeHtml, } from "../utils/html-escape";
