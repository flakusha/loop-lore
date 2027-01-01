// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Client-correctable provisioned-resource failure with an explicit HTTP status. */
export class ResourceRequestError extends Error {
  /** @param message - static domain message safe for the client
   * @param status - 400 for invalid input, 404 for unknown resources
   */
  constructor(message: string, readonly status: 400 | 404,) {
    super(message,);
    this.name = "ResourceRequestError";
  }
}
