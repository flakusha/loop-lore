// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Client-correctable craft failure with an explicit HTTP status. */
export class CraftValidationError extends Error {
  /** @param message - static domain message safe for the client
   * @param status - 400 for invalid request state, 404 for missing entities
   */
  constructor(message: string, readonly status: 400 | 404,) {
    super(message,);
    this.name = "CraftValidationError";
  }
}
