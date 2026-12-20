import { Behavior, BoundingBox, BoundingSphere, Object3D } from "@small-world-machine/engine";

const HOME_STIFFNESS = 3.0; // 1/s^2, soft spring back to the pool column
const HOME_DAMPING = 1.6; // 1/s, calms horizontal drift
const BODY_YAW_SPEED = 0.25; // rad/s

const GRAVITY = 9.81;
const DROP_TUMBLE_X = 2.2; // rad/s while falling
const DROP_TUMBLE_Z = 1.5; // rad/s while falling
const DEFAULT_BOB_STIFFNESS = 40.0; // 1/s^2, spring back to the surface after the splash
const DEFAULT_BOB_DAMPING = 4.0; // 1/s
const DEFAULT_IMPACT_SINK = 0.0; // extra downward velocity impulse on impact (m/s)
const DEFAULT_BOB_DURATION = 4.0; // s until the dropper resets for the next drop
const DEFAULT_TUMBLE_SCALE = 1.0;

/** Tunable splash-spring response for {@link SplashDropBehavior}. */
export interface SplashPhysicsConfig {
  /** Spring stiffness pulling the prop back to the surface (1/s^2). Default 40.0. */
  stiffness?: number;
  /** Vertical velocity damping during bobbing (1/s). Default 4.0. */
  damping?: number;
  /** Extra downward velocity dip applied on impact for heavy/viscous fluids (m/s). Default 0.0. */
  impactSink?: number;
  /** Seconds spent bobbing at the surface before resetting for the next drop. Default 4.0. */
  bobDuration?: number;
  /** Multiplier on falling tumble angular speeds. Default 1.0. */
  tumbleScale?: number;
}

/** Volume of a physics body's bounds, the same measure the buoyancy solver displaces. */
function boundsVolume(bounds: BoundingBox | BoundingSphere | object): number {
  if (bounds instanceof BoundingBox) {
    return (
      (bounds.max.x - bounds.min.x) * (bounds.max.y - bounds.min.y) * (bounds.max.z - bounds.min.z)
    );
  }
  if (bounds instanceof BoundingSphere) {
    return (4 / 3) * Math.PI * bounds.radius ** 3;
  }
  return 0;
}

/**
 * Keeps a floating physics body inside its pool: a soft spring pulls it back towards its home
 * column and light damping calms the drift, while the vertical motion stays purely buoyancy.
 * The mass is derived from the body's volume once its bounds exist, so `submersion` is the
 * fraction of the volume that sits below the surface at rest in fluid of density 1.
 */
export class PoolHomeBehavior extends Behavior {
  private _massAssigned = false;

  constructor(
    private readonly _homeX: number,
    private readonly _homeZ: number,
    private readonly _submersion: number,
  ) {
    super();
  }

  public override update(): void {
    const target = this.target;
    if (!(target instanceof Object3D) || !target.rigidBody || !target.bounds) return;
    const body = target.rigidBody;
    if (!this._massAssigned) {
      body.mass = this._submersion * boundsVolume(target.bounds);
      this._massAssigned = true;
    }
    body.angularVelocity.y = BODY_YAW_SPEED;
    const mass = body.mass;
    body.forces.x +=
      mass * (-HOME_STIFFNESS * (target.position.x - this._homeX) - HOME_DAMPING * body.velocity.x);
    body.forces.z +=
      mass * (-HOME_STIFFNESS * (target.position.z - this._homeZ) - HOME_DAMPING * body.velocity.z);
  }
}

/**
 * Periodically drops the attached object into the pool from above, lets it splash (impact +
 * tumble), then settles it into a damped bob at the liquid surface before resetting for the next
 * drop.
 */
export interface SplashDropOptions {
  onImpact?: (x: number, z: number, speed: number) => void;
  physics?: SplashPhysicsConfig | undefined;
}

export class SplashDropBehavior extends Behavior {
  private _state: "WAITING" | "FALLING" | "BOBBING" = "WAITING";
  private _velocityY = 0;
  private _waitTimer: number;
  private _bobTimer = 0;
  private readonly _onImpact: ((x: number, z: number, speed: number) => void) | undefined;
  private readonly _stiffness: number;
  private readonly _damping: number;
  private readonly _impactSink: number;
  private readonly _bobDuration: number;
  private readonly _tumbleScale: number;

  constructor(
    private readonly _surfaceY: number,
    private readonly _spawnY: number,
    private readonly _spawnDelay: number,
    options: SplashDropOptions = {},
  ) {
    super();
    this._waitTimer = _spawnDelay;
    this._onImpact = options.onImpact;
    const physics = options.physics;
    this._stiffness = physics?.stiffness ?? DEFAULT_BOB_STIFFNESS;
    this._damping = physics?.damping ?? DEFAULT_BOB_DAMPING;
    this._impactSink = physics?.impactSink ?? DEFAULT_IMPACT_SINK;
    this._bobDuration = physics?.bobDuration ?? DEFAULT_BOB_DURATION;
    this._tumbleScale = physics?.tumbleScale ?? DEFAULT_TUMBLE_SCALE;
  }

  public override update(deltaTime: number): void {
    const target = this.target;
    if (!(target instanceof Object3D)) return;

    if ("WAITING" === this._state) {
      this._waitTimer -= deltaTime;
      if (this._waitTimer <= 0) {
        target.position.y = this._spawnY;
        this._velocityY = 0;
        this._state = "FALLING";
      }
      return;
    }

    if ("FALLING" === this._state) {
      this._velocityY -= GRAVITY * deltaTime;
      target.position.y += this._velocityY * deltaTime;
      target.rotation.x += deltaTime * DROP_TUMBLE_X * this._tumbleScale;
      target.rotation.z += deltaTime * DROP_TUMBLE_Z * this._tumbleScale;
      if (target.position.y <= this._surfaceY) {
        target.position.y = this._surfaceY;
        this._state = "BOBBING";
        this._bobTimer = 0;
        const impactSpeed = Math.min(Math.abs(this._velocityY) / GRAVITY, 1.0);
        if (this._impactSink > 0) {
          this._velocityY -= this._impactSink;
        }
        if (this._onImpact) {
          this._onImpact(target.position.x, target.position.z, impactSpeed);
        }
      }
      return;
    }

    // BOBBING: damped spring back to rest at the surface
    const displacement = target.position.y - this._surfaceY;
    const springForce = -this._stiffness * displacement;
    const dampingForce = -this._damping * this._velocityY;
    this._velocityY += (springForce + dampingForce) * deltaTime;
    target.position.y += this._velocityY * deltaTime;
    this._bobTimer += deltaTime;
    if (this._bobTimer > this._bobDuration) {
      this._state = "WAITING";
      this._waitTimer = this._spawnDelay;
      target.rotation.set(0, target.rotation.y, 0);
    }
  }
}
