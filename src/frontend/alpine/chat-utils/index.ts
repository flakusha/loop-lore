// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { ChatState, } from "../types";
import { chatUtilsGallery, } from "./gallery";
import { computeGroupedMessages, } from "./grouped";
import { chatUtilsInteraction, } from "./interaction";
import { chatUtilsRender, } from "./render";
import { chatUtilsTime, } from "./time";

export { initAnonymousModeCheck, isAnonymousMode, } from "./anonymous";

export const chatUtils: Partial<ChatState> & ThisType<ChatState> = {
  ...chatUtilsTime,
  ...chatUtilsRender,
  ...chatUtilsInteraction,
  ...chatUtilsGallery,
  get groupedMessages() {
    return computeGroupedMessages(this,);
  },
};
