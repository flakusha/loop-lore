// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { formatSize, } from "./format-size";

describe("formatSize", () => {
  test("pins the B/KB/MB boundaries", () => {
    expect(formatSize(0,),).toBe("0 B",);
    expect(formatSize(1023,),).toBe("1023 B",);
    expect(formatSize(1024,),).toBe("1.0 KB",);
    // 1024.0 KB is the intended quirk of the canonical body: the KB branch
    // renders up to one byte below a full MB.
    expect(formatSize(1_048_575,),).toBe("1024.0 KB",);
    expect(formatSize(1_048_576,),).toBe("1.0 MB",);
  });
});
