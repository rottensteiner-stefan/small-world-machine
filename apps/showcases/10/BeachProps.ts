import {
  Barrel,
  Color,
  Disk,
  HollowCylinder,
  Object3D,
  StandardMaterial,
  Texture,
  TextureWrap,
} from "@small-world-machine/engine";

type FloorSampler = (lx: number, lz: number, halfInner: number) => number;

const BARREL_HEIGHT = 0.94;
const BARREL_HALF_HEIGHT = BARREL_HEIGHT / 2;
const BARREL_RADIUS_MIDDLE = 0.35;
const BARREL_RADIUS_ENDS = 0.285;
const BARREL_SEGMENTS = 24;
const STAVE_COUNT = 16;
const HOOP_HEIGHT = 0.052;
const HOOP_OFFSETS_Y: readonly number[] = [-0.405, -0.165, 0.165, 0.405];

interface BarrelPlacement {
  name: string;
  x: number;
  z: number;
  /** Center height offset above the local sand floor (controls how deep the barrel is buried). */
  yOffset: number;
  rotation: readonly [number, number, number];
}

const BEACH_BARRELS: readonly BarrelPlacement[] = [
  // Lying barrel washed into the curving wet-sand shoreline SE of the palm (~45% buried).
  {
    name: "RumBarrel_WashedLying",
    x: 4.88,
    z: -2.45,
    yOffset: 0.02,
    rotation: [1.46, -0.62, 0.2],
  },
  // Tilted semi-upright barrel leaning into the lapping surf WNW of the palm (~35% buried).
  {
    name: "RumBarrel_Tilted",
    x: 3.16,
    z: -4.92,
    yOffset: 0.18,
    rotation: [0.46, 0.72, 0.22],
  },
];

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise2D(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  return lerp(
    lerp(hash2D(ix, iy), hash2D(ix + 1, iy), ux),
    lerp(hash2D(ix, iy + 1), hash2D(ix + 1, iy + 1), ux),
    uy,
  );
}

function fbm2D(x: number, y: number): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1.0;
  for (let i = 0; i < 4; i++) {
    value += amp * valueNoise2D(x * freq, y * freq);
    freq *= 2.04;
    amp *= 0.5;
  }
  return value;
}

