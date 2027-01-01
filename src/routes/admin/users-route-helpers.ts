// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { UserRole, } from "../../db/enums-core/users";
import { ADMIN_ROLES, } from "../../validation/schemas";

export const isRole = (r: string,): r is UserRole => (ADMIN_ROLES as readonly string[]).includes(r,);
