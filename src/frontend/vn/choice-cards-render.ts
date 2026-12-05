// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Choice card DOM rendering. */
import { t, } from "../alpine/i18n";
import type { VnChoice, } from "./choice-cards-state";
import { buildFreeformInput, } from "./freeform-input";

// ── Focus + live region ──────────────────────────────────────────────────────

/** Guarded focus read: minimal fake DOMs used in tests omit these surfaces. */
export function focusInsideContainer(container: HTMLElement,): HTMLElement | null {
  // Fake DOMs in VN unit tests omit activeElement; cast once, then guard at read.
  const doc = document as unknown as { activeElement?: HTMLElement | null };
  const active = doc.activeElement ?? null;
  const host = container as unknown as { contains?: (node: Node,) => boolean };
  if (!active || typeof host.contains !== "function" || !host.contains(active,)) { return null; }
  return active;
}

/** Put focus on the first enabled card, or the container when none remain. */
export function restoreCardFocus(
  container: HTMLElement,
  previous: HTMLElement | null,
  firstEnabled: HTMLElement | null,
): void {
  if (!previous) { return; }
  if (firstEnabled) {
    firstEnabled.focus();
    return;
  }

  container.tabIndex = -1;
  container.focus();
}

/** One persistent node across renders so AT keeps announcing on the same node. */
let choiceAnnouncer: HTMLElement | null = null;

/** */
function getChoiceAnnouncer(): HTMLElement {
  if (!choiceAnnouncer) {
    choiceAnnouncer = document.createElement("div",);
    choiceAnnouncer.className = "sr-only";
    choiceAnnouncer.setAttribute("aria-live", "polite",);
    choiceAnnouncer.setAttribute("aria-atomic", "true",);
  }

  return choiceAnnouncer;
}

/** Announce a choice outcome using existing locale keys only. */
export function announceChoice(
  kind: "selected" | "skipped" | "failed",
  label?: string,
): HTMLElement {
  const node = getChoiceAnnouncer();
  node.textContent = kind === "failed"
    ? t("toasts.failed",)
    : kind === "skipped"
    ? t("common.skip",)
    : `${t("common.success",)}: ${label ?? t("chats.bulkSelected",)}`;

  return node;
}

// ── Internal ────────────────────────────────────────────────────────────────

/**
 * @param container
 * @param choices
 * @param onSelect
 * @param onSkip - called with every available choice id when the skip button is clicked.
 * @param onCustomAction - called with the typed action when the "type your own" form is submitted.
 * @returns {void}
 */
export function renderChoiceCards(
  container: HTMLElement,
  choices: VnChoice[],
  onSelect: (id: string,) => void,
  onSkip?: (id: string,) => void,
  onCustomAction?: (text: string,) => void,
): void {
  if (!container) {
    return;
  }

  const available: VnChoice[] = [];
  const selected: VnChoice[] = [];
  for (const c of choices) {
    if (c.selected) {
      selected.push(c,);
    } else {
      available.push(c,);
    }
  }

  const previousFocus = focusInsideContainer(container,);

  container.replaceChildren();

  const choiceList = document.createElement("div",);
  choiceList.className = "vn-choice-list";
  let firstEnabled: HTMLElement | null = null;

  const renderCard = (choice: VnChoice, isSelected: boolean,) => {
    const card = document.createElement("button",);
    card.className = `vn-choice-card${isSelected ? " vn-choice-card--selected" : ""}`;
    card.type = "button";
    if (!isSelected && !firstEnabled) { firstEnabled = card; }

    const label = document.createElement("span",);
    label.className = "vn-choice-card__label";
    label.textContent = choice.label ?? choice.text;
    card.append(label,);

    if (choice.description) {
      const desc = document.createElement("span",);
      desc.className = "vn-choice-card__desc";
      desc.textContent = choice.description;
      card.append(desc,);
    }

    if (isSelected) {
      card.setAttribute("aria-pressed", "true",);
    }

    return card;
  };

  for (const c of available) {
    const card = renderCard(c, false,);
    card.addEventListener("click", () => {
      void onSelect(c.id,);
    },);

    choiceList.append(card,);
  }

  for (const c of selected) {
    const card = renderCard(c, true,);
    card.disabled = true;
    choiceList.append(card,);
  }

  container.append(choiceList,);

  // Skip control. Only rendered while something is still available — with
  // every card resolved there is no decision left to skip.
  if (available.length > 0 && onSkip) {
    const skip = document.createElement("button",);
    skip.className = "vn-choice-skip";
    skip.type = "button";
    skip.textContent = t("toasts.vnSkipChoice",);
    skip.addEventListener("click", () => {
      for (const c of available) {
        void onSkip(c.id,);
      }
    },);

    container.append(skip,);
  }

  // The custom-typeable affordance: while the scene still has an open
  // decision, the player can always type their own action instead of picking
  // any of the authored cards.
  if (available.length > 0 && onCustomAction) {
    container.append(buildFreeformInput({
      className: "vn-choice-freeform",
      placeholder: t("toasts.vnCustomActionPlaceholder",),
      sendLabel: t("toasts.vnCustomActionSend",),
      onSubmit: (text,) => {
        onCustomAction(text,);
      },
    },),);
  }

  // Fake DOMs in VN unit tests omit body; cast once, then guard at read.
  const doc = document as unknown as { body?: { append?: (node: Node,) => void } };
  if (doc.body && typeof doc.body.append === "function") { doc.body.append(getChoiceAnnouncer(),); }
  restoreCardFocus(container, previousFocus, firstEnabled,);
}