function buildNormalCanvas(
  heights: Float32Array,
  width: number,
  height: number,
  strength: number,
  wrap: boolean,
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return canvas;

  const img = ctx.createImageData(width, height);
  const data = img.data;
  const sample = (x: number, y: number): number => {
    const sx = wrap ? (x + width) % width : Math.max(0, Math.min(width - 1, x));
    const sy = wrap ? (y + height) % height : Math.max(0, Math.min(height - 1, y));
    return heights[sy * width + sx]!;
  };

  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const dx = (sample(px + 1, py) - sample(px - 1, py)) * strength;
      const dy = (sample(px, py + 1) - sample(px, py - 1)) * strength;
      const nx = -dx;
      const ny = dy;
      const nz = 1.0;
      const inv = 1.0 / Math.hypot(nx, ny, nz);
      const idx = (py * width + px) * 4;
      data[idx] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function createCanvasTexture(
  canvas: HTMLCanvasElement,
  wrap: TextureWrap,
  anisotropy: number,
): Texture {
  return Texture.fromCanvas(canvas, {
    generateMipmaps: true,
    anisotropy,
    addressModeU: wrap,
    addressModeV: wrap,
  });
}

/** Stamps a distressed chalky-cream `XXX` stencil onto an image buffer via an offscreen mask. */
function stampDistressedTripleX(
  diffData: Uint8ClampedArray,
  roughData: Uint8ClampedArray,
  width: number,
  height: number,
  centers: ReadonlyArray<readonly [number, number]>,
  fontSizePx: number,
): void {
  const maskCanvas = document.createElement("canvas");
  maskCanvas.width = width;
  maskCanvas.height = height;
  const mctx = maskCanvas.getContext("2d");
  if (!mctx) return;

  mctx.clearRect(0, 0, width, height);
  mctx.fillStyle = "#ffffff";
  mctx.textAlign = "center";
  mctx.textBaseline = "middle";
  mctx.font = `900 ${fontSizePx}px Georgia, "Times New Roman", serif`;

  for (const [cx, cy] of centers) {
    mctx.save();
    mctx.translate(cx, cy);
    // Slight hand-painted slant keeps the stencil authentic rather than sterile.
    mctx.rotate(-0.04);
    mctx.fillText("XXX", 0, 0);
    mctx.restore();
  }

  const mask = mctx.getImageData(0, 0, width, height).data;
  for (let py = 0; py < height; py++) {
    for (let px = 0; px < width; px++) {
      const idx = (py * width + px) * 4;
      const stencil = mask[idx + 3]! / 255;
      if (stencil < 0.05) continue;

      // Wear away paint selectively along weathered wood grain and saltwater scuffs.
      const wear = fbm2D(px * 0.095 + 11.3, py * 0.045 - 4.7);
      const chip = hash2D(px * 0.71, py * 0.71);
      const paint = clamp01(stencil * smoothstep(0.18, 0.5, wear + (chip - 0.5) * 0.22) * 0.96);
      if (paint <= 0.01) continue;

      diffData[idx] = Math.round(lerp(diffData[idx]!, 244, paint));
      diffData[idx + 1] = Math.round(lerp(diffData[idx + 1]!, 236, paint));
      diffData[idx + 2] = Math.round(lerp(diffData[idx + 2]!, 214, paint));

      const roughByte = Math.round(lerp(roughData[idx]!, 238, paint * 0.7));
      roughData[idx] = roughByte;
      roughData[idx + 1] = roughByte;
      roughData[idx + 2] = roughByte;
    }
  }
}

function createBarrelStaveMaterial(): StandardMaterial {
  const size = 512;
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = size;
  diffCanvas.height = size;
  const diffCtx = diffCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d");
  const heights = new Float32Array(size * size);

  if (diffCtx && roughCtx) {
    const diffImg = diffCtx.createImageData(size, size);
    const roughImg = roughCtx.createImageData(size, size);
    const dd = diffImg.data;
    const rd = roughImg.data;

    // `Barrel.ts` sets v=0 at top (+hh) and v=1 at bottom (-hh).
    const hoopVs = HOOP_OFFSETS_Y.map((y) => (BARREL_HALF_HEIGHT - y) / BARREL_HEIGHT);

    for (let py = 0; py < size; py++) {
      const v = (py + 0.5) / size;
      let hoopAO = 0;
      for (const hv of hoopVs) {
        const d = Math.abs(v - hv);
        hoopAO = Math.max(hoopAO, 1.0 - smoothstep(0.025, 0.068, d));
      }
      const dampBase = smoothstep(0.58, 0.98, v);

      for (let px = 0; px < size; px++) {
        const u = (px + 0.5) / size;
        const staveCoord = u * STAVE_COUNT;
        const staveIdx = Math.floor(staveCoord);
        const staveLocal = staveCoord - staveIdx;
        const seamDist = Math.min(staveLocal, 1.0 - staveLocal);
        const seam = 1.0 - smoothstep(0.0, 0.065, seamDist);

        const staveTint = hash2D(staveIdx * 3.7, 9.1);
        const grain = fbm2D(u * 48.0 + staveIdx * 5.1, v * 5.5 + staveTint * 4.0);
        const fine = valueNoise2D(u * 130.0, v * 16.0);
        const streaks = 0.5 + 0.5 * Math.sin(staveLocal * 18.0 + grain * 6.5);

        // Aged driftwood-oak planks: sunlit weathered brown with greyed salt-bleached staves.
        let r =
          lerp(132, 174, staveTint) + (grain - 0.5) * 32 + (streaks - 0.5) * 14 + (fine - 0.5) * 10;
        let g =
          lerp(94, 128, staveTint) + (grain - 0.5) * 24 + (streaks - 0.5) * 10 + (fine - 0.5) * 8;
        let b =
          lerp(60, 86, staveTint) + (grain - 0.5) * 16 + (streaks - 0.5) * 8 + (fine - 0.5) * 6;

        // Slight sun-bleached silvering along exposed upper staves.
        const saltBleach = (1.0 - dampBase) * smoothstep(0.42, 0.85, grain) * 0.24;
        r = lerp(r, 150, saltBleach);
        g = lerp(g, 134, saltBleach);
        b = lerp(b, 112, saltBleach);

        // Darken seams, iron-oxide hoop stains, and wet lower wood.
        const darken = 1.0 - seam * 0.62 - hoopAO * 0.34 - dampBase * 0.24;
        r *= darken;
        g *= darken;
        b *= darken;

        const idx = (py * size + px) * 4;
        dd[idx] = Math.round(Math.max(0, Math.min(255, r)));
        dd[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        dd[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        dd[idx + 3] = 255;

        const rough = clamp01(0.86 - dampBase * 0.24 + seam * 0.1 + (grain - 0.5) * 0.08);
        const roughByte = Math.round(rough * 255);
        rd[idx] = roughByte;
        rd[idx + 1] = roughByte;
        rd[idx + 2] = roughByte;
        rd[idx + 3] = 255;

        heights[py * size + px] = 0.5 + grain * 0.32 + streaks * 0.12 - seam * 0.72;
      }
    }

    // Paint weathered XXX horizontally on opposing bellies (u=0.25/+X and u=0.75/-X, v=0.5).
    stampDistressedTripleX(
      dd,
      rd,
      size,
      size,
      [
        [size * 0.25, size * 0.5],
        [size * 0.75, size * 0.5],
      ],
      64,
    );

    diffCtx.putImageData(diffImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
  }

  const normalCanvas = buildNormalCanvas(heights, size, size, 4.2, true);
  return new StandardMaterial({
    diffuseMap: createCanvasTexture(diffCanvas, TextureWrap.REPEAT, 8),
    normalMap: createCanvasTexture(normalCanvas, TextureWrap.REPEAT, 8),
    roughnessMap: createCanvasTexture(roughCanvas, TextureWrap.REPEAT, 4),
    roughness: 1.0,
    metallic: 0.0,
    color: Color.WHITE,
  });
}

function createBarrelHeadMaterial(): StandardMaterial {
  const size = 256;
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = size;
  diffCanvas.height = size;
  const diffCtx = diffCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = size;
  roughCanvas.height = size;
  const roughCtx = roughCanvas.getContext("2d");
  const heights = new Float32Array(size * size);

  if (diffCtx && roughCtx) {
    const diffImg = diffCtx.createImageData(size, size);
    const roughImg = roughCtx.createImageData(size, size);
    const dd = diffImg.data;
    const rd = roughImg.data;

    for (let py = 0; py < size; py++) {
      const v = (py + 0.5) / size;
      const boardCoord = v * 5.0;
      const boardIdx = Math.floor(boardCoord);
      const boardLocal = boardCoord - boardIdx;
      const seam = 1.0 - smoothstep(0.0, 0.055, Math.min(boardLocal, 1.0 - boardLocal));
      const boardTint = hash2D(boardIdx * 4.3, 2.7);

      for (let px = 0; px < size; px++) {
        const u = (px + 0.5) / size;
        const dist = Math.hypot(u - 0.5, v - 0.5) * 2.0;
        const chimeAO = smoothstep(0.76, 1.0, dist);
        const grain = fbm2D(u * 4.5 + boardTint * 3.0, v * 34.0);

        let r = lerp(128, 166, boardTint) + (grain - 0.5) * 26;
        let g = lerp(90, 120, boardTint) + (grain - 0.5) * 20;
        let b = lerp(56, 78, boardTint) + (grain - 0.5) * 14;

        const darken = 1.0 - seam * 0.58 - chimeAO * 0.36;
        r *= darken;
        g *= darken;
        b *= darken;

        const idx = (py * size + px) * 4;
        dd[idx] = Math.round(Math.max(0, Math.min(255, r)));
        dd[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        dd[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        dd[idx + 3] = 255;

        const roughByte = Math.round(clamp01(0.84 + seam * 0.1 + (grain - 0.5) * 0.08) * 255);
        rd[idx] = roughByte;
        rd[idx + 1] = roughByte;
        rd[idx + 2] = roughByte;
        rd[idx + 3] = 255;

        heights[py * size + px] = 0.5 + grain * 0.35 - seam * 0.65;
      }
    }

    stampDistressedTripleX(dd, rd, size, size, [[size * 0.5, size * 0.5]], 74);

    diffCtx.putImageData(diffImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
  }

  const normalCanvas = buildNormalCanvas(heights, size, size, 3.6, false);
  return new StandardMaterial({
    diffuseMap: createCanvasTexture(diffCanvas, TextureWrap.CLAMP_TO_EDGE, 4),
    normalMap: createCanvasTexture(normalCanvas, TextureWrap.CLAMP_TO_EDGE, 4),
    roughnessMap: createCanvasTexture(roughCanvas, TextureWrap.CLAMP_TO_EDGE, 4),
    roughness: 1.0,
    metallic: 0.0,
    color: Color.WHITE,
  });
}

function createRustedIronMaterial(): StandardMaterial {
  const width = 256;
  const height = 64;
  const diffCanvas = document.createElement("canvas");
  diffCanvas.width = width;
  diffCanvas.height = height;
  const diffCtx = diffCanvas.getContext("2d");

  const roughCanvas = document.createElement("canvas");
  roughCanvas.width = width;
  roughCanvas.height = height;
  const roughCtx = roughCanvas.getContext("2d");
  const heights = new Float32Array(width * height);

  if (diffCtx && roughCtx) {
    const diffImg = diffCtx.createImageData(width, height);
    const roughImg = roughCtx.createImageData(width, height);
    const dd = diffImg.data;
    const rd = roughImg.data;

    for (let py = 0; py < height; py++) {
      const v = (py + 0.5) / height;
      for (let px = 0; px < width; px++) {
        const u = (px + 0.5) / width;
        const rustPatch = fbm2D(u * 14.0 + 3.2, v * 4.5 - 1.1);
        const rustMask = smoothstep(0.38, 0.72, rustPatch);
        const rivetDist = Math.hypot((u - 0.12) * 18.0, (v - 0.5) * 4.5);
        const rivet = 1.0 - smoothstep(0.18, 0.36, rivetDist);
        const pit = hash2D(px * 0.87, py * 0.87);

        let r = lerp(46, 134, rustMask) + (pit - 0.5) * 16;
        let g = lerp(44, 68, rustMask) + (pit - 0.5) * 12;
        let b = lerp(42, 34, rustMask) + (pit - 0.5) * 10;

        r += rivet * 28;
        g += rivet * 22;
        b += rivet * 18;

        const idx = (py * width + px) * 4;
        dd[idx] = Math.round(Math.max(0, Math.min(255, r)));
        dd[idx + 1] = Math.round(Math.max(0, Math.min(255, g)));
        dd[idx + 2] = Math.round(Math.max(0, Math.min(255, b)));
        dd[idx + 3] = 255;

        const roughByte = Math.round(clamp01(lerp(0.42, 0.86, rustMask)) * 255);
        rd[idx] = roughByte;
        rd[idx + 1] = roughByte;
        rd[idx + 2] = roughByte;
        rd[idx + 3] = 255;

        heights[py * width + px] = rustMask * 0.35 + pit * 0.15 + rivet * 0.65;
      }
    }

    diffCtx.putImageData(diffImg, 0, 0);
    roughCtx.putImageData(roughImg, 0, 0);
  }

  const normalCanvas = buildNormalCanvas(heights, width, height, 3.0, true);
  return new StandardMaterial({
    diffuseMap: createCanvasTexture(diffCanvas, TextureWrap.REPEAT, 4),
    normalMap: createCanvasTexture(normalCanvas, TextureWrap.REPEAT, 4),
    roughnessMap: createCanvasTexture(roughCanvas, TextureWrap.REPEAT, 4),
    roughness: 1.0,
    metallic: 0.62,
    color: Color.WHITE,
  });
}

/**
 * Places two weathered oak rum barrels with distressed `XXX` stencils, recessed wooden lids,
 * and 3D rusted iron hoops half-buried in the sand on the NE beach.
 */
export function buildWashedUpRumBarrels(
  parent: Object3D,
  halfInner: number,
  sampleFloorY: FloorSampler,
): void {
  const staveMat = createBarrelStaveMaterial();
  const headMat = createBarrelHeadMaterial();
  const ironMat = createRustedIronMaterial();

  const barrelShape = new Barrel({
    radiusMiddle: BARREL_RADIUS_MIDDLE,
    radiusEnds: BARREL_RADIUS_ENDS,
    height: BARREL_HEIGHT,
    radialSegments: BARREL_SEGMENTS,
    heightSegments: 12,
    openEnded: true,
  });
  const mantleGeom = barrelShape.getGeometryData();
  const chimeGeom = new HollowCylinder({
    radiusOuter: BARREL_RADIUS_ENDS + 0.004,
    radiusInner: BARREL_RADIUS_ENDS - 0.027,
    height: 0.056,
    radialSegments: BARREL_SEGMENTS,
  }).getGeometryData();
  const lidGeom = new Disk({
    radius: BARREL_RADIUS_ENDS - 0.021,
    segments: BARREL_SEGMENTS,
    rings: 2,
  }).getGeometryData();
  const hoopGeoms = HOOP_OFFSETS_Y.map((y) => {
    const r = barrelShape.getRadiusAt(y);
    return {
      y,
      geom: new HollowCylinder({
        radiusOuter: r + 0.01,
        radiusInner: r - 0.008,
        height: HOOP_HEIGHT,
        radialSegments: BARREL_SEGMENTS,
      }).getGeometryData(),
    };
  });

  for (const spec of BEACH_BARRELS) {
    const group = new Object3D(spec.name);
    const groundY = sampleFloorY(spec.x, spec.z, halfInner);
    group.position.set(spec.x, groundY + spec.yOffset, spec.z);
    group.rotation.set(spec.rotation[0], spec.rotation[1], spec.rotation[2]);
    parent.add(group);

    const mantle = new Object3D(`${spec.name}_Body`);
    mantle.geometry = mantleGeom;
    mantle.material = staveMat;
    mantle.castShadow = true;
    mantle.receiveShadow = true;
    group.add(mantle);

    for (const sign of [-1, 1] as const) {
      const chime = new Object3D(`${spec.name}_Chime_${sign > 0 ? "Top" : "Bot"}`);
      chime.geometry = chimeGeom;
      chime.position.set(0, sign * (BARREL_HALF_HEIGHT - 0.026), 0);
      chime.material = staveMat;
      chime.castShadow = true;
      chime.receiveShadow = true;
      group.add(chime);

      const lid = new Object3D(`${spec.name}_Lid_${sign > 0 ? "Top" : "Bot"}`);
      lid.geometry = lidGeom;
      lid.position.set(0, sign * (BARREL_HALF_HEIGHT - 0.028), 0);
      if (sign < 0) lid.rotation.x = Math.PI;
      lid.material = headMat;
      lid.castShadow = true;
      lid.receiveShadow = true;
      group.add(lid);
    }

    for (let i = 0; i < hoopGeoms.length; i++) {
      const hoopSpec = hoopGeoms[i]!;
      const hoop = new Object3D(`${spec.name}_Hoop_${i}`);
      hoop.geometry = hoopSpec.geom;
      hoop.position.set(0, hoopSpec.y, 0);
      hoop.material = ironMat;
      hoop.castShadow = true;
      hoop.receiveShadow = true;
      group.add(hoop);
    }
  }
}
