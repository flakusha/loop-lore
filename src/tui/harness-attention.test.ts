// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { formatHarnessAttention, } from "./app";

describe("formatHarnessAttention", () => {
  it("returns empty when nothing needs attention", () => {
    expect(formatHarnessAttention({ permissions: 0, queued: 0, escalations: 0, },),).toBe("",);
    expect(formatHarnessAttention({ permissions: undefined, queued: undefined, escalations: undefined, },),).toBe("",);
  });

  it("formats permission, queue and escalation counts", () => {
    expect(formatHarnessAttention({ permissions: 2, queued: 0, escalations: 0, },),).toBe("H:!perm2",);
    expect(formatHarnessAttention({ permissions: 0, queued: 3, escalations: 0, },),).toBe("H:q3",);
    expect(formatHarnessAttention({ permissions: 0, queued: 0, escalations: 1, },),).toBe("H:esc1",);
  });

  it("joins multiple attention signals", () => {
    expect(formatHarnessAttention({ permissions: 1, queued: 4, escalations: 2, },),).toBe("H:!perm1 q4 esc2",);
  });

  it("omits unknown probes but keeps known signals", () => {
    expect(formatHarnessAttention({ permissions: undefined, queued: 2, escalations: undefined, },),).toBe("H:q2",);
  });
});
