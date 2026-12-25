// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  createSharedAdmissionBudget,
  resetSharedAdmissionBudget,
  SHARED_ADMISSION_CEILING_ENV,
  sharedAdmissionBudget,
} from "./shared-admission-budget";

afterEach(() => {
  delete process.env[SHARED_ADMISSION_CEILING_ENV];
  resetSharedAdmissionBudget();
},);

describe("sharedAdmissionBudget", () => {
  test("enforces one ceiling across independent domains and releases idempotently", () => {
    const budget = createSharedAdmissionBudget(2,);
    const harness = budget.tryAcquire();
    const worktree = budget.tryAcquire();

    expect(budget.inUse,).toBe(2,);
    expect(budget.tryAcquire(),).toBeNull();
    worktree?.release();
    worktree?.release();
    expect(budget.inUse,).toBe(1,);

    const backend = budget.tryAcquire();
    expect(backend,).not.toBeNull();
    harness?.release();
    backend?.release();
    expect(budget.inUse,).toBe(0,);
  });

  test("an unset or non-positive ceiling leaves every caller unthrottled", () => {
    for (const ceiling of [undefined, 0, -1,]) {
      const budget = createSharedAdmissionBudget(ceiling,);
      expect(budget.ceiling,).toBeUndefined();
      const a = budget.tryAcquire();
      const b = budget.tryAcquire();
      expect(a,).not.toBeNull();
      expect(b,).not.toBeNull();
      expect(budget.inUse,).toBe(0,);
    }
  });

  test("the process-wide singleton reads the operator ceiling once", () => {
    process.env[SHARED_ADMISSION_CEILING_ENV] = "1";
    const shared = sharedAdmissionBudget();
    expect(shared.ceiling,).toBe(1,);
    expect(shared.tryAcquire(),).not.toBeNull();
    expect(shared.tryAcquire(),).toBeNull();
    process.env[SHARED_ADMISSION_CEILING_ENV] = "9";
    expect(sharedAdmissionBudget(),).toBe(shared,);
    expect(shared.ceiling,).toBe(1,);
  });
});
