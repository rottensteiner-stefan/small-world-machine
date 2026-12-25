import type {
  AbstractMaterial,
  GearParameters,
  GeometryDataInterface,
  GrainElement,
  Scene,
  VignetteElement,
} from "@small-world-machine/engine";
import {
  AbstractShowcase,
  AmbientLight,
  Behavior,
  BoundingBox,
  CameraStrategyType,
  Color,
  Cube,
  CullMode,
  Cylinder,
  DirectionalLight,
  Disk,
  FlickerBehavior,
  FPSController,
  Gear,
  GearMath,
  GlassMaterial,
  Ground,
  HollowCylinder,
  Object3D,
  PhongMaterial,
  Plane,
  PlanarReflectionNode,
  PointLight,
  PostProcessingEffectType,
  ProximitySensorBehavior,
  PulsatingBehavior,
  Sphere,
  SpotLight,
  StandardMaterial,
  StylizedWaterMaterial,
  Texture,
  Torus,
  Vector2D,
  Vector3D,
} from "@small-world-machine/engine";
import {
  DROP_PRESETS,
  DropPreset,
  FLUID_PRESETS,
  FluidPreset,
  RainPuddleMaterial,
  deriveSurfaceParams,
  type FluidProperties,
  type RainPuddleBasin,
} from "@small-world-machine/liquid-extras";
import { box } from "../shared/prim.js";
import { attachDevTools } from "@small-world-machine/tools";
import { WorkbenchTable } from "./assets/objects/WorkbenchTable.js";
import { ErlenmeyerFlask } from "./assets/objects/ErlenmeyerFlask.js";
import { ApothecaryBottle } from "./assets/objects/ApothecaryBottle.js";
import { TeqlerMeasuringCylinder } from "./assets/objects/TeqlerMeasuringCylinder.js";
import { Hud, type HideoutFluidId, type HideoutHudState } from "./Hud.js";

const BASIN_CENTER_X = 0;
const BASIN_CENTER_Z = 10.5;
const BASIN_INNER_RADIUS = 3.4;
const BASIN_OUTER_RADIUS = 3.9;
const BASIN_WALL_HEIGHT = 0.9;
const BASIN_FLOOR_TOP_Y = 0.08;
const BASIN_LIQUID_Y = 0.72;
const BASIN_SPAWN_RADIUS = 2.0;
const BASIN_RIVET_COUNT = 16;
const START_CAMERA_POS: readonly [number, number, number] = [0, 4.7, 18.6];
const START_CAMERA_THETA = 0;
const START_CAMERA_PHI = -0.43;

interface HideoutFluidPreset {
  readonly shallowColor: [number, number, number];
  readonly deepColor: [number, number, number];
  readonly edgeColor: [number, number, number];
  readonly waterAbsorption: [number, number, number];
  readonly puddleAbsorption: [number, number, number];
  readonly puddleScatterAlbedo: [number, number, number];
  readonly puddleScatteringPerMm: number;
  readonly viscosity: number;
  readonly ior: number;
  readonly causticStrength: number;
  readonly styleId: number;
}

const HIDEOUT_FLUID_PRESETS: Record<HideoutFluidId, HideoutFluidPreset> = {
  brine: {
    shallowColor: [0.14, 0.62, 0.72],
    deepColor: [0.015, 0.12, 0.24],
    edgeColor: [0.76, 0.95, 0.98],
    waterAbsorption: [0.55, 0.18, 0.12],
    puddleAbsorption: [0.32, 0.07, 0.05],
    puddleScatterAlbedo: [0.055, 0.36, 0.44],
    puddleScatteringPerMm: 0.32,
    viscosity: 1.08e-3,
    ior: 1.339,
    causticStrength: 0.7,
    styleId: 1.0,
  },
  oil: {
    shallowColor: [0.16, 0.12, 0.06],
    deepColor: [0.015, 0.012, 0.01],
    edgeColor: [0.46, 0.35, 0.2],
    waterAbsorption: [2.2, 2.5, 3.0],
    puddleAbsorption: [2.6, 3.6, 5.5],
    puddleScatterAlbedo: [0.06, 0.045, 0.02],
    puddleScatteringPerMm: 0.55,
    viscosity: 0.12,
    ior: 1.48,
    causticStrength: 0.15,
    styleId: 4.0,
  },
  biolum: {
    shallowColor: [0.12, 0.92, 0.74],
    deepColor: [0.01, 0.14, 0.22],
    edgeColor: [0.78, 1.0, 0.92],
    waterAbsorption: [0.65, 0.08, 0.14],
    puddleAbsorption: [0.45, 0.04, 0.08],
    puddleScatterAlbedo: [0.06, 0.56, 0.42],
    puddleScatteringPerMm: 0.38,
    viscosity: 1.05e-3,
    ior: 1.34,
    causticStrength: 1.45,
    styleId: 2.0,
  },
  blood: {
    shallowColor: [0.62, 0.07, 0.06],
    deepColor: [0.12, 0.01, 0.015],
    edgeColor: [0.95, 0.38, 0.32],
    waterAbsorption: [0.16, 1.8, 1.9],
    puddleAbsorption: [0.35, 5.5, 5.2],
    puddleScatterAlbedo: [0.36, 0.03, 0.025],
    puddleScatteringPerMm: 0.65,
    viscosity: 4.0e-3,
    ior: 1.38,
    causticStrength: 0.28,
    styleId: 4.0,
  },
  acid: {
    shallowColor: [0.58, 0.88, 0.12],
    deepColor: [0.08, 0.2, 0.02],
    edgeColor: [0.92, 1.0, 0.56],
    waterAbsorption: [0.22, 0.08, 1.4],
    puddleAbsorption: [0.18, 0.05, 0.95],
    puddleScatterAlbedo: [0.32, 0.52, 0.04],
    puddleScatteringPerMm: 0.36,
    viscosity: 2.4e-3,
    ior: 1.4,
    causticStrength: 0.95,
    styleId: 1.0,
  },
};

function defaultHudState(): HideoutHudState {
  return {
    fluidId: "brine",
    waveSpeed: 0.75,
    causticStrength: 0.7,
    dripIntensity: 0.45,
    oceanLightColor: new Color(0.659, 0.85, 1).toHex(),
    oceanLightIntensity: 1.0,
    basinLightColor: new Color(0.85, 0.94, 1.0).toHex(),
    basinLightIntensity: 5.0,
    portLightColor: new Color(1, 0.904, 0.73).toHex(),
    portLightIntensity: 10.0,
    ambientColor: new Color(0.351, 0.351, 0.422).toHex(),
    ambientIntensity: 1.26,
    cratesEnabled: true,
    crateInterval: 4.5,
    gearSpeedScale: 1.0,
    ceilingDropsEnabled: true,
  };
}

class SinkingBehavior extends Behavior {
  private _timer: number = 0;
  private _hasSplashed: boolean = false;

  // Physics & Animation state
  private _state: "FALLING" | "BOBBING" | "SINKING" = "FALLING";
  private _velocityY: number = 0;

  // Randomized parameters per crate
  private _bobbingDamping: number;
  private _bobbingSpringK: number;
  private _surfaceY: number;
  private _sinkSpeed: number;
  private _tipSpeedX: number;
  private _tipSpeedZ: number;
  private _scene: Scene;
  private _splashGeo: GeometryDataInterface;
  private _splashMaterial: StandardMaterial;

  constructor(
    surfaceY: number,
    scene: Scene,
    splashGeo: GeometryDataInterface,
    splashMaterial: StandardMaterial,
  ) {
    super();
    this._surfaceY = surfaceY;
    this._scene = scene;
    this._splashGeo = splashGeo;
    this._splashMaterial = splashMaterial;

    // Randomize physical properties for natural variation
    this._bobbingDamping = 2.5 + Math.random() * 2.0; // How fast it settles
    this._bobbingSpringK = 30.0 + Math.random() * 20.0; // How "bouncy" the fluid is
    this._sinkSpeed = 0.12 + Math.random() * 0.1; // Slow sinking speed

    // Random tipping directions when sinking/bobbing
    this._tipSpeedX = (Math.random() - 0.5) * 0.4;
    this._tipSpeedZ = (Math.random() - 0.5) * 0.4;
  }

  public override update(deltaTime: number): void {
    const target = this.target as Object3D;
    if (!target) return;

    if (this._state === "FALLING") {
      this._velocityY -= 9.81 * deltaTime;
      target.position.y += this._velocityY * deltaTime;

      // Tumble while falling
      target.rotation.x += deltaTime * 0.5;
      target.rotation.y += deltaTime * 0.3;

      if (target.position.y <= this._surfaceY) {
        this._state = "BOBBING";
        if (!this._hasSplashed) {
          this._hasSplashed = true;
          this._spawnSplashDrops(target.position);
        }
      }
    } else if (this._state === "BOBBING") {
      // Spring-damper physics for buoyancy
      const displacement = target.position.y - this._surfaceY;
      const springForce = -this._bobbingSpringK * displacement;
      const dampingForce = -this._bobbingDamping * this._velocityY;
      const acceleration = springForce + dampingForce;

      this._velocityY += acceleration * deltaTime;
      target.position.y += this._velocityY * deltaTime;

      // Slight tipping as it settles based on its vertical velocity
      target.rotation.x += this._tipSpeedX * (Math.abs(this._velocityY) * 0.5) * deltaTime;
      target.rotation.z += this._tipSpeedZ * (Math.abs(this._velocityY) * 0.5) * deltaTime;

      this._timer += deltaTime;
      if (this._timer > 3.0) {
        this._state = "SINKING";
      }
    } else if (this._state === "SINKING") {
      // Slow, ominous sinking into the basin
      target.position.y -= this._sinkSpeed * deltaTime;
      target.rotation.x += this._tipSpeedX * deltaTime;
      target.rotation.z += this._tipSpeedZ * deltaTime;
      if (target.position.y < -0.5) {
        target.parent?.remove(target);
      }
    }
  }

