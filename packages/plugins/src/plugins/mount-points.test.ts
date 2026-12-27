// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Consumer-visible contract of the UI mount-point resolver (FEAT-050). */
import { describe, expect, test, } from "bun:test";
import { getComponentsForMountPoint, KNOWN_MOUNT_POINTS, } from "./mount-points";
import type { UIComponentDefinition, } from "./types";

const comp = (name: string, location: string,): UIComponentDefinition => ({
  type: "web",
  name,
  location,
});

describe("mount points", () => {
  test("returns only the components targeting the requested location", () => {
    const components = [
      comp("brand", "chat.header",),
      comp("presence", "chat.sidebar",),
      comp("quick-actions", "chat.composer",),
    ];
    expect(getComponentsForMountPoint(components, "chat.sidebar",).map((c,) => c.name,),)
      .toEqual(["presence",],);
  });

  test("keeps registration order within one location", () => {
    const components = [
      comp("second", "chat.header",),
      comp("first", "chat.header",),
      comp("elsewhere", "admin.dashboard",),
    ];
    expect(getComponentsForMountPoint(components, "chat.header",).map((c,) => c.name,),)
      .toEqual(["second", "first",],);
  });

  test("an unknown location resolves to an empty list, not an error", () => {
    expect(getComponentsForMountPoint([comp("x", "chat.header",),], "no.such.place",),)
      .toEqual([],);
    expect(getComponentsForMountPoint([], "chat.header",),).toEqual([],);
  });

  test("every known mount point resolves without special-casing", () => {
    for (const location of KNOWN_MOUNT_POINTS) {
      const components = KNOWN_MOUNT_POINTS.map((loc,) => comp(`c-${loc}`, loc,),);
      expect(getComponentsForMountPoint(components, location,).map((c,) => c.name,),)
        .toEqual([`c-${location}`,],);
    }
  });
});
