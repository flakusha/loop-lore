// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import type { Db, } from "../../db";
import { toNumberOr, } from "../../utils/parse-number";

/**
 * Whether deleting `id` or moving it to `nextRole` would leave zero admins.
 * Shared by admin delete, admin role patch and the v1 user delete route.
 * @param database - user database
 * @param id - target user id
 * @param nextRole - role after the change; undefined means deletion
 * @returns true when the mutation must be refused
 */
export async function wouldRemoveLastAdmin(
  database: Db,
  id: string,
  nextRole?: string,
): Promise<boolean> {
  const target = await database
    .selectFrom("users",).select("role",).where("id", "=", id,).executeTakeFirst();

  if (!target || target.role !== "admin" || nextRole === "admin") { return false; }

  const remaining = await database.selectFrom("users",)
    .select(database.fn.count("id",).as("count",),)
    .where("role", "=", "admin",).where("id", "!=", id,).executeTakeFirst();

  if (!remaining) { return true; }
  // A count that is not a number is unknown, not "no other admins": an unknown
  // count must refuse the mutation instead of permitting the last admin to go.
  const remainingAdmins = toNumberOr(remaining.count, Number.NaN,);
  return !Number.isFinite(remainingAdmins,) || remainingAdmins === 0;
}