  private _spawnSplashDrops(pos: Vector3D): void {
    const numDrops = 8 + Math.floor(Math.random() * 5);
    const surfaceY = this._surfaceY;

    for (let i = 0; i < numDrops; i++) {
      const drop = new Object3D(`BasinSplash_${Date.now()}_${i}`);
      drop.geometry = this._splashGeo;
      drop.frustumCulled = false;
      drop.material = this._splashMaterial;

      const angle = Math.random() * Math.PI * 2;
      const radialSpeed = 0.8 + Math.random() * 1.4;
      const vx = Math.cos(angle) * radialSpeed;
      const vz = Math.sin(angle) * radialSpeed;
      let vy = 2.6 + Math.random() * 2.0;

      drop.position.set(
        pos.x + Math.cos(angle) * 0.25,
        surfaceY + 0.05,
        pos.z + Math.sin(angle) * 0.25,
      );
      const s = 0.7 + Math.random() * 0.7;
      drop.scale.set(s, s, s);
      this._scene.add(drop);

      drop.addBehavior(
        new (class extends Behavior {
          public override update(dt: number): void {
            vy -= 9.81 * dt;
            drop.position.x += vx * dt;
            drop.position.y += vy * dt;
            drop.position.z += vz * dt;
            if (drop.position.y < surfaceY - 0.15) {
              drop.parent?.remove(drop);
            }
          }
        })(),
      );
    }
  }
}

class TeleportSpawnerBehavior extends Behavior {
  private _time = 0;
  private _state = 0; // 0: grow, 1: fade
  private _light: PointLight;
  private _glowMesh: Object3D;
  private _spawnFn: (pos: Vector3D) => void;
  private _scene: Scene;

  constructor(
    light: PointLight,
    glowMesh: Object3D,
    scene: Scene,
    spawnFn: (pos: Vector3D) => void,
  ) {
    super();
    this._light = light;
    this._glowMesh = glowMesh;
    this._scene = scene;
    this._spawnFn = spawnFn;
  }

  public override update(deltaTime: number): void {
    if (!this.target || !(this.target instanceof Object3D)) return;
    this._time += deltaTime;

    if (this._state === 0) {
      // Growing phase (1.2 seconds)
      const t = Math.min(this._time / 1.2, 1.0);
      const ease = 1.0 - Math.pow(1.0 - t, 3);
      const scale = ease * 2.0;

      this._glowMesh.scale.set(scale, scale, scale);
      this._glowMesh.rotation.y += deltaTime * 3.0;
      this._glowMesh.rotation.x += deltaTime * 2.5;

      this._light.intensity = ease * 10.0;

      if (t >= 1.0) {
        this._spawnFn(this.target.position);
        this._state = 1;
        this._time = 0;
      }
    } else {
      // Fading phase (0.4 seconds)
      const t = Math.min(this._time / 0.4, 1.0);
      const ease = 1.0 - t;

      this._glowMesh.scale.set(2.0 + t, 2.0 + t, 2.0 + t);
      this._glowMesh.rotation.y += deltaTime * 8.0;

      this._light.intensity = ease * 10.0;

      if (t >= 1.0) {
        this._scene.remove(this.target);
      }
    }
  }
}

class CrateSpawnerBehavior extends Behavior {
  public enabled = true;
  private _timer = 2.8;
  private _interval = 4.5; // Spawn every 4.5 seconds
  private _scene: Scene;
  private _teleportGlowMaterial: AbstractMaterial;
  private _teleporterGlowGeo: GeometryDataInterface;
  private _splashGeo: GeometryDataInterface;
  private _splashMaterial: StandardMaterial;
  private _surfaceY: number;
  private _createCrateFn: (name: string, size: number, numBrandings: number) => Object3D;

  constructor(
    scene: Scene,
    teleportGlowMaterial: AbstractMaterial,
    surfaceY: number,
    createCrateFn: (name: string, size: number, numBrandings: number) => Object3D,
  ) {
    super();
    this._scene = scene;
    this._teleportGlowMaterial = teleportGlowMaterial;
    this._teleporterGlowGeo = new Sphere({
      radius: 0.5,
      widthSegments: 32,
      heightSegments: 32,
    }).getGeometryData();
    this._splashGeo = new Sphere({
      radius: 0.05,
      widthSegments: 8,
      heightSegments: 8,
    }).getGeometryData();
    this._splashMaterial = new StandardMaterial({
      color: new Color(0.55, 0.86, 0.94),
      roughness: 0.05,
      metallic: 0.2,
    });
    this._surfaceY = surfaceY;
    this._createCrateFn = createCrateFn;
  }

  public get interval(): number {
    return this._interval;
  }

  public set interval(value: number) {
    this._interval = Math.max(1.0, value);
  }

  public triggerNow(): void {
    this._timer = this._interval;
    this._spawnCrateTeleporter();
    this._timer = 0;
  }

  public override update(deltaTime: number): void {
    if (!this.enabled) return;
    this._timer += deltaTime;
    if (this._timer >= this._interval) {
      this._timer = 0;
      this._spawnCrateTeleporter();
    }
  }

  private _spawnCrateTeleporter(): void {
    const angle = Math.random() * Math.PI * 2;
    const radius = Math.sqrt(Math.random()) * BASIN_SPAWN_RADIUS;
    const spawnPos = new Vector3D(
      BASIN_CENTER_X + Math.cos(angle) * radius,
      7.0,
      BASIN_CENTER_Z + Math.sin(angle) * radius,
    );

    const teleporter = new Object3D("Teleporter_" + Date.now());
    teleporter.position.copyFrom(spawnPos);

    const glowMesh = new Object3D("TeleporterGlow");
    glowMesh.geometry = this._teleporterGlowGeo;
    glowMesh.material = this._teleportGlowMaterial;
    glowMesh.scale.set(0.1, 0.1, 0.1);
    teleporter.add(glowMesh);

    const spawnLight = new PointLight({
      color: new Color(0.481, 0.904, 1),
      intensity: 0.0,
      distance: 6.0,
    });
    spawnLight.position.set(0, 0, 0);
    teleporter.add(spawnLight);

    const behavior = new TeleportSpawnerBehavior(
      spawnLight,
      glowMesh,
      this._scene,
      (pos: Vector3D) => {
        const dropCrate = this._createCrateFn("DropCrate_" + Date.now(), 0.75, 1);
        dropCrate.position.copyFrom(pos);
        dropCrate.rotation.set(Math.random() * 0.5, Math.random(), Math.random() * 0.5);
        dropCrate.frustumCulled = false; // Never cull the parent group, let the engine cull its children!
        dropCrate.addBehavior(
          new SinkingBehavior(this._surfaceY, this._scene, this._splashGeo, this._splashMaterial),
        );
        this._scene.add(dropCrate);

        // Fix invisibility without rebuilding the octree (which causes the fan to spin up):
        // Disable culling for all parts of this dynamic crate so it bypasses the Octree entirely.
        for (let i = 0; i < dropCrate.children.length; i++) {
          const child = dropCrate.children[i];
          if (child) {
            child.frustumCulled = false;
            for (let j = 0; j < child.children.length; j++) {
              const grandchild = child.children[j];
              if (grandchild) grandchild.frustumCulled = false;
            }
          }
        }

        // Use a Behavior for removal instead of setTimeout to avoid memory leaks
        dropCrate.addBehavior(
          new (class extends Behavior {
            private _life = 0;
            public override update(dt: number): void {
              this._life += dt;
              if (this._life > 15.0 && this.target) {
                dropCrate.parent?.remove(dropCrate); // Safely remove
              }
            }
          })(),
        );
      },
    );

    teleporter.addBehavior(behavior);
    this._scene.add(teleporter);
  }
}

export class Showcase extends AbstractShowcase {
  private _portLight!: SpotLight;
  private _portLightBehavior!: FlickerBehavior;
  private _portLightBaseIntensity: number = 10.0;
  private _portProximityBoost: number = 1.0;
  private _portLightBaseColor: Color = new Color(1, 0.904, 0.73);
  private _portMaterial?: StandardMaterial;
  private _basinLight!: PointLight;
  private _basinRimFillLight!: PointLight;
  private _oceanLight!: DirectionalLight;
  private _ambientLight!: AmbientLight;
  private _crateSpawner?: CrateSpawnerBehavior;
  private _gearSpeedScale: number = 1.0;
  private _ceilingDropsEnabled: boolean = true;
  private _hud?: Hud;
  private _hudState: HideoutHudState = defaultHudState();
  private _time: number = 0;
  private _gears: { obj: Object3D; speed: number }[] = [];
  private _waterDrops: { obj: Object3D; velocityY: number; active: boolean }[] = [];
  private _liquidMaterial?: StylizedWaterMaterial;
  private _reflection?: PlanarReflectionNode;
  private _puddleMaterials: RainPuddleMaterial[] = [];

