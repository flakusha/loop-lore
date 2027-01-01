// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat transcript pane — a `ScrollView` with follow-tail scrolling plus the
 * `Focusable` surface Tab switches to (ScrollView itself is not focusable).
 * Arrow/Page/Home/End/g/G/u/d keys scroll while focused; y/Y copy and [/]
 * select messages through callbacks owned by ChatWidget.
 */

import { type Component, type Focusable, matchesKey, ScrollView, } from "../pi";
import { TRANSCRIPT_COPY_KEYS, } from "./transcript-copy";

/** */
export class TranscriptPane implements Component, Focusable {
  focused = false;
  readonly scroll: ScrollView;
  /** Called when a scroll-up key is pressed while already at the first row. */
  onReachTop?: () => void;
  /** Copy the selected (or latest assistant) message. */
  onCopyMessage?: () => void;
  /** Copy the user-visible transcript. */
  onCopyTranscript?: () => void;
  /** Select the older / newer message in the transcript. */
  onSelectPrevious?: () => void;
  onSelectNext?: () => void;
  /** Select the first / latest message (paired with g / G). */
  onSelectFirst?: () => void;
  onSelectLast?: () => void;
  /** Viewport height tracked from `setHeight` for half-page scrolling. */
  private height = 10;

  /** */
  constructor() {
    this.scroll = new ScrollView([], {
      height: 10,
      scrollbar: true,
      followTail: true,
      anchor: "end",
    },);
  }

  /**
   * @param height - viewport height for the next render
   */
  setHeight(height: number,): void {
    this.height = Math.max(1, Math.trunc(height,),);
    this.scroll.setHeight(height,);
  }

  /** @param width */
  render(width: number,): readonly string[] {
    return this.scroll.render(width,);
  }

  /**
   * Scroll and action keys while focused. Follow-tail re-engages when the
   * viewport is back at the tail, so scrolling up pauses auto-scroll and End
   * resumes it.
   * @param data - raw key data from pi-tui
   */
  handleInput(data: string,): void {
    const scroll = this.scroll;
    const offset = scroll.getScrollOffset();
    const up = matchesKey(data, "up",);
    const copyAction = TRANSCRIPT_COPY_KEYS[data];
    if (copyAction === "copyMessage") {
      this.onCopyMessage?.();
      return;
    }

    if (copyAction === "copyTranscript") {
      this.onCopyTranscript?.();
      return;
    }

    if (data === "[") {
      this.onSelectPrevious?.();
      return;
    }

    if (data === "]") {
      this.onSelectNext?.();
      return;
    }

    if (up) {
      scroll.setScrollOffset(offset - 1,);
    } else if (matchesKey(data, "down",)) {
      scroll.setScrollOffset(offset + 1,);
    } else if (matchesKey(data, "pageUp",)) {
      scroll.setScrollOffset(offset - 10,);
    } else if (matchesKey(data, "pageDown",)) {
      scroll.setScrollOffset(offset + 10,);
    } else if (matchesKey(data, "home",) || data === "g") {
      scroll.scrollToTop();
      this.onSelectFirst?.();
    } else if (matchesKey(data, "end",) || data === "G") {
      scroll.scrollToBottom();
      this.onSelectLast?.();
    } else if (data === "u") {
      scroll.setScrollOffset(offset - Math.max(1, Math.floor(this.height / 2,),),);
    } else if (data === "d") {
      scroll.setScrollOffset(offset + Math.max(1, Math.floor(this.height / 2,),),);
    }

    // Already at the oldest loaded row: the caller can pull the page above it.
    if (offset <= 0 && (up || matchesKey(data, "pageUp",) || matchesKey(data, "home",) || data === "g")) {
      this.onReachTop?.();
    }
  }
}
