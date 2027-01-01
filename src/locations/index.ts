// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Fractal Locations — Public API
 */
export { isFastTravelLocked, } from "./fast-travel";
export { ActorPositionService, } from "./positions";
export type { ActorPosition, } from "./positions";
export { TravelRouteService, } from "./routes";
export type { AddStopInput, CreateTravelRouteInput, } from "./routes";
export { TravelTickEngine, } from "./travel-engine";
export type { TickOptions, TickSummary, } from "./travel-engine";
export { LocationInsertError, LocationMoveError, LocationTreeService, } from "./tree";
export type {
  InsertLocationInput,
  LocationInsertReason,
  LocationMoveReason,
  LocationTreeBranch,
  LocationTreeNode,
} from "./tree";
