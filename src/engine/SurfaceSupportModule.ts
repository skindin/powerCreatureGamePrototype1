import { Arena, Wall } from "./Arena.js";
import { GameObject } from "./GameObject.js";

export interface SurfaceEvaluationResult {
  surfaceHeight: number;
  standingWall: Wall | null;
}

/**
 * Handles physical surface support queries, wall top layer detection,
 * contiguous platform traversal, and edge dismount freefall transitions.
 */
export class SurfaceSupportModule {
  /**
   * Determines the supporting surface elevation (floor z=0 or wall top z=wallHeight)
   * and current standing wall for an entity.
   */
  public static evaluateSupportingSurface(entity: GameObject, arena: Arena): SurfaceEvaluationResult {
    if (!entity.hasCollider || !entity.hasVerticalPosition || !arena.walls || arena.walls.length === 0) {
      return { surfaceHeight: 0, standingWall: null };
    }

    // Layer 2 threshold: entity is elevated to or resting on layer 2 (wall height)
    const isAtWallLayer =
      entity.position.z >= arena.wallHeight - 0.05 ||
      ((entity.supportingSurfaceHeight ?? 0) >= arena.wallHeight - 0.05 && entity.position.z >= arena.wallHeight - 0.2) ||
      entity.standingWall !== null;

    if (!isAtWallLayer) {
      return { surfaceHeight: 0, standingWall: null };
    }

    const char = entity.isCharacter ? (entity as any) : null;
    if (entity.verticalVelocity > 0.1 || entity.position.z > arena.wallHeight + 0.02) {
      entity.isDismountFreefall = false;
      if (char?.climbingModule) {
        char.climbingModule.isDismountFreefall = false;
      }
    }

    const isDismountFalling = Boolean(
      entity.isDismountFreefall ||
      char?.climbingModule?.isDismountFreefall
    );

    if (isDismountFalling) {
      // While in dismount freefall into gap or off wall: entity falls down to ground!
      return { surfaceHeight: 0, standingWall: null };
    }

    const supportRadius = entity.colliderRadius;

    if (!entity.isCharacter) {
      // Freebody object: supported if and only if its collider overlaps an active wall in arena
      const supportingWall = arena.getSupportingWall(entity.position.x, entity.position.y, supportRadius);
      if (supportingWall) {
        return { surfaceHeight: supportingWall.wallHeight, standingWall: supportingWall };
      }
      return { surfaceHeight: 0, standingWall: null };
    }

    if (entity.standingWall) {
      // Character standing on wall top:
      // Check if entity.standingWall still exists in arena (was not deleted)
      const wallStillExists =
        typeof arena.getWallById === "function"
          ? arena.getWallById(entity.standingWall!.id)
          : arena.walls.find((w) => w.id === entity.standingWall!.id);
      const touchesCurrent = wallStillExists
        ? arena.testWallOverlap(entity.position.x, entity.position.y, supportRadius, wallStillExists)
        : false;

      if (touchesCurrent && wallStillExists) {
        return { surfaceHeight: wallStillExists.wallHeight, standingWall: wallStillExists };
      }

      if (wallStillExists && char?.climbingModule?.dismountSuppressedUntilRelease) {
        return { surfaceHeight: wallStillExists.wallHeight, standingWall: wallStillExists };
      }

      // Check for contiguous wall platform transition using local spatial bounds
      let nextSupport: Wall | null = null;
      if (wallStillExists) {
        const pad = supportRadius + 0.05;
        if (typeof arena.forEachWallInBounds === "function") {
          arena.forEachWallInBounds(
            entity.position.x - pad,
            entity.position.y - pad,
            entity.position.x + pad,
            entity.position.y + pad,
            (wall) => {
              if (
                arena.areWallsContiguous(wallStillExists, wall) &&
                arena.testWallOverlap(entity.position.x, entity.position.y, supportRadius, wall)
              ) {
                nextSupport = wall;
                return true;
              }
              return false;
            }
          );
        } else {
          for (const wall of arena.walls) {
            if (
              arena.areWallsContiguous(wallStillExists, wall) &&
              arena.testWallOverlap(entity.position.x, entity.position.y, supportRadius, wall)
            ) {
              nextSupport = wall;
              break;
            }
          }
        }
      } else {
        // The wall the character was on was deleted: find any other active wall overlapping collider
        nextSupport = arena.getSupportingWall(entity.position.x, entity.position.y, supportRadius);
      }

      if (nextSupport) {
        return { surfaceHeight: nextSupport.wallHeight, standingWall: nextSupport };
      }

      // Left the contiguous platform or all supporting walls were deleted: fall into gap!
      entity.isDismountFreefall = true;
      if (char?.climbingModule) {
        char.climbingModule.isDismountFreefall = true;
      }
      return { surfaceHeight: 0, standingWall: null };
    }

    // standingWall not set yet: acquire if at/above wall height or resting/falling at wall height and not climbing
    if (
      !isDismountFalling &&
      !entity.isClimbing &&
      (entity.position.z >= arena.wallHeight ||
        (entity.verticalVelocity <= 0.5 &&
          (entity.position.z >= arena.wallHeight - 0.05 || (entity.supportingSurfaceHeight ?? 0) >= arena.wallHeight - 0.05)))
    ) {
      const wall = arena.getSupportingWall(entity.position.x, entity.position.y, supportRadius);
      if (wall) {
        return { surfaceHeight: wall.wallHeight, standingWall: wall };
      }
    }

    return { surfaceHeight: 0, standingWall: null };
  }
}
