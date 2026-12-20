// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { formatSize, } from "./format-size";

describe("formatSize", () => {
  test("pins the B/KB/MB/GB/TB boundaries", () => {
    expect(formatSize(0,),).toBe("0 B",);
    expect(formatSize(1023,),).toBe("1023 B",);
    expect(formatSize(1024,),).toBe("1.0 KB",);
    // The KB branch renders up to one byte below a full MB.
    expect(formatSize(1_048_575,),).toBe("1024.0 KB",);
    expect(formatSize(1_048_576,),).toBe("1.0 MB",);
    expect(formatSize(1_073_741_823,),).toBe("1024.0 MB",);
    expect(formatSize(1_073_741_824,),).toBe("1.0 GB",);
    expect(formatSize(1_099_511_627_775,),).toBe("1024.0 GB",);
    expect(formatSize(1_099_511_627_776,),).toBe("1.0 TB",);
    expect(formatSize(1_125_899_906_842_624,),).toBe("1024.0 TB",);
  });

  test("renders invalid sizes as an em dash", () => {
    expect(formatSize(-1,),).toBe("—",);
    expect(formatSize(Number.NaN,),).toBe("—",);
    expect(formatSize(Number.POSITIVE_INFINITY,),).toBe("—",);
  });
});
