// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  getAdvertisedBind,
  resetAdvertisedBindForTests,
  setAdvertisedBind,
} from "./advertised-bind";

afterEach(() => {
  resetAdvertisedBindForTests();
},);

describe("advertised-bind store", () => {
  test("defaults to undefined before any listener publishes", () => {
    expect(getAdvertisedBind(),).toBeUndefined();
  });

  test("getAdvertisedBind returns the bind stored by setAdvertisedBind", () => {
    setAdvertisedBind({ httpPort: 4010, httpsPort: 8443, },);
    expect(getAdvertisedBind(),).toEqual({ httpPort: 4010, httpsPort: 8443, },);
  });

  test("setAdvertisedBind() with no bind clears the store", () => {
    setAdvertisedBind({ httpPort: 4010, },);
    setAdvertisedBind();
    expect(getAdvertisedBind(),).toBeUndefined();
  });

  test("resetAdvertisedBindForTests clears the store", () => {
    setAdvertisedBind({ httpPort: 4010, httpsPort: 8443, },);
    resetAdvertisedBindForTests();
    expect(getAdvertisedBind(),).toBeUndefined();
  });
});
