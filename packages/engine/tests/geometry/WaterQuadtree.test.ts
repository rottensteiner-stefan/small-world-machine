import { describe, it, expect } from "vitest";
import { Camera } from "../../src/core/cameras/Camera.js";
import { PerspectiveProjection } from "../../src/math/projections/PerspectiveProjection.js";
import {
  WaterQuadtree,
  WaterTileEdge,
  buildWaterTileVariants,
} from "../../src/geometry/WaterQuadtree.js";

function edgeUsesOddVertices(
  indices: Uint16Array | Uint32Array,
  side: number,
  segments: number,
): boolean {
  const stride = segments + 1;
  for (let i = 0; i < indices.length; i++) {
    const vIdx = indices[i]!;
    const gx = vIdx % stride;
    const gz = Math.floor(vIdx / stride);
    if (side === 0 && gz === 0 && gx % 2 === 1) return true;
    if (side === 1 && gx === segments && gz % 2 === 1) return true;
    if (side === 2 && gz === segments && gx % 2 === 1) return true;
    if (side === 3 && gx === 0 && gz % 2 === 1) return true;
  }
  return false;
}

function assertBalancedAndStitched(
  quad: WaterQuadtree,
  worldSize: number,
  tileSegments: number,
): { pairsChecked: number; stitchedEdges: number } {
  const eps = 1e-4;
  const leaves = quad.root.children
    .filter((c) => c.isVisible)
    .map((leaf) => {
      const half = leaf.scale.x * 0.5;
      return {
        leaf,
        half,
        level: Math.round(Math.log2(worldSize / leaf.scale.x)),
        minX: leaf.position.x - half,
        maxX: leaf.position.x + half,
        minZ: leaf.position.z - half,
        maxZ: leaf.position.z + half,
      };
    });

  expect(leaves.length).toBeGreaterThan(0);
  let pairsChecked = 0;
  let stitchedEdges = 0;

  for (let i = 0; i < leaves.length; i++) {
    const a = leaves[i]!;
    const coarserSides: boolean[] = [false, false, false, false];
    for (let j = 0; j < leaves.length; j++) {
      if (i === j) continue;
      const b = leaves[j]!;
      const xOverlap = Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX);
      const zOverlap = Math.min(a.maxZ, b.maxZ) - Math.max(a.minZ, b.minZ);
      let side = -1;
      if (Math.abs(a.minZ - b.maxZ) < eps && xOverlap > eps)
        side = 0; // NORTH
      else if (Math.abs(a.maxX - b.minX) < eps && zOverlap > eps)
        side = 1; // EAST
      else if (Math.abs(a.maxZ - b.minZ) < eps && xOverlap > eps)
        side = 2; // SOUTH
      else if (Math.abs(a.minX - b.maxX) < eps && zOverlap > eps) side = 3; // WEST
      if (side < 0) continue;

      pairsChecked++;
      expect(Math.abs(a.level - b.level)).toBeLessThanOrEqual(1);
      if (b.level < a.level) {
        coarserSides[side] = true;
      }
    }

    const indices = a.leaf.geometry?.indices;
    expect(indices).toBeDefined();
    for (let side = 0; side < 4; side++) {
      const expectCoarse = coarserSides[side]!;
      if (expectCoarse) stitchedEdges++;
      expect(edgeUsesOddVertices(indices!, side, tileSegments)).toBe(!expectCoarse);
    }
  }

  return { pairsChecked, stitchedEdges };
}

