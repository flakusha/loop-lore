// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { AvailableActor, ChatParticipant, } from "./chat-types/participants-state";

/** Memo entry for the participants-panel filtered getters, keyed on state identity. */
export interface FilteredMemo {
  participants: ChatParticipant[];
  availableActors: AvailableActor[];
  query: string;
  kind: string;
  memberKind: string;
  availableRows: AvailableActor[] | null;
  participantRows: ChatParticipant[] | null;
}
export const filteredMemo = new WeakMap<object, FilteredMemo>();

/**
 * Read or create this state object's memo entry.
 *
 * @param state Chat state owning the filtered getters.
 * @returns The entry for `state`.
 */
export function memoFor(state: object,): FilteredMemo {
  let memo = filteredMemo.get(state,);
  if (!memo) {
    memo = {
      participants: [],
      availableActors: [],
      query: "",
      kind: "",
      memberKind: "",
      availableRows: null,
      participantRows: null,
    };

    filteredMemo.set(state, memo,);
  }

  return memo;
}
