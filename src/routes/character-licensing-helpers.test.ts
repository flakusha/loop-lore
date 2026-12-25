// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct tests for licensing helpers: boolean-to-integer conversion and
 * composing a license history row from an existing row plus a partial body.
 */
import { describe, expect, test, } from "bun:test";

import { LicenseType, } from "../db/enums";
import { booleanToInt, composeLicenseRow, } from "./character-licensing-helpers";

const EXISTING = {
  license_type: LicenseType.CcBy,
  custom_license_text: "existing text",
  attribution: "Existing Author",
  allow_derivatives: 1,
  allow_commercial: 1,
  share_alike: 0,
};

describe("booleanToInt", () => {
  test("maps booleans to 1 and 0 regardless of the fallback", () => {
    expect(booleanToInt(true, 7,),).toBe(1,);
    expect(booleanToInt(false, 7,),).toBe(0,);
    expect(booleanToInt(true, 0,),).toBe(1,);
    expect(booleanToInt(false, 1,),).toBe(0,);
  });

  test("returns the fallback for undefined", () => {
    expect(booleanToInt(undefined, 0,),).toBe(0,);
    expect(booleanToInt(undefined, 1,),).toBe(1,);
    expect(booleanToInt(undefined, 5,),).toBe(5,);
  });
});

describe("composeLicenseRow", () => {
  test("uses insertion defaults when no existing row and no body", () => {
    expect(composeLicenseRow(undefined, {},),).toEqual({
      license_type: LicenseType.Proprietary,
      custom_license_text: null,
      attribution: null,
      allow_derivatives: 1,
      allow_commercial: 0,
      share_alike: 0,
    },);
  });

  test("applies every supplied body field when no existing row", () => {
    expect(
      composeLicenseRow(undefined, {
        license_type: LicenseType.CcByNcSa,
        custom_license_text: "custom terms",
        attribution: "Ada",
        allow_derivatives: false,
        allow_commercial: true,
        share_alike: true,
      },),
    ).toEqual({
      license_type: LicenseType.CcByNcSa,
      custom_license_text: "custom terms",
      attribution: "Ada",
      allow_derivatives: 0,
      allow_commercial: 1,
      share_alike: 1,
    },);
  });

  test("maps explicit false booleans to 0 without falling back to defaults", () => {
    const row = composeLicenseRow(undefined, {
      allow_derivatives: false,
      allow_commercial: false,
      share_alike: false,
    },);

    expect(row.allow_derivatives,).toBe(0,);
    expect(row.allow_commercial,).toBe(0,);
    expect(row.share_alike,).toBe(0,);
  });

  test("inherits every existing field for an empty update body", () => {
    expect(composeLicenseRow(EXISTING, {},),).toEqual({
      license_type: LicenseType.CcBy,
      custom_license_text: "existing text",
      attribution: "Existing Author",
      allow_derivatives: 1,
      allow_commercial: 1,
      share_alike: 0,
    },);
  });

  test("overrides only the fields present in the body", () => {
    expect(
      composeLicenseRow(EXISTING, {
        license_type: LicenseType.Custom,
        attribution: "New Author",
        allow_derivatives: false,
        allow_commercial: false,
        share_alike: true,
      },),
    ).toEqual({
      license_type: LicenseType.Custom,
      custom_license_text: "existing text",
      attribution: "New Author",
      allow_derivatives: 0,
      allow_commercial: 0,
      share_alike: 1,
    },);
  });

  test("keeps existing integer flags when boolean body fields are omitted", () => {
    const row = composeLicenseRow(EXISTING, { license_type: LicenseType.Cc0, },);
    expect(row,).toEqual({
      license_type: LicenseType.Cc0,
      custom_license_text: "existing text",
      attribution: "Existing Author",
      allow_derivatives: 1,
      allow_commercial: 1,
      share_alike: 0,
    },);
  });
});