describe("WaterQuadtree & Edge-Stitched Tile Variants", () => {
  it("builds all 16 watertight tile variants with strictly upward +Y triangle normals and Uint16 indices", () => {
    const variants = buildWaterTileVariants(16);
    expect(variants).toHaveLength(16);

    for (let mask = 0; mask < 16; mask++) {
      const geo = variants[mask]!;
      expect(geo.indices).toBeInstanceOf(Uint16Array);
      const verts = geo.vertices;
      const idx = geo.indices!;
      expect(idx.length % 3).toBe(0);

      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t]! * 3;
        const i1 = idx[t + 1]! * 3;
        const i2 = idx[t + 2]! * 3;
        const ax = verts[i0]!,
          az = verts[i0 + 2]!;
        const bx = verts[i1]!,
          bz = verts[i1 + 2]!;
        const cx = verts[i2]!,
          cz = verts[i2 + 2]!;

        // 2D XZ determinant > 0 proves strictly upward +Y CCW winding (no degenerate/flipped tris).
        const detY = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
        expect(detY).toBeGreaterThan(0);

        // Coarse edges must omit odd boundary vertices so T-junction cracks cannot form.
        for (const vIdx of [idx[t]!, idx[t + 1]!, idx[t + 2]!]) {
          const gx = vIdx % 17;
          const gz = Math.floor(vIdx / 17);
          if ((mask & WaterTileEdge.NORTH) !== 0 && gz === 0) expect(gx % 2).toBe(0);
          if ((mask & WaterTileEdge.EAST) !== 0 && gx === 16) expect(gz % 2).toBe(0);
          if ((mask & WaterTileEdge.SOUTH) !== 0 && gz === 16) expect(gx % 2).toBe(0);
          if ((mask & WaterTileEdge.WEST) !== 0 && gx === 0) expect(gz % 2).toBe(0);
        }
      }
    }
  });

  it("enforces 2:1 balance invariant and crack-free edge masks while frustum-culling offscreen quadrants", () => {
    const quad = new WaterQuadtree({
      worldSize: 4096,
      maxLevel: 6,
      tileSegments: 16,
      lodDistanceFactor: 2.0,
      followCamera: false,
      frustumCulling: true,
    });

    const cam = new Camera(new PerspectiveProjection({ fov: Math.PI / 3, near: 0.5, far: 5000 }));
    cam.position.set(120, 45, 250);
    cam.target.set(120, 0, -500);
    cam.updateViewMatrix();
    cam.updateProjectionMatrix();

    const stats = quad.update(cam);
    expect(stats.activeLeafCount).toBeGreaterThan(0);
    expect(stats.activeTriangleCount).toBeGreaterThan(0);

    // Frustum culling should reduce active leaves well below full unculled fanout while keeping near detail.
    const visibleLeaves = quad.root.children.filter((c) => c.isVisible);
    expect(visibleLeaves.length).toBe(stats.activeLeafCount);

    // Every visible tile's scale must stay within quadtree hierarchy power-of-two sizes.
    const minTileSize = 4096 / (1 << 6);
    const sizes = visibleLeaves.map((c) => c.scale.x);
    expect(Math.min(...sizes)).toBe(minTileSize);
    expect(Math.max(...sizes)).toBeGreaterThan(minTileSize);

    // Verify true 2:1 balance and exact N/E/S/W edge-mask stitching on full unculled domains,
    // including an off-center corner camera position that stresses child-boundary transitions.
    const full = new WaterQuadtree({
      worldSize: 4096,
      maxLevel: 5,
      tileSegments: 16,
      lodDistanceFactor: 1.5,
      followCamera: false,
      frustumCulling: false,
      maxActiveLeaves: 1024,
    });
    for (const [cx, cy, cz] of [
      [120, 45, 250],
      [192, 10, 192],
      [-511, 2, -511],
    ] as const) {
      cam.position.set(cx, cy, cz);
      cam.target.set(cx, 0, cz - 200);
      cam.updateViewMatrix();
      const s = full.update(cam);
      expect(s.balanceAborted).toBe(0);
      expect(s.leavesDropped).toBe(0);
      const checked = assertBalancedAndStitched(full, 4096, 16);
      expect(checked.pairsChecked).toBeGreaterThan(0);
      expect(checked.stitchedEdges).toBeGreaterThan(0);
    }
  });

  it("produces fewer triangles than an unculled run and reuses pooled Object3D children without growing children", () => {
    const cam = new Camera(new PerspectiveProjection({ fov: Math.PI / 3, near: 0.5, far: 5000 }));
    cam.position.set(0, 30, 0);
    cam.target.set(0, 0, -200);
    cam.updateViewMatrix();
    cam.updateProjectionMatrix();

    const unculled = new WaterQuadtree({
      worldSize: 4096,
      maxLevel: 5,
      frustumCulling: false,
      followCamera: true,
    });
    const culled = new WaterQuadtree({
      worldSize: 4096,
      maxLevel: 5,
      frustumCulling: true,
      followCamera: true,
    });

    const sUnculled = unculled.update(cam);
    const sCulled = culled.update(cam);
    expect(sCulled.activeLeafCount).toBeLessThan(sUnculled.activeLeafCount);

    const poolCountBefore = culled.root.children.length;
    cam.position.set(500, 30, -300);
    cam.target.set(500, 0, -600);
    cam.updateViewMatrix();
    culled.update(cam);
    expect(culled.root.children.length).toBe(poolCountBefore);
  });

  it("returns identical stats reference across frames (zero allocs) and flags pool exhaustion (F38)", () => {
    const cam = new Camera(new PerspectiveProjection({ fov: Math.PI / 3, near: 0.5, far: 5000 }));
    cam.position.set(0, 30, 0);
    cam.target.set(0, 0, -200);
    cam.updateViewMatrix();
    cam.updateProjectionMatrix();

    const quad = new WaterQuadtree({
      worldSize: 4096,
      maxLevel: 4,
      lodDistanceFactor: 2.2,
      frustumCulling: false,
      maxActiveLeaves: 16, // Constrained leaf pool strictly below active leaf demand
    });

    const s1 = quad.update(cam);
    const s2 = quad.update(cam);
    // 1. Zero-GC invariant: exactly the same object reference returned across frames
    expect(s1).toBe(s2);
    expect(s1.balanceAborted).toBe(0);
    expect(s1.activeLeafCount).toBe(16);
    expect(s1.leavesDropped).toBeGreaterThan(0);
  });
});
