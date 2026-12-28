// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 65

import { msg, } from "./i18n/system-message";
import type { SystemMessageDescriptor, SystemMessageParam, } from "./registry";
import { reviewSections, } from "./review-i18n";

export interface ReviewIssue {
  field: string;
  /** English text (rides the action payload). */
  issue: string;
  severity: "warning" | "error" | "info";
  /** Catalog descriptor of `issue`; the report renders it per locale. */
  message?: SystemMessageDescriptor;
}

/**
 * Format a review report from issues.
 * Shared by character, world, and location review cases.
 * @param entityLabel - The entity kind label (a catalog descriptor)
 * @param entityName - The reviewed entity's name
 * @param issues - The issues found, grouped by severity
 * @returns The report's catalog descriptor
 */
export function formatReviewReport(
  entityLabel: SystemMessageParam,
  entityName: string,
  issues: ReviewIssue[],
): SystemMessageDescriptor {
  return issues.length === 0
    ? msg("assistant.review.okReport", { label: entityLabel, name: entityName, },)
    : msg("assistant.review.report", {
      label: entityLabel,
      name: entityName,
      ...reviewSections(issues,),
    },);
}