  protected override async setupScene(): Promise<void> {
    attachDevTools(this); // Activate Forge
    // THE MAGIC SWITCH: Enable Post-Processing
    this.renderer.postProcessing.enabled = true;

    // Post-Processing configuration
    const vig = this.renderer.postProcessing.get<VignetteElement>(
      PostProcessingEffectType.VIGNETTE,
    );
    if (vig) {
      vig.offset = 0.65;
      vig.darkness = 1.0; // 100% Schwarz
      vig.roundness = 6.0; // Weiches Rechteck
    }

    const grain = this.renderer.postProcessing.get<GrainElement>(PostProcessingEffectType.GRAIN);
    if (grain) {
      grain.intensity = 0.15; // Wieder auf ein vernünftiges, atmosphärisches Level
    }

    this.defaultFov = (75 * Math.PI) / 180;
    this.configureCamera();

    // 1. Textures & Materials
    let decoDiffuse: Texture | undefined;
    let decoNormal: Texture | undefined;
    let decoRoughness: Texture | undefined;

    let brassDiffuse: Texture | undefined;
    let brassNormal: Texture | undefined;
    let brassRoughness: Texture | undefined;

    let steelDiffuse: Texture | undefined;
    let steelNormal: Texture | undefined;
    let steelRoughness: Texture | undefined;

    let steamDiffuse: Texture | undefined;
    let steamNormal: Texture | undefined;
    let steamRoughness: Texture | undefined;

    let steamWallDiffuse: Texture | undefined;
    let steamWallNormal: Texture | undefined;
    let steamWallRoughness: Texture | undefined;

    let crateDiffuse: Texture | undefined;
    let crateNormal: Texture | undefined;
    let crateSpecular: Texture | undefined;

    let brandingDiffuse: Texture | undefined;
    let brandingNormal: Texture | undefined;
    let brandingSpecular: Texture | undefined;

    let rockDiffuse: Texture | undefined;
    let rockNormal: Texture | undefined;
    let rockRoughness: Texture | undefined;

    let portDiffuse: Texture | undefined;
    let portNormal: Texture | undefined;
    let portRoughness: Texture | undefined;
    let portEmissive: Texture | undefined;

    let glassAlbedo: Texture | undefined;
    let glassRoughness: Texture | undefined;
    let glassEmissive: Texture | undefined;

    let oakDiffuse: Texture | undefined;
    let oakNormal: Texture | undefined;
    let oakRoughness: Texture | undefined;

    try {
      [
        decoDiffuse,
        decoNormal,
        decoRoughness,
        brassDiffuse,
        brassNormal,
        brassRoughness,
        glassAlbedo,
        glassRoughness,
        glassEmissive,
        steelDiffuse,
        steelNormal,
        steelRoughness,
        steamDiffuse,
        steamNormal,
        steamRoughness,
        steamWallDiffuse,
        steamWallNormal,
        steamWallRoughness,
        crateDiffuse,
        crateNormal,
        crateSpecular,
        brandingDiffuse,
        brandingNormal,
        brandingSpecular,
        rockDiffuse,
        rockNormal,
        rockRoughness,
        portDiffuse,
        portNormal,
        portRoughness,
        portEmissive,
        oakDiffuse,
        oakNormal,
        oakRoughness,
      ] = await Promise.all([
        Texture.fromUrl("./assets/artdeco_diffuse.webp"),
        Texture.fromUrl("./assets/artdeco_normal.webp"),
        Texture.fromUrl("./assets/artdeco_roughness.webp"),
        Texture.fromUrl("../shared/assets/rusty_brass_diffuse.webp"),
        Texture.fromUrl("../shared/assets/rusty_brass_normal.webp"),
        Texture.fromUrl("../shared/assets/rusty_brass_roughness.webp"),
        Texture.fromUrl("./assets/glass_albedo.webp"),
        Texture.fromUrl("./assets/glass_roughness.webp"),
        Texture.fromUrl("./assets/glass_emissive.webp"),
        Texture.fromUrl("../shared/assets/scratched_steel_diffuse.webp"),
        Texture.fromUrl("../shared/assets/scratched_steel_normal.webp"),
        Texture.fromUrl("../shared/assets/scratched_steel_roughness.webp"),
        Texture.fromUrl("./assets/steampunk_diffuse.webp"),
        Texture.fromUrl("./assets/steampunk_normal.webp"),
        Texture.fromUrl("./assets/steampunk_roughness.webp"),
        Texture.fromUrl("./assets/steampunk_diffuse.webp"),
        Texture.fromUrl("./assets/steampunk_normal.webp"),
        Texture.fromUrl("./assets/steampunk_roughness.webp"),
        Texture.fromUrl("./assets/crate_diffuse.webp"),
        Texture.fromUrl("./assets/crate_normal.webp"),
        Texture.fromUrl("./assets/crate_specular.webp"),
        Texture.fromUrl("./assets/crate_branded_diffuse.webp"),
        Texture.fromUrl("./assets/crate_branded_normal.webp"),
        Texture.fromUrl("./assets/crate_branded_specular.webp"),
        Texture.fromUrl("./assets/large_rock_diffuse.webp"),
        Texture.fromUrl("./assets/large_rock_normal.webp"),
        Texture.fromUrl("./assets/large_rock_roughness.webp"),
        Texture.fromUrl("./assets/porthole_diffuse.webp"),
        Texture.fromUrl("./assets/porthole_normal.webp"),
        Texture.fromUrl("./assets/porthole_roughness.webp"),
        Texture.fromUrl("./assets/porthole_emissive.webp"),
        Texture.fromUrl("./assets/oak_diffuse.webp"),
        Texture.fromUrl("./assets/oak_normal.webp"),
        Texture.fromUrl("./assets/oak_roughness.webp"),
      ]);

      for (const tex of [
        brassDiffuse,
        brassNormal,
        brassRoughness,
        steelDiffuse,
        steelNormal,
        steelRoughness,
      ]) {
        if (tex) {
          tex.repeat.x = 2;
          tex.repeat.y = 2;
        }
      }

      for (const tex of [
        crateDiffuse,
        crateNormal,
        crateSpecular,
        brandingDiffuse,
        brandingNormal,
        brandingSpecular,
      ]) {
        if (tex) tex.repeat.y = -1;
      }

      // Texturen kacheln (1 Repeat pro 2 World-Units)
      if (decoDiffuse) {
        decoDiffuse.repeat.x = 10; // Floor width 20 -> 10 repeats
        decoDiffuse.repeat.y = 20; // Floor depth 40 -> 20 repeats
      }
      if (steamDiffuse) {
        steamDiffuse.repeat.x = 5; // Ceiling width 20
        steamDiffuse.repeat.y = 10; // Ceiling depth 40
      }
      // Seitliche Wände (40x8): larger panels (half repeat count)
      if (steamWallDiffuse) {
        steamWallDiffuse.repeat.x = 10;
        steamWallDiffuse.repeat.y = 2;
        if (steamWallNormal) {
          steamWallNormal.repeat.x = 10;
          steamWallNormal.repeat.y = 2;
        }
        if (steamWallRoughness) {
          steamWallRoughness.repeat.x = 10;
          steamWallRoughness.repeat.y = 2;
        }
      }

      // Felswände vorne/hinten (20x8)
      if (rockDiffuse) {
        rockDiffuse.repeat.x = 5; // 20 units -> 5 repeats (1 per 4 units, for larger stones)
        rockDiffuse.repeat.y = 2;
        if (rockNormal) {
          rockNormal.repeat.x = 5;
          rockNormal.repeat.y = 2;
        }
        if (rockRoughness) {
          rockRoughness.repeat.x = 5;
          rockRoughness.repeat.y = 2;
        }
      }
    } catch (e) {
      console.warn("Could not load textures:", e);
    }

    const floorMaterial = new StandardMaterial({
      color: new Color(1.0, 1.0, 1.0),
      roughness: 1.0,
      diffuseMap: decoDiffuse,
      normalMap: decoNormal,
      roughnessMap: decoRoughness,
    });

    const brassMaterial = new StandardMaterial({
      color: new Color(1.0, 1.0, 1.0),
      diffuseMap: brassDiffuse,
      normalMap: brassNormal,
      roughnessMap: brassRoughness,
      metallic: 0.8,
      roughness: 0.6,
    });

    const steelMaterial = new StandardMaterial({
      color: new Color(1.0, 1.0, 1.0),
      diffuseMap: steelDiffuse,
      normalMap: steelNormal,
      roughnessMap: steelRoughness,
      metallic: 0.9,
      roughness: 0.4,
    });

    const ceilingMaterial = new StandardMaterial({
      color: new Color(1.0, 1.0, 1.0),
      metallic: 1.0,
      roughness: 0.6, // Low roughness to catch specular highlights
      diffuseMap: steamDiffuse,
      normalMap: steamNormal,
      roughnessMap: steamRoughness,
    });

    const sideWallMaterial = new StandardMaterial({
      color: new Color(1.0, 1.0, 1.0),
      metallic: 1.0,
      roughness: 0.6, // Low roughness for shiny steel
      diffuseMap: steamWallDiffuse,
      normalMap: steamWallNormal,
      roughnessMap: steamWallRoughness,
    });

    const rockMaterial = new StandardMaterial({
      diffuseMap: rockDiffuse,
      normalMap: rockNormal,
      roughnessMap: rockRoughness,
      roughness: 0.9,
      metallic: 0.0,
      color: new Color(0.904, 0.904, 0.904), // Slightly darken rocks
    });

    const portMaterial = new StandardMaterial({
      color: new Color(0.481, 0.481, 0.481), // Dark base
      diffuseMap: portDiffuse,
      normalMap: portNormal,
      roughnessMap: portRoughness,
      emissiveMap: portEmissive, // Use generated emissive map!
      emissiveColor: new Color(1, 0.904, 0.73), // Warm glow
      emissiveIntensity: 3.0, // Back to normal intensity
      transparent: true,
      alphaTest: 0.1,
      roughness: 0.3,
      metallic: 0.8,
    });
    this._portMaterial = portMaterial;

    const crateMaterial = new PhongMaterial({
      color: new Color(1.0, 1.0, 1.0),
      diffuseMap: crateDiffuse,
      normalMap: crateNormal,
      specularMap: crateSpecular,
      shininess: 32.0,
    });

    const oakMaterial = new StandardMaterial({
      color: oakDiffuse ? new Color(1, 1, 1) : new Color(0.659, 0.533, 0.422),
      diffuseMap: oakDiffuse,
      normalMap: oakNormal,
      roughnessMap: oakRoughness,
      roughness: 0.85,
      metallic: 0.02,
    });

    const brandingMaterial = new PhongMaterial({
      color: new Color(1.0, 1.0, 1.0),
      diffuseMap: brandingDiffuse,
      normalMap: brandingNormal,
      specularMap: brandingSpecular,
      shininess: 32.0,
    });

    // Helper to build a solid crate from 6 Plane geometries,
    // randomly assigning the branded texture to some faces.
    const createCrate = (name: string, size: number, numBrandings: number = 3): Object3D => {
      const crateGroup = new Object3D(name);
      const d = size / 2;
      const faces: Array<{
        name: string;
        pos: [number, number, number];
        rot: [number, number, number];
      }> = [
        { name: "Top", pos: [0, d, 0], rot: [0, 0, 0] },
        { name: "Bottom", pos: [0, -d, 0], rot: [Math.PI, 0, 0] },
        { name: "Right", pos: [d, 0, 0], rot: [Math.PI / 2, 0, -Math.PI / 2] },
        { name: "Left", pos: [-d, 0, 0], rot: [Math.PI / 2, 0, Math.PI / 2] },
        { name: "Front", pos: [0, 0, -d], rot: [Math.PI / 2, Math.PI, 0] },
        { name: "Back", pos: [0, 0, d], rot: [Math.PI / 2, 0, 0] },
      ];

      // Randomly pick which faces get the branding
      const shuffledIndices = [0, 1, 2, 3, 4, 5].sort(() => 0.5 - Math.random());
      const brandedIndices = new Set(shuffledIndices.slice(0, numBrandings));

      faces.forEach((face, index) => {
        const isBranded = brandedIndices.has(index);

        const container = new Object3D(`${name}_${face.name}_Container`);
        container.position.set(face.pos[0], face.pos[1], face.pos[2]);
        container.rotation.set(face.rot[0], face.rot[1], face.rot[2]);

        const faceObj = new Object3D(`${name}_${face.name}_Plane`);
        faceObj.geometry = new Ground({ width: size, depth: size }).getGeometryData();
        faceObj.material = isBranded ? brandingMaterial : crateMaterial;
        faceObj.castShadow = true;
        faceObj.receiveShadow = true;

        if (isBranded) {
          // Random 0, 90, 180, 270 degree clockwise rotation around the local normal (+Y axis)
          const randomTurns = Math.floor(Math.random() * 4);
          faceObj.rotation.y = -randomTurns * (Math.PI / 2);
        }

        container.add(faceObj);
        crateGroup.add(container);
      });

      return crateGroup;
    };

    // 1. Floor (Art Deco)
    const floor = new Object3D("Floor").setPosition(0, 0, 0);
    floor.geometry = new Ground({ width: 20, depth: 40 }).getGeometryData();
    floor.material = floorMaterial;
    floor.castShadow = false; // Floor usually doesn't cast shadow on itself, but receives
    floor.receiveShadow = true;
    this.scene.add(floor);

    // 2. Ceiling (Steampunk)
    const ceiling = new Object3D("Ceiling").setPosition(0, 8, 0);
    ceiling.geometry = new Ground({ width: 20, depth: 40 }).getGeometryData();
    ceiling.rotation.x = Math.PI; // Face downwards
    ceiling.material = ceilingMaterial;
    ceiling.castShadow = false;
    ceiling.receiveShadow = true;
    this.scene.add(ceiling);

    // 3. Walls (Left & Right) (Steampunk)
    const leftWall = new Object3D("LeftWall").setPosition(-10, 4, 0).setScale(1, 8, 40);
    leftWall.geometry = new Cube({ size: 1 }).getGeometryData();
    leftWall.material = sideWallMaterial;
    leftWall.castShadow = false;
    leftWall.receiveShadow = true;
    this.scene.add(leftWall);

    const rightWall = new Object3D("RightWall").setPosition(10, 4, 0).setScale(1, 8, 40);
    rightWall.geometry = new Cube({ size: 1 }).getGeometryData();
    rightWall.material = sideWallMaterial;
    rightWall.castShadow = false;
    rightWall.receiveShadow = true;
    this.scene.add(rightWall);

    // 3.5 Walls (Front & Back) (Rock)
    this.scene.add(
      box("FrontWall", rockMaterial, [20, 8, 1], [0, 4, -20], { cast: true, receive: true }),
    );

    this.scene.add(
      box("BackWall", rockMaterial, [20, 8, 1], [0, 4, 20], { cast: true, receive: true }),
    );

    // 3.8 Steampunk Gears (Composite with Spokes using GearMath)
    const createSpokedGear = (
      name: string,
      module: number,
      thickness: number,
      numTeeth: number,
      numSpokes: number,
      rimMaterial: StandardMaterial,
      spokeMaterial: StandardMaterial,
    ): { obj: Object3D; params: GearParameters } => {
      const gearGroup = new Object3D(name);

      const params = GearMath.getGearParams(module, numTeeth);

      const rimWidth = params.innerRadius * 0.2; // Width of the solid metal ring
      const holeRadius = params.innerRadius - rimWidth;

      // The Rim (Kranz)
      const rim = new Object3D(`${name}_Rim`);
      rim.geometry = new Gear({
        teeth: numTeeth,
        innerRadius: params.innerRadius,
        holeRadius: holeRadius,
        toothHeight: params.toothHeight,
        vRatio: 0.5,
        thickness: thickness,
      }).getGeometryData();
      rim.material = rimMaterial;
      rim.castShadow = true;
      rim.receiveShadow = true;
      gearGroup.add(rim);

      // 2. The Hub (Nabe)
      const hubRadius = params.innerRadius * 0.3;
      const hubHole = hubRadius * 0.4;
      const hub = new Object3D(`${name}_Hub`);
      hub.geometry = new Gear({
        teeth: 32,
        innerRadius: hubRadius,
        holeRadius: hubHole,
        toothHeight: 0,
        vRatio: 1.0,
        thickness: thickness * 1.2,
      }).getGeometryData();
      hub.material = rimMaterial;
      hub.castShadow = true;
      hub.receiveShadow = true;
      gearGroup.add(hub);

      // 3. The Spokes (Speichen)
      const spokeLength = holeRadius - hubRadius + 0.1;
      const spokeWidth = params.innerRadius * 0.12;
      const spokeThickness = thickness * 0.6;

      for (let i = 0; i < numSpokes; i++) {
        const angle = (i / numSpokes) * Math.PI * 2;
        const spoke = new Object3D(`${name}_Spoke_${i}`);
        spoke.geometry = new Cube({ size: 1 }).getGeometryData();
        spoke.setScale(spokeLength, spokeWidth, spokeThickness);

        const dist = hubRadius + spokeLength / 2 - 0.05;
        spoke.position.set(Math.cos(angle) * dist, Math.sin(angle) * dist, 0);
        spoke.rotation.z = angle;

        spoke.material = spokeMaterial;
        spoke.castShadow = true;
        spoke.receiveShadow = true;
        gearGroup.add(spoke);
      }

      return { obj: gearGroup, params };
    };

    const gearModule = 0.25;

    // Gear 1: Brass, large (16 teeth)
    const gear1Data = createSpokedGear(
      "Gear_Brass_Large",
      gearModule,
      0.4,
      16,
      5,
      brassMaterial,
      steelMaterial,
    );
    const gear1 = gear1Data.obj;
    gear1.position.set(-8.8, 4, -8); // Moved down by another 1 unit
    gear1.rotation.y = Math.PI / 2;
    // Initial rotation
    gear1.rotation.z = 0;
    this.scene.add(gear1);
    this._gears.push({ obj: gear1, speed: 0.5 }); // Base speed

    // Gear 2: Steel, medium (10 teeth)
    const gear2Data = createSpokedGear(
      "Gear_Steel_Medium",
      gearModule,
      0.3,
      10,
      4,
      steelMaterial,
      brassMaterial,
    );
    const gear2 = gear2Data.obj;
    const dist1to2 = GearMath.getCenterDistance(gearModule, 16, 10);
    const angle1to2 = -Math.PI / 6; // 30 degrees down and forward along Z
    gear2.position.set(
      -8.8,
      gear1.position.y + Math.sin(angle1to2) * dist1to2,
      gear1.position.z + Math.cos(angle1to2) * dist1to2,
    );
    gear2.rotation.y = Math.PI / 2;

    // Mathematically perfect meshing rotation
    const mapToXY = (v: Vector3D): Vector3D => new Vector3D(v.z, v.y, 0);
    gear2.rotation.z = GearMath.getMeshingRotation(
      mapToXY(gear1.position),
      gear1.rotation.z,
      gear1Data.params,
      mapToXY(gear2.position),
      gear2Data.params,
    );
    this.scene.add(gear2);
    this._gears.push({ obj: gear2, speed: GearMath.getDrivenSpeed(0.5, 16, 10) });

    // Gear 3: Steel, small (6 teeth)
    const gear3Data = createSpokedGear(
      "Gear_Steel_Small",
      gearModule,
      0.3,
      6,
      3,
      steelMaterial,
      steelMaterial,
    );
    const gear3 = gear3Data.obj;
    const dist2to3 = GearMath.getCenterDistance(gearModule, 10, 6);

    const angle2to3 = Math.PI / 8; // 22.5 degrees up and forward along Z
    gear3.position.set(
      -8.8,
      gear2.position.y + Math.sin(angle2to3) * dist2to3,
      gear2.position.z + Math.cos(angle2to3) * dist2to3,
    );
    gear3.rotation.y = Math.PI / 2;

    // Speed of gear3 driven by gear2
    const speed3 = GearMath.getDrivenSpeed(GearMath.getDrivenSpeed(0.5, 16, 10), 10, 6);

    gear3.rotation.z = GearMath.getMeshingRotation(
      mapToXY(gear2.position),
      gear2.rotation.z,
      gear2Data.params,
      mapToXY(gear3.position),
      gear3Data.params,
    );
    this.scene.add(gear3);
    this._gears.push({ obj: gear3, speed: speed3 });

    // 4. Large Wooden Crate (Center)
    const crate = createCrate("OldCrate", 3, 3);
    crate.setPosition(0, 1.5, 0); // Y=1.5 because size is 3 and center is 0
    // slightly rotate to look interesting
    crate.rotation.y = Math.PI / 6;
    this.scene.add(crate);

    // 5. Stack of 4 Small Crates (Corner -> moved 3 units diagonally)
    const s = 1.5; // Half size
    const y0 = s / 2; // Ground level center (0.75)
    const y1 = y0 + s; // Second layer center (2.25)

    // Three on the ground, slightly messy
    // Original positions + 2.1 on X and Z (approx 3 units diagonal distance)
    const c1 = createCrate("SmallCrate1", s, 1);
    c1.setPosition(-5.4, y0, -15.4);
    c1.rotation.y = 0.15;
    this.scene.add(c1);

    const c2 = createCrate("SmallCrate2", s, 1);
    c2.setPosition(-3.7, y0, -15.1);
    c2.rotation.y = -0.12;
    this.scene.add(c2);

    const c3 = createCrate("SmallCrate3", s, 1);
    c3.setPosition(-4.7, y0, -13.7);
    c3.rotation.y = 0.28;
    this.scene.add(c3);

    // One on top
    const c4 = createCrate("SmallCrate4", 1.5, 2);
    c4.setPosition(-4.5, y1, -14.7);
    c4.rotation.y = -0.25;
    this.scene.add(c4);

    // 5. Portholes (Bullaugen on the Rock Walls)
    const createPorthole = (name: string, radius: number): Object3D => {
      const group = new Object3D(name);

      // Frame
      const frame = new Object3D(`${name}_Frame`);
      frame.geometry = new Gear({
        teeth: 32,
        innerRadius: radius,
        holeRadius: radius * 0.8,
        toothHeight: 0,
        vRatio: 1.0,
        thickness: 0.4,
      }).getGeometryData();
      frame.material = brassMaterial;
      frame.castShadow = true;
      frame.receiveShadow = true;
      group.add(frame);

      // Glass (A flattened sphere inside the frame)
      const glass = new Object3D(`${name}_Glass`);
      glass.geometry = new Sphere({
        radius: radius * 0.85,
        widthSegments: 16,
        heightSegments: 16,
      }).getGeometryData();
      glass.setScale(1.0, 1.0, 0.2); // Flattened on Z axis

      const glassMaterial = new StandardMaterial({
        color: new Color(1.0, 1.0, 1.0), // Base color from texture
        diffuseMap: glassAlbedo, // Fake ocean color + dirt
        roughnessMap: glassRoughness, // Scratches and streaks
        roughness: 0.1, // Very smooth where there are no scratches
        metallic: 0.9, // Highly reflective
        emissiveColor: new Color(0, 0.904, 1), // Bright glow from the ocean outside
        emissiveMap: glassEmissive, // Glows only where there is no dirt
        emissiveIntensity: 4.0, // High intensity to fake looking outside
        transparent: false,
      });
      glass.material = glassMaterial;

      // Add pulsating behavior to the glass!
      glass.addBehavior(
        new PulsatingBehavior({
          min: 1.0,
          max: 4.0,
          minDuration: 2.0,
          maxDuration: 5.0,
          onUpdate: (val: number, target: Object3D): void => {
            if (target.material instanceof StandardMaterial) {
              target.material.emissiveIntensity = val;
            }
          },
        }),
      );

      group.add(glass);

      return group;
    };

    // Pair on Front Wall (Z = -19.5, faces +Z)
    const porthole1 = createPorthole("Porthole_Front1", 1.5);
    porthole1.position.set(-5, 5, -19.49);
    porthole1.rotation.y = 0;
    this.scene.add(porthole1);

    const porthole2 = createPorthole("Porthole_Front2", 1.5);
    porthole2.position.set(5, 5, -19.49);
    porthole2.rotation.y = 0;
    this.scene.add(porthole2);

    // Pair on Back Wall (Z = 19.5, faces -Z)
    const porthole3 = createPorthole("Porthole_Back1", 1.5);
    porthole3.position.set(-5, 5, 19.49);
    porthole3.rotation.y = Math.PI;
    this.scene.add(porthole3);

    const porthole4 = createPorthole("Porthole_Back2", 1.5);
    porthole4.position.set(5, 5, 19.49);
    porthole4.rotation.y = Math.PI;
    this.scene.add(porthole4);

    // 6. Dripping Water Particles
    const waterMaterial = new StandardMaterial({
      color: new Color(0.85, 0.904, 0.953),
      roughness: 0.0,
      metallic: 1.0,
    });

    for (let i = 0; i < 30; i++) {
      const drop = new Object3D(`WaterDrop_${i}`);
      drop.geometry = new Sphere({
        radius: 0.04,
        widthSegments: 8,
        heightSegments: 8,
      }).getGeometryData();
      drop.material = waterMaterial;
      drop.castShadow = true;
      drop.position.set(0, -4, 0); // Hide initially below ground
      this.scene.add(drop);
      this._waterDrops.push({ obj: drop, velocityY: 0, active: false });
    }

    // 6.5 Round Oil Basin & Waterworld-style Liquid Surface
    const basin = new Object3D("OilBasin");
    basin.position.set(BASIN_CENTER_X, 0, BASIN_CENTER_Z);
    this.scene.add(basin);

    const basinWall = new Object3D("OilBasin_Wall");
    basinWall.geometry = new HollowCylinder({
      radiusOuter: BASIN_OUTER_RADIUS,
      radiusInner: BASIN_INNER_RADIUS,
      height: BASIN_WALL_HEIGHT,
      radialSegments: 48,
    }).getGeometryData();
    basinWall.position.set(0, BASIN_WALL_HEIGHT / 2, 0);
    basinWall.material = steelMaterial;
    basinWall.castShadow = true;
    basinWall.receiveShadow = true;
    basin.add(basinWall);

    const basinTopCollar = new Object3D("OilBasin_TopCollar");
    basinTopCollar.geometry = new HollowCylinder({
      radiusOuter: BASIN_OUTER_RADIUS + 0.08,
      radiusInner: BASIN_INNER_RADIUS - 0.04,
      height: 0.08,
      radialSegments: 48,
    }).getGeometryData();
    basinTopCollar.position.set(0, BASIN_WALL_HEIGHT + 0.02, 0);
    basinTopCollar.material = brassMaterial;
    basinTopCollar.castShadow = true;
    basinTopCollar.receiveShadow = true;
    basin.add(basinTopCollar);

    const basinBaseRing = new Object3D("OilBasin_BaseRing");
    basinBaseRing.geometry = new HollowCylinder({
      radiusOuter: BASIN_OUTER_RADIUS + 0.14,
      radiusInner: BASIN_OUTER_RADIUS - 0.02,
      height: 0.14,
      radialSegments: 48,
    }).getGeometryData();
    basinBaseRing.position.set(0, 0.07, 0);
    basinBaseRing.material = brassMaterial;
    basinBaseRing.castShadow = true;
    basinBaseRing.receiveShadow = true;
    basin.add(basinBaseRing);

    const rivetGeo = new Cylinder({
      radiusTop: 0.05,
      radiusBottom: 0.06,
      height: 0.04,
      radialSegments: 8,
    }).getGeometryData();
    const rivetRadius = (BASIN_OUTER_RADIUS + BASIN_INNER_RADIUS) / 2;
    for (let i = 0; i < BASIN_RIVET_COUNT; i++) {
      const angle = (i / BASIN_RIVET_COUNT) * Math.PI * 2;
      const rivet = new Object3D(`OilBasin_Rivet_${i}`);
      rivet.geometry = rivetGeo;
      rivet.position.set(
        Math.cos(angle) * rivetRadius,
        BASIN_WALL_HEIGHT + 0.07,
        Math.sin(angle) * rivetRadius,
      );
      rivet.material = steelMaterial;
      rivet.castShadow = true;
      basin.add(rivet);
    }

    const basinFloor = new Object3D("OilBasin_Floor");
    basinFloor.geometry = new Cylinder({
      radiusTop: BASIN_INNER_RADIUS + 0.02,
      radiusBottom: BASIN_INNER_RADIUS + 0.02,
      height: BASIN_FLOOR_TOP_Y,
      radialSegments: 48,
    }).getGeometryData();
    basinFloor.position.set(0, BASIN_FLOOR_TOP_Y / 2, 0);
    basinFloor.material = floorMaterial;
    basinFloor.receiveShadow = true;
    basin.add(basinFloor);

    const reflection = new PlanarReflectionNode({
      name: "BasinReflection",
      width: 512,
      height: 512,
      resolutionScale: this.renderer.quality.reflectionResolutionScale ?? 1,
    });
    reflection.position.set(BASIN_CENTER_X, BASIN_LIQUID_Y, BASIN_CENTER_Z);
    reflection.clipPlaneOffset = -0.15;
    this.scene.add(reflection);
    this._reflection = reflection;

    const liquidMaterial = new StylizedWaterMaterial({
      style: "soft",
      shallowWaterColor: new Color(0.14, 0.62, 0.72),
      deepWaterColor: new Color(0.015, 0.12, 0.24),
      edgeColor: new Color(0.76, 0.95, 0.98),
      edgeSoftness: 0.55,
      causticStrength: 0.7,
      rampSoftness: 0.88,
      washAmount: 0.45,
      lineDensity: 0.22,
      lineWidth: 0.18,
      foamDistance: 0.45,
      foamCutoff: 0.48,
      foamNoiseScale: 4.0,
      foamNoiseSpeed: 0.45,
      specularStrength: 0.25,
      refractionStrength: 0.03,
      waterAbsorption: [0.55, 0.18, 0.12],
      speed: 0.75,
      wave1: [0.85, 0.35, 0.045, 2.8],
      wave2: [0.3, 0.85, 0.032, 1.8],
      wave3: [-0.45, 0.55, 0.02, 1.2],
      reflectionMap: reflection.renderTarget,
      reflectionStrength: 0.45,
      reflectionDistortion: 0.07,
      reflectionRoughness: 0.08,
    });
    this._liquidMaterial = liquidMaterial;

    const teleportGlowMaterial = new StandardMaterial({
      color: new Color(0.351, 0.904, 1),
      emissiveColor: new Color(0.351, 0.904, 1),
      emissiveIntensity: 5.0,
      transparent: true,
    });
    teleportGlowMaterial.color.a = 0.8;
    teleportGlowMaterial.depthWrite = false;

    const liquidDisk = new Disk({
      radius: BASIN_INNER_RADIUS + 0.02,
      segments: 48,
      rings: 24,
    });
    liquidDisk.computeTangents();

    const oilLiquid = new Object3D("OilBasin_Liquid");
    oilLiquid.position.set(0, BASIN_LIQUID_Y, 0);
    oilLiquid.geometry = liquidDisk.getGeometryData();
    oilLiquid.material = liquidMaterial;
    oilLiquid.isCollidable = false;
    oilLiquid.receiveShadow = true;
    this._crateSpawner = new CrateSpawnerBehavior(
      this.scene,
      teleportGlowMaterial,
      BASIN_LIQUID_Y,
      createCrate,
    );
    oilLiquid.addBehavior(this._crateSpawner);
    basin.add(oilLiquid);
    reflection.excludedObjects.push(oilLiquid);

    const basinLight = new PointLight({
      color: new Color(0.85, 0.94, 1.0),
      intensity: 5.0,
      distance: 18.0,
    });
    basinLight.position.set(BASIN_CENTER_X, 5.5, BASIN_CENTER_Z);
    this.scene.add(basinLight);
    this._basinLight = basinLight;

    const basinRimFillLight = new PointLight({
      color: new Color(0.6, 0.85, 0.98),
      intensity: 2.2,
      distance: 14.0,
    });
    basinRimFillLight.position.set(0, 2.8, 15.8);
    this.scene.add(basinRimFillLight);
    this._basinRimFillLight = basinRimFillLight;

    // 6.6 Overflow puddles around the basin (7 basins split across two non-overlapping floor layers,
    // staying within RAIN_PUDDLE_MAX_BASINS = 4 per material while sharing BasinReflection)
    const overflowFluid: FluidProperties = {
      ...FLUID_PRESETS[FluidPreset.SEAWATER],
      absorptionPerMm: [0.32, 0.07, 0.05],
      scatterAlbedo: [0.055, 0.36, 0.44],
      scatteringPerMm: 0.32,
      surfactant: 0.15,
    };
    const overflowSurface = deriveSurfaceParams(
      overflowFluid,
      DROP_PRESETS[DropPreset.BRANCH_DRIPS],
    );

    const createOverflowLayer = (
      name: string,
      centerZ: number,
      depth: number,
      basins: RainPuddleBasin[],
    ): void => {
      const puddleMat = new RainPuddleMaterial({
        reflectionMap: reflection.renderTarget,
        asphaltMap: decoDiffuse,
        asphaltTilePeriod: new Vector2D(2, -2),
        basins,
        basinDepthMm: 9.5,
        heightContrastMm: 2.4,
        edgeNoise: 0.78,
        dampWidthMm: 1.5,
        dampDarkening: 0.45,
        bottomTransmission: 0.78,
        reflectionDistortion: 0.25,
        reflectionBlur: 0.18,
        rainIntensity: 0,
        dripIntensity: 0.45,
        specularStrength: 4.5,
      });
      puddleMat.setDropSurfaceParams(overflowSurface);
      this._puddleMaterials.push(puddleMat);

      const layer = new Object3D(name);
      layer.geometry = new Plane({ width: 19, height: depth }).getGeometryData();
      layer.rotation.x = -Math.PI / 2;
      layer.position.set(0, 0.005, centerZ);
      layer.material = puddleMat;
      layer.isCollidable = false;
      this.scene.add(layer);
      reflection.excludedObjects.push(layer);
    };

    const overflowFrontBasins: RainPuddleBasin[] = [
      { x: -1.65, z: 14.55, radiusX: 0.82, radiusZ: 0.58 },
      { x: 1.05, z: 14.85, radiusX: 0.68, radiusZ: 0.5 },
      { x: 3.45, z: 13.45, radiusX: 0.85, radiusZ: 0.62 },
      { x: -4.05, z: 12.25, radiusX: 0.62, radiusZ: 0.76 },
    ];
    const overflowBackBasins: RainPuddleBasin[] = [
      { x: 4.35, z: 9.35, radiusX: 0.68, radiusZ: 0.52 },
      { x: -4.35, z: 8.75, radiusX: 0.58, radiusZ: 0.72 },
      { x: 1.95, z: 6.15, radiusX: 0.78, radiusZ: 0.52 },
    ];
    createOverflowLayer("OverflowPuddles_Front", 14.75, 8.5, overflowFrontBasins);
    createOverflowLayer("OverflowPuddles_Back", 7.25, 6.5, overflowBackBasins);
    reflection.excludedObjects.push(floor);

    // 7. Baulicht (Construction Light) on the Right Wall
    const baulichtGroup = new Object3D("BaulichtGroup").setPosition(9.49, 4, -5);
    // Rotate entire group so +Z faces -X (towards the room)
    baulichtGroup.rotation.y = -Math.PI / 2;

    // Sockel (Base/Frame) connecting the light to the wall
    const baulichtSockel = new Object3D("Baulicht_Sockel");
    baulichtSockel.geometry = new Gear({
      teeth: 32,
      innerRadius: 1.7, // Made larger so it extends beyond the painted metal rim
      holeRadius: 0.0, // Solid base
      toothHeight: 0,
      vRatio: 1.0,
      thickness: 0.5,
    }).getGeometryData();
    baulichtSockel.material = brassMaterial;
    baulichtSockel.castShadow = true;
    baulichtSockel.receiveShadow = true;
    // The wall is at local Z = 0 (after group rotation).
    // The Sockel goes from -0.25 to 0.25.
    baulichtSockel.position.set(0, 0, 0.25); // Push it out so it starts at the wall
    baulichtGroup.add(baulichtSockel);

    // The Light Surface (Decal with Baugitter)
    const baulichtSurface = new Object3D("Baulicht_Surface");
    baulichtSurface.geometry = new Ground({ width: 2.8, depth: 2.8 }).getGeometryData();
    baulichtSurface.material = portMaterial;
    baulichtSurface.castShadow = false;
    // Plane is on XZ plane (+Y normal). Rotate X by 90deg to face +Z
    baulichtSurface.rotation.x = Math.PI / 2;
    // Place it exactly on top of the Sockel
    baulichtSurface.position.set(0, 0, 0.51);
    baulichtGroup.add(baulichtSurface);

    // Bezel (Torus) connecting the Plane smoothly to the Gear Sockel
    const baulichtBezel = new Object3D("Baulicht_Bezel");
    baulichtBezel.geometry = new Torus({
      radius: 1.55,
      tube: 0.2,
      radialSegments: 16,
      tubularSegments: 64,
    }).getGeometryData();
    baulichtBezel.material = brassMaterial;
    baulichtBezel.castShadow = true;
    baulichtBezel.receiveShadow = true;
    baulichtBezel.rotation.x = Math.PI / 2; // Flat against the wall
    baulichtBezel.position.set(0, 0, 0.51); // Sit exactly at the plane level
    baulichtGroup.add(baulichtBezel);

    this.scene.add(baulichtGroup);

    // Add the SpotLight back to the Baulicht
    const portLight = new SpotLight({
      color: new Color(1, 0.904, 0.73),
      intensity: 10.0,
      direction: new Vector3D(-1, -0.2, 0), // Pointing -X (from right wall to left wall)
      angle: Math.PI / 4,
      penumbra: 0.5,
      distance: 40.0,
    });
    portLight.position.set(8.85, 4, -5); // In front of Baulicht_Surface (x=8.98) so Baulicht_Sockel does not self-occlude shadows in WebGL2
    portLight.castShadow = true;
    portLight.shadowResolution = 1024;
    portLight.shadowBias = 0.015;
    this._portLight = portLight;

    // Add our new Behavior to the light
    const flickerColor = new Color(1.0, 0.0, 0.0); // Deep red when it flickers/dims
    this._portLightBehavior = new FlickerBehavior({
      onUpdate: (multiplier: number, target: Object3D): void => {
        if (target instanceof SpotLight) {
          target.intensity = this._portLightBaseIntensity * multiplier;

          const blendFactor = 1.0 - multiplier;
          const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

          target.color.r = lerp(this._portLightBaseColor.r, flickerColor.r, blendFactor);
          target.color.g = lerp(this._portLightBaseColor.g, flickerColor.g, blendFactor);
          target.color.b = lerp(this._portLightBaseColor.b, flickerColor.b, blendFactor);

          if (this._portMaterial) {
            this._portMaterial.emissiveIntensity = (target.intensity / 10.0) * 3.0;
          }
        }
      },
    });
    this._portLight.addBehavior(this._portLightBehavior);

    // Attach Proximity Sensor to increase flicker speed and intensity when player approaches
    this._portLight.addBehavior(
      new ProximitySensorBehavior({
        targetObj: this.camera, // The player
        radius: 15.0, // Start reacting at 15 units away so it's easier to notice
        minDistance: 2.0, // Max intensity at 2 unit distance
        onUpdate: (factor: number): void => {
          // Compose with the HUD base intensity instead of overwriting it.
          this._portProximityBoost = 1.0 + 1.5 * factor;
          this._portLightBaseIntensity =
            this._hudState.portLightIntensity * this._portProximityBoost;

          // Reduce stable time (0% at full proximity, i.e., constant flickering)
          this._portLightBehavior.options.minStableTime = 2.0 * (1.0 - factor);
          this._portLightBehavior.options.maxStableTime = 6.0 * (1.0 - factor);

          // Speed up the flickering itself
          this._portLightBehavior.options.minFlickerTime = 0.2 - 0.1 * factor;
        },
      }),
    );

    this.scene.add(portLight);

    // 6. Workbench Table under the Right Porthole (Front Wall)
    const table = new WorkbenchTable("MyWorkbench", {
      width: 3,
      depth: 1.2,
      height: 1,
      woodMaterial: oakMaterial,
      metalMaterial: steelMaterial,
    });
    table.position.set(5, 0, -18.8); // X=5 (under right porthole), Z=-18.8 (close to front wall at Z=-19.5)
    this.scene.add(table);

    // Add a small light to highlight the table in the dark corner
    const tableLight = new SpotLight({
      color: new Color(1, 0.953, 0.85),
      intensity: 3.0,
      direction: new Vector3D(0, -1, 0),
      angle: Math.PI / 3,
      distance: 10.0,
    });
    tableLight.position.set(5, 4, -18.8);
    tableLight.castShadow = true;
    this.scene.add(tableLight);

    // 6.b Laboratory Glassware on the Table -- 4 Erlenmeyer flasks, 4 apothecary bottles and
    // 4 Teqler measuring cylinders (12 total), each a unique color, 2 randomized-but-sensible
    // sizes per vessel type, scattered randomly across the tabletop with no footprint overlaps
    // and no overhang past the table edge.

    // 12 hues spaced 30 degrees apart at fixed saturation/lightness -- every color stays clearly
    // distinguishable from its neighbors by eye, not just numerically different.
    function hslToRgbTuple(
      hueDeg: number,
      saturation: number,
      lightness: number,
    ): [number, number, number] {
      const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
      const x = c * (1 - Math.abs(((hueDeg / 60) % 2) - 1));
      const m = lightness - c / 2;
      let r = 0;
      let g = 0;
      let b = 0;
      if (60 > hueDeg) {
        r = c;
        g = x;
      } else if (120 > hueDeg) {
        r = x;
        g = c;
      } else if (180 > hueDeg) {
        g = c;
        b = x;
      } else if (240 > hueDeg) {
        g = x;
        b = c;
      } else if (300 > hueDeg) {
        r = x;
        b = c;
      } else {
        r = c;
        b = x;
      }
      return [r + m, g + m, b + m];
    }

    const glassColorPalette = Array.from({ length: 12 }, (_, i) => {
      const [r, g, b] = hslToRgbTuple(i * 30, 0.7, 0.45);
      const glass = new GlassMaterial({
        color: new Color(r, g, b, 1.0),
        roughness: 0.03,
        metallic: 0.0,
        ior: 1.52,
        thickness: 0.25,
        transmission: 0.95,
      });
      glass.cullMode = CullMode.NONE;
      return glass;
    });

    function shuffled<T>(arr: T[]): T[] {
      const out = [...arr];
      for (let i = out.length - 1; 0 < i; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j]!, out[i]!];
      }
      return out;
    }

    // Every vessel below draws from this shuffled, non-repeating pool -- guarantees each of the
    // 12 gets its own unique color.
    const colorPool = shuffled(glassColorPalette);
    let nextColorIndex = 0;
    const nextGlassColor = (): GlassMaterial => colorPool[nextColorIndex++]!;

    const randInRange = (min: number, max: number): number => min + Math.random() * (max - min);

    // Table surface bounds (matches WorkbenchTable width:3 / depth:1.2 / position above).
    const tableCenterX = 5;
    const tableCenterZ = -18.8;
    const tableHalfWidth = 1.5;
    const tableHalfDepth = 0.6;
    const tableEdgeMargin = 0.02;
    const vesselMinGap = 0.03;

    const placedVessels: { x: number; z: number; footprintRadius: number }[] = [];

    function placeVessel(footprintRadius: number): { x: number; z: number } {
      const maxOffsetX = tableHalfWidth - footprintRadius - tableEdgeMargin;
      const maxOffsetZ = tableHalfDepth - footprintRadius - tableEdgeMargin;
      for (let attempt = 0; 400 > attempt; attempt++) {
        const x = tableCenterX + randInRange(-maxOffsetX, maxOffsetX);
        const z = tableCenterZ + randInRange(-maxOffsetZ, maxOffsetZ);
        const overlaps = placedVessels.some(
          (v) => Math.hypot(x - v.x, z - v.z) < footprintRadius + v.footprintRadius + vesselMinGap,
        );
        if (!overlaps) {
          placedVessels.push({ x, z, footprintRadius });
          return { x, z };
        }
      }
      throw new Error("Could not place workbench glassware without overlap after 400 attempts.");
    }

    // 4 instances per vessel type: 2 randomly generated (but lab-glassware-sensible) sizes,
    // split 2/2 across the 4 instances in random order.
    interface VesselSize {
      radius: number;
      height: number;
    }
    const sizeAssignmentFor = (small: VesselSize, large: VesselSize): VesselSize[] =>
      shuffled([small, small, large, large]);

    // -- Erlenmeyer flasks --
    const flaskSizeAssignment = sizeAssignmentFor(
      { radius: randInRange(0.13, 0.17), height: randInRange(0.36, 0.46) },
      { radius: randInRange(0.19, 0.24), height: randInRange(0.5, 0.62) },
    );
    for (let i = 0; 4 > i; i++) {
      const size = flaskSizeAssignment[i]!;
      const { x, z } = placeVessel(size.radius);
      const flask = new ErlenmeyerFlask(`ErlenmeyerFlask_${i}`, {
        radius: size.radius,
        height: size.height,
        glassMaterial: nextGlassColor(),
      });
      flask.position.set(x, 1, z);
      this.scene.add(flask);
    }

    // -- Apothecary bottles --
    const bottleSizeAssignment = sizeAssignmentFor(
      { radius: randInRange(0.09, 0.12), height: randInRange(0.36, 0.44) },
      { radius: randInRange(0.14, 0.18), height: randInRange(0.52, 0.62) },
    );
    for (let i = 0; 4 > i; i++) {
      const size = bottleSizeAssignment[i]!;
      const { x, z } = placeVessel(size.radius);
      const bottle = new ApothecaryBottle(`ApothecaryBottle_${i}`, {
        radius: size.radius,
        height: size.height,
        glassMaterial: nextGlassColor(),
      });
      bottle.position.set(x, 1, z);
      this.scene.add(bottle);
    }

    // -- Teqler measuring cylinders -- the hexagonal foot flares out to radius * 1.7, so that
    // (not the tube radius) is the true footprint for placement/overlap purposes.
    const cylinderSizeAssignment = sizeAssignmentFor(
      { radius: randInRange(0.045, 0.06), height: randInRange(0.32, 0.42) },
      { radius: randInRange(0.065, 0.085), height: randInRange(0.5, 0.65) },
    );
    for (let i = 0; 4 > i; i++) {
      const size = cylinderSizeAssignment[i]!;
      const footprintRadius = size.radius * 1.7;
      const { x, z } = placeVessel(footprintRadius);
      const color = nextGlassColor();
      const cylinder = new TeqlerMeasuringCylinder(`TeqlerMeasuringCylinder_${i}`, {
        radius: size.radius,
        height: size.height,
        glassMaterial: color,
        footMaterial: color,
        scaleMarkMaterial: color,
      });
      cylinder.position.set(x, 1, z);
      this.scene.add(cylinder);
    }

    // 7. Lighting: Ambient (Increased to balance contrast and prevent pitch-black shadows)
    this._ambientLight = new AmbientLight({
      color: new Color(0.351, 0.351, 0.422),
      intensity: 1.26,
    });
    this.scene.add(this._ambientLight);

    // 7. Lighting: Moon/Ocean rays coming from above/side (Dimmed)
    const oceanLight = new DirectionalLight({ color: new Color(0.659, 0.85, 1), intensity: 1.0 }); // Increased for visibility
    oceanLight.direction.set(1, -1, 0);
    oceanLight.castShadow = true; // Enable CSM Shadows
    oceanLight.shadowBias = 0.005;
    this.scene.add(oceanLight);
    this._oceanLight = oceanLight;

    // 7. Camera & Controls (FPS)
    this.camera.setStrategy(CameraStrategyType.FPS);
    this._resetCameraView();

    // Initialize collision octree (world boundaries: -30 to 30)
    this.scene.initOctrees(new BoundingBox(new Vector3D(-30, -5, -50), new Vector3D(30, 15, 50)));

    // Add WASD/Mouse controller with collisions
    const fpsController = new FPSController({
      input: this.input,
      moveSpeed: 5.0,
      enableCollision: true,
      scene: this.scene,
      collisionRadius: 0.8,
    });
    this.camera.addBehavior(fpsController);

    // Pointer Lock
    this.canvas.addEventListener("click", (): void => {
      if (!this.input.isPointerLocked) {
        this.input.requestPointerLock(this.canvas);
      }
    });

    this._createHud();
  }

  private _resetCameraView(): void {
    this.camera.position.set(START_CAMERA_POS[0], START_CAMERA_POS[1], START_CAMERA_POS[2]);
    this.camera.theta = START_CAMERA_THETA;
    this.camera.phi = START_CAMERA_PHI;
    this.camera.updateViewMatrix();
  }

  private _applyFluidPreset(fluidId: HideoutFluidId): void {
    const preset = HIDEOUT_FLUID_PRESETS[fluidId];
    this._hudState.fluidId = fluidId;
    this._hudState.causticStrength = preset.causticStrength;

    if (this._liquidMaterial) {
      this._liquidMaterial.color.set(
        preset.shallowColor[0],
        preset.shallowColor[1],
        preset.shallowColor[2],
      );
      this._liquidMaterial.deepWaterColor.set(
        preset.deepColor[0],
        preset.deepColor[1],
        preset.deepColor[2],
      );
      this._liquidMaterial.edgeColor.set(
        preset.edgeColor[0],
        preset.edgeColor[1],
        preset.edgeColor[2],
      );
      this._liquidMaterial.waterAbsorption = [...preset.waterAbsorption];
      this._liquidMaterial.causticStrength = preset.causticStrength;
      this._liquidMaterial.styleId = preset.styleId;
    }

    const overflowFluid: FluidProperties = {
      ...FLUID_PRESETS[FluidPreset.SEAWATER],
      dynamicViscosity: preset.viscosity,
      ior: preset.ior,
      absorptionPerMm: preset.puddleAbsorption,
      scatterAlbedo: preset.puddleScatterAlbedo,
      scatteringPerMm: preset.puddleScatteringPerMm,
      surfactant: fluidId === "oil" ? 0.35 : 0.15,
    };
    const overflowSurface = deriveSurfaceParams(
      overflowFluid,
      DROP_PRESETS[DropPreset.BRANCH_DRIPS],
    );
    for (const puddleMat of this._puddleMaterials) {
      puddleMat.setDropSurfaceParams(overflowSurface);
    }
    this._hud?.sync(this._hudState);
  }

  private _createHud(): void {
    this._hud?.dispose();
    this._hud = new Hud({
      initialState: this._hudState,
      engine: this,
      actions: {
        onFluidChange: (fluidId: HideoutFluidId): void => this._applyFluidPreset(fluidId),
        onWaveSpeed: (value: number): void => {
          this._hudState.waveSpeed = value;
          if (this._liquidMaterial) this._liquidMaterial.speed = value;
        },
        onCausticStrength: (value: number): void => {
          this._hudState.causticStrength = value;
          if (this._liquidMaterial) this._liquidMaterial.causticStrength = value;
        },
        onDripIntensity: (value: number): void => {
          this._hudState.dripIntensity = value;
          for (const puddleMat of this._puddleMaterials) {
            puddleMat.dripIntensity = value;
          }
        },
        onOceanLightColor: (hex: string): void => {
          this._hudState.oceanLightColor = hex;
          this._oceanLight.color = Color.fromHex(hex);
        },
        onOceanLightIntensity: (value: number): void => {
          this._hudState.oceanLightIntensity = value;
          this._oceanLight.intensity = value;
        },
        onBasinLightColor: (hex: string): void => {
          this._hudState.basinLightColor = hex;
          const col = Color.fromHex(hex);
          this._basinLight.color = col;
          this._basinRimFillLight.color = col.clone();
        },
        onBasinLightIntensity: (value: number): void => {
          this._hudState.basinLightIntensity = value;
          this._basinLight.intensity = value;
          this._basinRimFillLight.intensity = value * 0.44;
        },
        onPortLightColor: (hex: string): void => {
          this._hudState.portLightColor = hex;
          this._portLightBaseColor = Color.fromHex(hex);
          if (this._portMaterial) {
            this._portMaterial.emissiveColor = this._portLightBaseColor.clone();
          }
        },
        onPortLightIntensity: (value: number): void => {
          this._hudState.portLightIntensity = value;
          this._portLightBaseIntensity = value * this._portProximityBoost;
        },
        onAmbientColor: (hex: string): void => {
          this._hudState.ambientColor = hex;
          this._ambientLight.color = Color.fromHex(hex);
        },
        onAmbientIntensity: (value: number): void => {
          this._hudState.ambientIntensity = value;
          this._ambientLight.intensity = value;
        },
        onCratesEnabled: (enabled: boolean): void => {
          this._hudState.cratesEnabled = enabled;
          if (this._crateSpawner) this._crateSpawner.enabled = enabled;
        },
        onCrateInterval: (value: number): void => {
          this._hudState.crateInterval = value;
          if (this._crateSpawner) this._crateSpawner.interval = value;
        },
        onDropCrateNow: (): void => {
          this._crateSpawner?.triggerNow();
        },
        onGearSpeedScale: (value: number): void => {
          this._hudState.gearSpeedScale = value;
          this._gearSpeedScale = value;
        },
        onCeilingDropsEnabled: (enabled: boolean): void => {
          this._hudState.ceilingDropsEnabled = enabled;
          this._ceilingDropsEnabled = enabled;
          if (!enabled) {
            for (const drop of this._waterDrops) {
              drop.active = false;
              drop.obj.position.y = -4;
            }
          }
        },
        onResetAll: (): void => {
          this._resetAll();
        },
        onToggleOpen: (open: boolean): void => {
          if (open && document.pointerLockElement === this.canvas) {
            document.exitPointerLock();
          }
        },
      },
    });
  }

  private _resetAll(): void {
    const defaults = defaultHudState();
    this._hudState = defaults;
    this._applyFluidPreset(defaults.fluidId);
    if (this._liquidMaterial) this._liquidMaterial.speed = defaults.waveSpeed;
    for (const puddleMat of this._puddleMaterials) {
      puddleMat.dripIntensity = defaults.dripIntensity;
    }

    this._oceanLight.color = Color.fromHex(defaults.oceanLightColor);
    this._oceanLight.intensity = defaults.oceanLightIntensity;
    this._basinLight.color = Color.fromHex(defaults.basinLightColor);
    this._basinLight.intensity = defaults.basinLightIntensity;
    this._basinRimFillLight.color = new Color(0.6, 0.85, 0.98);
    this._basinRimFillLight.intensity = 2.2;
    this._portLightBaseColor = Color.fromHex(defaults.portLightColor);
    this._portProximityBoost = 1.0;
    this._portLightBaseIntensity = defaults.portLightIntensity;
    if (this._portMaterial) this._portMaterial.emissiveColor = this._portLightBaseColor.clone();
    this._ambientLight.color = Color.fromHex(defaults.ambientColor);
    this._ambientLight.intensity = defaults.ambientIntensity;

    if (this._crateSpawner) {
      this._crateSpawner.enabled = defaults.cratesEnabled;
      this._crateSpawner.interval = defaults.crateInterval;
    }
    this._gearSpeedScale = defaults.gearSpeedScale;
    this._ceilingDropsEnabled = defaults.ceilingDropsEnabled;
    this._resetCameraView();
    this._hud?.sync(this._hudState);
  }

  protected override onKeyDown(event: KeyboardEvent): void {
    super.onKeyDown(event);
    if (this._hud?.handleKey(event)) {
      event.preventDefault();
    }
  }

  public override destroy(): void {
    this._hud?.dispose();
    super.destroy();
  }

  protected override update(deltaTime: number): void {
    this._time += deltaTime;

    if (this._portLight && this._portMaterial) {
      // Sync the light bulb's emissive intensity with the actual flickering light intensity
      this._portMaterial.emissiveIntensity = (this._portLight.intensity / 10.0) * 3.0;
    }

    // Adjust base porthole light intensity via NumpadAdd (+) and NumpadSubtract (-)
    if (
      this.input.isPressed("NumpadAdd") ||
      this.input.isPressed("Equal") ||
      this.input.isPressed("BracketRight")
    ) {
      this._hudState.portLightIntensity += deltaTime * 5.0;
      this._portLightBaseIntensity = this._hudState.portLightIntensity * this._portProximityBoost;
      this._hud?.sync(this._hudState);
      console.log(`[Porthole] Base Intensity: ${this._hudState.portLightIntensity.toFixed(2)}`);
    }
    if (
      this.input.isPressed("NumpadSubtract") ||
      this.input.isPressed("Minus") ||
      this.input.isPressed("Slash")
    ) {
      this._hudState.portLightIntensity = Math.max(
        0.0,
        this._hudState.portLightIntensity - deltaTime * 5.0,
      );
      this._portLightBaseIntensity = this._hudState.portLightIntensity * this._portProximityBoost;
      this._hud?.sync(this._hudState);
      console.log(`[Porthole] Base Intensity: ${this._hudState.portLightIntensity.toFixed(2)}`);
    }

    // Update gears
    for (let i = 0; i < this._gears.length; i++) {
      const g = this._gears[i]!;
      g.obj.rotation.z += g.speed * this._gearSpeedScale * deltaTime;
    }

    // Update liquid material time & planar reflections
    if (this._liquidMaterial) {
      this._liquidMaterial.time = this._time;
    }
    this._reflection?.updateReflection(this.scene, this.camera, this.renderer);
    for (let i = 0; i < this._puddleMaterials.length; i++) {
      const puddleMat = this._puddleMaterials[i]!;
      puddleMat.time = this._time;
      puddleMat.setCameraFootprint(this.defaultFov, this.canvas.height);
    }

    // Update Water Drops
    for (let i = 0; i < this._waterDrops.length; i++) {
      const drop = this._waterDrops[i]!;
      if (drop.active) {
        drop.velocityY -= 15.0 * deltaTime; // Gravity
        drop.obj.position.y += drop.velocityY * deltaTime;

        // Motion blur stretch
        const stretch = 1.0 + Math.abs(drop.velocityY) * 0.15;
        drop.obj.setScale(1.0, stretch, 1.0);

        if (drop.obj.position.y <= 0.1) {
          drop.active = false;
          drop.obj.position.y = -4; // Hide (but stay within Octree Y > -5)
        }
      } else if (this._ceilingDropsEnabled) {
        // Spawn chance based on time
        if (Math.random() < 1.0 * deltaTime) {
          // e.g. at 60 FPS, 1.6% chance per frame per drop
          drop.active = true;
          drop.velocityY = 0;
          // Random position on the ceiling
          const rx = (Math.random() - 0.5) * 16; // -8 to 8
          const rz = (Math.random() - 0.5) * 26 + 5; // -8 to 18
          drop.obj.position.set(rx, 9.8, rz);
          drop.obj.setScale(1.0, 1.0, 1.0);
        }
      }
    }
  }
}

// === START THE ENGINE ===
const app = new Showcase();
app.start().catch((err: unknown) => console.error("[Showcase12] Failed to start:", err));
