// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { asRecord, asString, } from "../../utils";
import type { HonkboxLicenseRow, } from "./capabilities";

export function asBool(value: unknown,): boolean {
  return value === true;
}

export function asNumber(value: unknown,): number {
  return typeof value === "number" && Number.isFinite(value,) ? value : 0;
}

export function asStringArray(value: unknown,): string[] {
  if (!Array.isArray(value,)) { return []; }
  const out: string[] = [];
  for (const entry of value) {
    const text = asString(entry,);
    if (text) { out.push(text,); }
  }

  return out;
}

export function asRecordArray(value: unknown,): Record<string, unknown>[] {
  if (!Array.isArray(value,)) { return []; }
  const out: Record<string, unknown>[] = [];
  for (const entry of value) {
    const obj = asRecord(entry,);
    if (obj) { out.push(obj,); }
  }

  return out;
}

/**
 * Map `licenses.rows` defensively: absent/non-array is empty, unknown fields ignored.
 * @param value - raw `licenses.rows` wire value
 * @returns curated license rows with only the advertised fields
 */
export function parseLicenseRows(value: unknown,): HonkboxLicenseRow[] {
  return asRecordArray(value,).map((row,) => {
    const licenseUrl = asString(row.license_url,);
    const territory = asString(row.territory,);
    const sourceUrl = asString(row.source_url,);
    const sha256 = asString(row.sha256,);
    const attributionText = asString(row.attribution_text,);
    return {
      license: asString(row.license,) ?? "",
      ...(licenseUrl ? { licenseUrl, } : {}),
      ...(territory ? { territory, } : {}),
      commercialTerms: asString(row.commercial_terms,) ?? "",
      gated: asBool(row.gated,),
      ...(sourceUrl ? { sourceUrl, } : {}),
      ...(sha256 ? { sha256, } : {}),
      ...(attributionText ? { attributionText, } : {}),
    };
  },);
}
