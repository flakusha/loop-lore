// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Pure, framework-agnostic multi-select helpers shared by chat/message/
 *  gallery/chat-list selection stores. No Alpine, no DOM. */

export interface SelectionResult {
  ids: string[];
  anchor: string | null;
}

export function reduceSelection(
  ids: readonly string[],
  anchor: string | null,
  visibleIds: readonly string[],
  shiftKey = false,
  clickedId?: string,
): SelectionResult {
  if (!clickedId) { return { ids: [...ids,], anchor, }; }

  const selected = new Set(ids,);
  if (shiftKey && anchor) {
    const from = visibleIds.indexOf(anchor,);
    const to = visibleIds.indexOf(clickedId,);
    if (from >= 0 && to >= 0) {
      const [lo, hi,] = from <= to ? [from, to,] : [to, from,];
      for (const id of visibleIds.slice(lo, hi + 1,)) { selected.add(id,); }
      return { ids: [...selected,], anchor, };
    }
  }

  if (selected.has(clickedId,)) { selected.delete(clickedId,); }
  else { selected.add(clickedId,); }

  return { ids: [...selected,], anchor: clickedId, };
}

export function selectAllVisible(visibleIds: readonly string[],): string[] {
  return [...new Set(visibleIds,),];
}

export function clearSelection(): string[] {
  return [];
}
