import type { GeometryDataInterface } from "@small-world-machine/engine";
import {
  Color,
  Cube,
  Cylinder,
  LambertMaterial,
  Object3D,
  Octahedron,
  Sphere,
  StandardMaterial,
  Texture,
  WorldMaterial,
} from "@small-world-machine/engine";
import { createBuoyTexture, createWoodCrateTexture } from "./PoolTextures.js";

export type BarrelType = "hazard" | "oil" | "chemical";

/** Linear RGB, 0..1. */
export type Rgb = readonly [number, number, number];

/** Declarative description of one pool prop; `PoolProps.create` turns it into an Object3D. */
export type PropSpec =
  | { kind: "crate"; color?: Rgb }
  | { kind: "noir-crate" }
  | { kind: "ball"; color: Rgb; radius: number }
  | { kind: "debris"; color: Rgb; radius: number }
  | { kind: "volcanic-rock"; radius: number; emberColor?: Rgb; seed?: number }
  | { kind: "salt-crystal"; radius: number; seed?: number }
  | { kind: "crystal"; color: Rgb; radius: number; emissive?: number }
  | { kind: "barrel"; type: BarrelType }
  | { kind: "buoy"; bodyColor: Rgb; mastColor: Rgb }
  | { kind: "gear"; color: Rgb }
  | { kind: "pipe"; color: Rgb };

const BALL_BELT_COLOR = "#141416";
const BALL_BOTTOM_COLOR = "#ffffff";
const BARREL_SCALE = 0.82;

function toColor(rgb: Rgb): Color {
  return new Color(rgb[0], rgb[1], rgb[2]);
}

/** Recomputes area-weighted vertex normals from triangle indices (modifies `geometry.normals` in place). */
function recomputeVertexNormals(geometry: GeometryDataInterface): void {
  const vertices = geometry.vertices;
  const indices = geometry.indices;
  const vertexCount = vertices.length / 3;
  const normals =
    geometry.normals && geometry.normals.length === vertices.length
      ? geometry.normals
      : new Float32Array(vertices.length);
  normals.fill(0);

  if (indices) {
    for (let i = 0; i < indices.length; i += 3) {
      const i0 = indices[i]! * 3;
      const i1 = indices[i + 1]! * 3;
      const i2 = indices[i + 2]! * 3;
      const e1x = vertices[i1]! - vertices[i0]!;
      const e1y = vertices[i1 + 1]! - vertices[i0 + 1]!;
      const e1z = vertices[i1 + 2]! - vertices[i0 + 2]!;
      const e2x = vertices[i2]! - vertices[i0]!;
      const e2y = vertices[i2 + 1]! - vertices[i0 + 1]!;
      const e2z = vertices[i2 + 2]! - vertices[i0 + 2]!;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      normals[i0] = normals[i0]! + nx;
      normals[i0 + 1] = normals[i0 + 1]! + ny;
      normals[i0 + 2] = normals[i0 + 2]! + nz;
      normals[i1] = normals[i1]! + nx;
      normals[i1 + 1] = normals[i1 + 1]! + ny;
      normals[i1 + 2] = normals[i1 + 2]! + nz;
      normals[i2] = normals[i2]! + nx;
      normals[i2 + 1] = normals[i2 + 1]! + ny;
      normals[i2 + 2] = normals[i2 + 2]! + nz;
    }
  }

  for (let i = 0; i < vertexCount; i++) {
    const o = i * 3;
    const nx = normals[o]!;
    const ny = normals[o + 1]!;
    const nz = normals[o + 2]!;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) {
      normals[o] = nx / len;
      normals[o + 1] = ny / len;
      normals[o + 2] = nz / len;
    } else {
      normals[o] = 0;
      normals[o + 1] = 1;
      normals[o + 2] = 0;
    }
  }
  geometry.normals = normals;
}

