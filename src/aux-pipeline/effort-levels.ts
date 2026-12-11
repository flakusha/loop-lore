// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The reasoning-effort wire vocabulary, shared by the generation and harness
 * legs and by their runtime validators. Dependency-free on purpose: the admin
 * wire schemas import it without pulling the classifier's decision client.
 */

/** llama.cpp per-request `reasoning_effort` level names. */
export const WIRE_EFFORT_LEVELS = ["none", "low", "medium", "high",] as const;

/** One wire effort level. */
export type WireEffortLevel = (typeof WIRE_EFFORT_LEVELS)[number];
