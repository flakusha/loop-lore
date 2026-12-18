<!-- SPDX-License-Identifier: Apache-2.0-->
<!-- SPDX-FileCopyrightText: 2026 Loop Lore Contributors-->

# BUG: travel-route mutators not bound to path world (cross-world mutation)

**Status:** Not Started
**Priority:** high
**Effort:** Small
**Caveats:** security, authorization, TOCTOU, idempotency

**Summary:**

POST stops, POST attach, and DELETE attach on travel routes verify ownership of the path world only, never that the route/location belongs to that world. An owner of world A can insert stops into, rebind transport on, or detach transport from world B routes by passing A in the path with B ids. Distinct from Done BUG-travel-route-stop-delete-ignores-routeid-cross-world-idor.md, which fixed only the stop-DELETE leg.

**Context:**

Evidence (.tmp/research/gap-discover-r2-1210.md #5): src/routes/worlds/fractal-travel-routes.ts POST stops / POST attach check path-world ownership only; contrast fixed DELETE stops via getRoute(worldId, routeId) 404. Service checks only loc-vs-route world (src/locations/routes.ts). DELETE attach calls detachTransport ignoring _routeId, clearing any location current_route_id. Sources: .tmp/research/gap-discover-r2-1210.md, .tmp/intercom/FOLLOWUPS-research-1216.md S3, .tmp/intercom/FOLLOWUPS-hier-1216.md security section.

**Acceptance Criteria:**

- [ ] POST stops / POST attach / DELETE attach resolve route (and location) under the path world; foreign ids 404
- [ ] Cross-world regression tests per mutator (world A owner + world B route/location ids)
- [ ] Implementation complete
- [ ] Tests passing
- [ ] Documentation updated


git issue: 10e5704