/** Deterministic monochrome comic-ink crate texture (pure grayscale, zero brown chroma). */
function createNoirCrateTexture(): Texture {
  const size = 512;
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Texture.empty();

  const frameW = 74;
  const innerW = size - frameW * 2;
  const innerH = size - frameW * 2;

  // Recessed vertical monochrome planks
  const tones = ["#cfcfcf", "#a8a8a8", "#bdbdbd", "#949494", "#c7c7c7"];
  const plankW = innerW / tones.length;
  for (let i = 0; i < tones.length; i++) {
    const px = frameW + i * plankW;
    ctx.fillStyle = tones[i]!;
    ctx.fillRect(px, frameW, plankW, innerH);
    ctx.fillStyle = "#111113";
    if (i > 0) ctx.fillRect(px - 2, frameW, 4, innerH);

    // Subtle graphic ink hatching lines
    ctx.strokeStyle = "rgba(12, 12, 15, 0.28)";
    ctx.lineWidth = 1.5;
    for (let h = 1; h < 4; h++) {
      const lx = px + (plankW * h) / 4;
      ctx.beginPath();
      ctx.moveTo(lx, frameW + 8);
      ctx.lineTo(lx, frameW + innerH - 8);
      ctx.stroke();
    }
  }

  // Diagonal comic Z-brace
  ctx.save();
  ctx.beginPath();
  ctx.rect(frameW, frameW, innerW, innerH);
  ctx.clip();
  ctx.translate(frameW, frameW + innerH);
  ctx.rotate(Math.atan2(-innerH, innerW));
  const len = Math.hypot(innerW, innerH);
  ctx.fillStyle = "#0a0a0c";
  ctx.fillRect(-20, -34, len + 40, 76); // bold drop shadow offset
  ctx.fillStyle = "#dedede";
  ctx.fillRect(-20, -40, len + 40, 72);
  ctx.strokeStyle = "#0a0a0c";
  ctx.lineWidth = 5;
  ctx.strokeRect(-20, -40, len + 40, 72);
  ctx.restore();

  // Outer perimeter beams
  ctx.fillStyle = "#b5b5b5";
  ctx.fillRect(0, 0, size, frameW);
  ctx.fillRect(0, size - frameW, size, frameW);
  ctx.fillStyle = "#8a8a8a";
  ctx.fillRect(0, frameW, frameW, innerH);
  ctx.fillRect(size - frameW, frameW, frameW, innerH);

  // Heavy ink corner L-brackets
  const armL = 72;
  const armW = 20;
  const drawBracket = (cx: number, cy: number, sx: 1 | -1, sy: 1 | -1): void => {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(sx, sy);
    ctx.fillStyle = "#18181b";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(armL, 0);
    ctx.lineTo(armL, armW);
    ctx.lineTo(armW, armW);
    ctx.lineTo(armW, armL);
    ctx.lineTo(0, armL);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "#f2f2f2";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(armL - 14, armW * 0.5);
    ctx.arc(armL - 14, armW * 0.5, 3, 0, Math.PI * 2);
    ctx.moveTo(armW * 0.5, armL - 14);
    ctx.arc(armW * 0.5, armL - 14, 3, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };
  drawBracket(0, 0, 1, 1);
  drawBracket(size, 0, -1, 1);
  drawBracket(0, size, 1, -1);
  drawBracket(size, size, -1, -1);

  // Crisp comic ink borders
  ctx.strokeStyle = "#08080a";
  ctx.lineWidth = 7;
  ctx.strokeRect(3.5, 3.5, size - 7, size - 7);
  ctx.lineWidth = 5;
  ctx.strokeRect(frameW, frameW, innerW, innerH);

  return Texture.fromCanvas(canvas, {
    anisotropy: 16,
    generateMipmaps: true,
  });
}

/** Builds the crates, balls, rocks, crystals, barrels and industrial scrap that sit and float in the pools. */
export class PoolProps {
  private _crateTexture: Texture | undefined;
  private _noirCrateTexture: Texture | undefined;
  private readonly _buoyTextures: Map<string, Texture> = new Map();

  constructor(private readonly _barrelTemplates: Readonly<Record<BarrelType, Object3D>>) {}

  public create(spec: PropSpec): Object3D {
    switch (spec.kind) {
      case "crate":
        return this._makeCrate(spec.color);
      case "noir-crate":
        return this._makeNoirCrate();
      case "ball":
        return this._makeBall(toColor(spec.color), spec.radius);
      case "debris":
        return this._makeDebris(toColor(spec.color), spec.radius);
      case "volcanic-rock":
        return this._makeVolcanicRock(spec.radius, spec.emberColor, spec.seed ?? 1.0);
      case "salt-crystal":
        return this._makeSaltCrystal(spec.radius, spec.seed ?? 1.0);
      case "crystal":
        return this._makeCrystal(toColor(spec.color), spec.radius, spec.emissive ?? 0.65);
      case "barrel":
        return this._makeBarrel(spec.type);
      case "buoy":
        return this._makeMetallicBuoy(toColor(spec.bodyColor), toColor(spec.mastColor));
      case "gear":
        return this._makeIndustrialGear(toColor(spec.color));
      case "pipe":
        return this._makeIndustrialPipe(toColor(spec.color));
    }
  }

  private _makeCrate(rgb?: Rgb): Object3D {
    const crate = new Object3D("Crate");
    crate.geometry = new Cube({ size: 0.6 }).getGeometryData();
    crate.castShadow = true;
    crate.receiveShadow = true;
    this._crateTexture ??= createWoodCrateTexture();
    crate.material = new LambertMaterial({
      diffuseMap: this._crateTexture,
      color: rgb ? toColor(rgb) : Color.WHITE,
    });
    return crate;
  }

  private _makeNoirCrate(): Object3D {
    const crate = new Object3D("NoirCrate");
    crate.geometry = new Cube({ size: 0.6 }).getGeometryData();
    crate.castShadow = true;
    crate.receiveShadow = true;
    this._noirCrateTexture ??= createNoirCrateTexture();
    crate.material = new LambertMaterial({
      diffuseMap: this._noirCrateTexture,
      color: Color.WHITE,
    });
    return crate;
  }

  private _makeBall(color: Color, radius: number): Object3D {
    const ball = new Object3D("Ball");
    ball.geometry = new Sphere({
      radius,
      widthSegments: 24,
      heightSegments: 16,
    }).getGeometryData();
    ball.castShadow = true;
    ball.receiveShadow = true;
    const r = Math.round(color.r * 255);
    const g = Math.round(color.g * 255);
    const b = Math.round(color.b * 255);
    ball.material = new LambertMaterial({
      diffuseMap: this._getBuoyTexture(`rgb(${r},${g},${b})`),
    });
    // Tilted so the equator belt stays visible from the top-down camera instead of hiding at the silhouette.
    ball.rotation.set(1.0, -Math.PI / 2, 0.5);
    return ball;
  }

  private _getBuoyTexture(topColor: string): Texture {
    let texture = this._buoyTextures.get(topColor);
    if (undefined === texture) {
      texture = createBuoyTexture(topColor, BALL_BOTTOM_COLOR, BALL_BELT_COLOR);
      this._buoyTextures.set(topColor, texture);
    }
    return texture;
  }

  private _makeDebris(color: Color, radius: number): Object3D {
    const debris = new Object3D("Debris");
    debris.geometry = new Octahedron({ radius }).getGeometryData();
    debris.castShadow = true;
    debris.receiveShadow = true;
    debris.material = new WorldMaterial({ color });
    return debris;
  }

  /** Jagged displaced charcoal basalt boulder with optional faint ember glow. */
  private _makeVolcanicRock(radius: number, emberColor: Rgb | undefined, seed: number): Object3D {
    const rock = new Object3D("VolcanicRock");
    const geom = new Sphere({
      radius,
      widthSegments: 10,
      heightSegments: 8,
    }).getGeometryData();
    const vertices = geom.vertices;
    const invRadius = radius > 1e-6 ? 1.0 / radius : 0.0;
    for (let i = 0; i < vertices.length; i += 3) {
      const px = vertices[i]!;
      const py = vertices[i + 1]!;
      const pz = vertices[i + 2]!;
      const nx = px * invRadius;
      const ny = py * invRadius;
      const nz = pz * invRadius;
      // Direction-based noise keeps UV-seam vertices glued together with zero cracks.
      const ridge1 = Math.sin(nx * 3.7 + seed * 1.9) * Math.cos(ny * 4.3 - seed * 1.1);
      const ridge2 = Math.sin(nz * 5.1 + nx * 2.9 + seed * 2.7);
      const ridge3 = Math.cos((nx - ny + nz) * 6.3 + seed * 0.8);
      const disp = 1.0 + 0.19 * ridge1 + 0.11 * ridge2 + 0.06 * ridge3;
      vertices[i] = px * disp * 1.14;
      vertices[i + 1] = py * disp * 0.78;
      vertices[i + 2] = pz * disp * 1.04;
    }
    recomputeVertexNormals(geom);
    rock.geometry = geom;
    rock.castShadow = true;
    rock.receiveShadow = true;
    rock.material = new StandardMaterial({
      color: new Color(0.042, 0.038, 0.042),
      roughness: 0.95,
      metallic: 0.04,
      ...(emberColor
        ? {
            emissiveColor: toColor(emberColor),
            emissiveIntensity: 0.05,
          }
        : {}),
    });
    return rock;
  }

  /** Faceted halite salt-crystal cluster for the Dead Sea basin. */
  private _makeSaltCrystal(radius: number, seed: number): Object3D {
    const root = new Object3D("SaltCrystal");
    const mat = new StandardMaterial({
      color: new Color(0.92, 0.96, 0.94),
      roughness: 0.22,
      metallic: 0.05,
      emissiveColor: new Color(0.55, 0.78, 0.76),
      emissiveIntensity: 0.08,
    });
    const shardCount = 5;
    for (let i = 0; i < shardCount; i++) {
      const t = i / shardCount;
      const angle = t * Math.PI * 2 + seed * 0.9;
      const isCenter = i === 0;
      const height =
        radius * (isCenter ? 1.75 : 1.05 + 0.45 * Math.abs(Math.sin(seed * 2.1 + i * 1.7)));
      const baseR = radius * (isCenter ? 0.34 : 0.22);
      const shard = new Object3D(`SaltShard_${i}`);
      shard.geometry = new Cylinder({
        radiusTop: baseR * 0.35,
        radiusBottom: baseR,
        height,
        radialSegments: 6,
      }).getGeometryData();
      if (!isCenter) {
        const spread = radius * 0.36;
        shard.position.set(
          Math.cos(angle) * spread,
          height * 0.32 - radius * 0.25,
          Math.sin(angle) * spread,
        );
        shard.rotation.set(Math.sin(angle) * 0.48, angle, -Math.cos(angle) * 0.48);
      } else {
        shard.position.set(0, height * 0.36 - radius * 0.25, 0);
        shard.rotation.set(0.08 * Math.sin(seed), seed * 0.6, 0.08 * Math.cos(seed));
      }
      shard.castShadow = true;
      shard.receiveShadow = true;
      shard.material = mat;
      root.add(shard);
    }
    return root;
  }

  /** Faceted crystalline shard cluster with optional emissive accent. */
  private _makeCrystal(color: Color, radius: number, emissive: number): Object3D {
    const root = new Object3D("Crystal");
    const mat = new StandardMaterial({
      color,
      roughness: 0.16,
      metallic: 0.18,
      emissiveColor: color,
      emissiveIntensity: emissive,
    });
    const specs: ReadonlyArray<readonly [number, number, number, number, number, number]> = [
      [0, 0.08, 0, 0.05, 0.2, 0.04],
      [radius * 0.26, -0.02, radius * 0.14, 0.32, 0.9, -0.38],
      [-radius * 0.24, -0.04, -radius * 0.16, -0.36, -0.6, 0.28],
    ];
    for (let i = 0; i < specs.length; i++) {
      const [px, py, pz, rx, ry, rz] = specs[i]!;
      const scale = i === 0 ? 1.0 : i === 1 ? 0.68 : 0.56;
      const top = new Object3D(`CrystalShard_${i}`);
      top.geometry = new Cylinder({
        radiusTop: 0,
        radiusBottom: radius * 0.34 * scale,
        height: radius * 1.95 * scale,
        radialSegments: 6,
      }).getGeometryData();
      top.position.set(px, py + radius * 0.42 * scale, pz);
      top.rotation.set(rx, ry, rz);
      top.castShadow = true;
      top.receiveShadow = true;
      top.material = mat;
      root.add(top);

      if (i === 0) {
        const base = new Object3D("CrystalBase");
        base.geometry = new Cylinder({
          radiusTop: radius * 0.34,
          radiusBottom: 0,
          height: radius * 0.72,
          radialSegments: 6,
        }).getGeometryData();
        base.position.set(0, -radius * 0.36, 0);
        base.rotation.set(rx, ry, rz);
        base.castShadow = true;
        base.receiveShadow = true;
        base.material = mat;
        root.add(base);
      }
    }
    return root;
  }

  private _makeBarrel(type: BarrelType): Object3D {
    const barrel = this._barrelTemplates[type].clone();
    barrel.scale.set(BARREL_SCALE, BARREL_SCALE, BARREL_SCALE);
    barrel.castShadow = true;
    barrel.receiveShadow = true;
    return barrel;
  }

  private _makeMetallicBuoy(bodyColor: Color, mastColor: Color): Object3D {
    const root = new Object3D("MetallicBuoy");
    root.castShadow = true;
    root.receiveShadow = true;

    const sphere = new Object3D("BuoySphere");
    sphere.geometry = new Sphere({
      radius: 0.34,
      widthSegments: 16,
      heightSegments: 12,
    }).getGeometryData();
    sphere.castShadow = true;
    sphere.receiveShadow = true;
    sphere.material = new StandardMaterial({
      color: bodyColor,
      metallic: 0.72,
      roughness: 0.42,
    });
    root.add(sphere);

    const ring = new Object3D("BuoyRing");
    ring.geometry = new Cylinder({
      radiusTop: 0.37,
      radiusBottom: 0.37,
      height: 0.08,
      radialSegments: 16,
    }).getGeometryData();
    ring.castShadow = true;
    ring.receiveShadow = true;
    ring.material = new StandardMaterial({
      color: new Color(0.14, 0.14, 0.17),
      metallic: 0.85,
      roughness: 0.35,
    });
    root.add(ring);

    const mast = new Object3D("BuoyMast");
    mast.geometry = new Cylinder({
      radiusTop: 0.02,
      radiusBottom: 0.03,
      height: 0.35,
      radialSegments: 8,
    }).getGeometryData();
    mast.position.set(0, 0.4, 0);
    mast.castShadow = true;
    mast.receiveShadow = true;
    mast.material = new StandardMaterial({
      color: mastColor,
      metallic: 0.8,
      roughness: 0.38,
    });
    root.add(mast);

    return root;
  }

  private _makeIndustrialGear(color: Color): Object3D {
    const root = new Object3D("IndustrialGear");
    root.castShadow = true;
    root.receiveShadow = true;

    const gearMat = new StandardMaterial({
      color,
      metallic: 0.88,
      roughness: 0.32,
    });

    const hub = new Object3D("GearHub");
    hub.geometry = new Cylinder({
      radiusTop: 0.4,
      radiusBottom: 0.4,
      height: 0.12,
      radialSegments: 12,
    }).getGeometryData();
    hub.castShadow = true;
    hub.receiveShadow = true;
    hub.material = gearMat;
    root.add(hub);

    for (let i = 0; i < 6; i++) {
      const tooth = new Object3D(`Tooth_${i}`);
      tooth.geometry = new Cube({ size: 1 }).getGeometryData();
      tooth.scale.set(0.14, 0.12, 0.16);
      const angle = (i / 6) * Math.PI * 2;
      tooth.position.set(Math.cos(angle) * 0.42, 0, Math.sin(angle) * 0.42);
      tooth.rotation.y = -angle;
      tooth.castShadow = true;
      tooth.receiveShadow = true;
      tooth.material = gearMat;
      root.add(tooth);
    }
    return root;
  }

  private _makeIndustrialPipe(color: Color): Object3D {
    const root = new Object3D("IndustrialPipe");
    root.castShadow = true;
    root.receiveShadow = true;

    const pipeMat = new StandardMaterial({
      color,
      metallic: 0.85,
      roughness: 0.36,
    });
    const flangeMat = new StandardMaterial({
      color: new Color(0.18, 0.2, 0.22),
      metallic: 0.92,
      roughness: 0.28,
    });

    const pipe = new Object3D("PipeMain");
    pipe.geometry = new Cylinder({
      radiusTop: 0.2,
      radiusBottom: 0.2,
      height: 1.1,
      radialSegments: 14,
    }).getGeometryData();
    pipe.rotation.z = Math.PI * 0.5;
    pipe.castShadow = true;
    pipe.receiveShadow = true;
    pipe.material = pipeMat;
    root.add(pipe);

    const flange1 = new Object3D("Flange1");
    flange1.geometry = new Cylinder({
      radiusTop: 0.28,
      radiusBottom: 0.28,
      height: 0.08,
      radialSegments: 14,
    }).getGeometryData();
    flange1.position.set(-0.5, 0, 0);
    flange1.rotation.z = Math.PI * 0.5;
    flange1.castShadow = true;
    flange1.receiveShadow = true;
    flange1.material = flangeMat;
    root.add(flange1);

    const flange2 = new Object3D("Flange2");
    flange2.geometry = new Cylinder({
      radiusTop: 0.28,
      radiusBottom: 0.28,
      height: 0.08,
      radialSegments: 14,
    }).getGeometryData();
    flange2.position.set(0.5, 0, 0);
    flange2.rotation.z = Math.PI * 0.5;
    flange2.castShadow = true;
    flange2.receiveShadow = true;
    flange2.material = flangeMat;
    root.add(flange2);

    return root;
  }
}
