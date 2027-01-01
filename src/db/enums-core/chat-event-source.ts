// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Chat Location Events ──────────────────────────────────
/** Who or what triggered a chat location change (`chat_location_events.source`). */
export const EventSource = {
  Auto: "auto",
  Manual: "manual",
  Migration: "migration",
} as const;
export type EventSource = (typeof EventSource)[keyof typeof EventSource];
