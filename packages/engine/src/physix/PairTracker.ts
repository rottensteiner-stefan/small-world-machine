import { Vector3D } from "../math/index.js";
import type { EventDispatcherImpl } from "../core/events/EventDispatcherImpl.js";
import type { Collidable } from "../interfaces/index.js";

/** A resolved contact pair between two world colliders. */
export interface ContactPair {
  first: Collidable;
  second: Collidable;
  idA: number;
  idB: number;
  colliding: boolean;
  normal: Vector3D;
  depth: number;
  /** World-space contact point cached during the pre-PGS narrow-phase pass. */
  contactPt?: Vector3D;
  /** World-space lever arm from body A center of mass to contactPt. */
  rA?: Vector3D;
  /** World-space lever arm from body B center of mass to contactPt. */
  rB?: Vector3D;
  /** Cached normal effective inverse mass (`invMassA + invMassB + kRotN`). */
  effInvMassN?: number;
  /** Accumulated normal impulse magnitude over this step's solver iterations (always >= 0). */
  accNormalImpulse: number;
  /** Accumulated friction impulse (world vector, length <= mu * accNormalImpulse). */
  accFriction: Vector3D;
  /** Target relative normal velocity (restitution bounce) fixed on the first iteration. */
  bounceTarget: number;
}

/** A persistent pair state used to derive enter/stay/exit events across frames. */
export interface ContactPairState {
  objectA: Collidable;
  objectB: Collidable;
  normal: Vector3D;
  depth: number;
  impulse: number;
  accNormalImpulse: number;
  accFriction: Vector3D;
  /**
   * Set by {@link PairTracker.trackTrigger} / {@link PairTracker.trackCollision}: whether the pair
   * was already tracked last step (enter vs. stay). Lives on the pooled state so tracking a pair
   * allocates nothing.
   */
  wasPresent: boolean;
}

/** Exclusive upper bound for ids usable in {@link pairKey} (`a * 2^26 + b` stays below 2^53). */
export const PAIR_ID_LIMIT = 67108864;
const PAIR_ID_SHIFT = 67108864;

/**
 * Pair key combining two ids into one exact, allocation-free double (`min * 2^26 + max`).
 * Symmetric canonical ordering: `key(a, b) === key(b, a)`. This is the single pair key
 * implementation in the engine; every pair consumer (discovery dedup, lifecycle state)
 * derives its identities from here.
 *
 * Both ids must be integers in `[0, PAIR_ID_LIMIT)`; larger ids would alias other pairs, so
 * they fail fast instead. Object ids are dense counters and the system's internal ids start at
 * `2^25`, so this holds unless an app assigns its own huge `collider.id` values.
 */
export function pairKey(idA: number, idB: number): number {
  const a = idA < idB ? idA : idB;
  const b = idA < idB ? idB : idA;
  if (!(a >= 0 && b < PAIR_ID_LIMIT) || a !== Math.floor(a) || b !== Math.floor(b)) {
    throw new RangeError(
      `pairKey: ids must be integers in [0, ${PAIR_ID_LIMIT}), got (${idA}, ${idB})`,
    );
  }
  return a * PAIR_ID_SHIFT + b;
}

/**
 * Single owner of pair identity and lifecycle for one physics step.
 *
 * This consolidates everything that used to be split across the owner system and the contact
 * solver: the pair-key implementation, the per-step discovery dedup set, the pooled
 * `ContactPair` entries fed to the solve step, and the pooled enter/stay/exit `ContactPairState`
 * bookkeeping used to derive trigger/collision events across frames. The pools are returned to
 * the tracker after every step, so a leaked or double-held pair cannot grow the pool unboundedly.
 *
 * The tracker is not re-entrant: one instance is used by one solve pass at a time.
 */
export class PairTracker {
  // --- Per-step discovery dedup -------------------------------------------------------------
  private readonly _seenKeys = new Set<number>();

  // --- Pooled ContactPair entries (owned by the broadphase discovery, consumed by the solver) --
  private readonly _pairPool: ContactPair[] = [];
  private _activePairs: ContactPair[] = [];

  // --- Pooled enter/stay/exit state (owned by the solver's lifecycle bookkeeping) ------------
  private readonly _statePool: ContactPairState[] = [];
  private _currentTriggerPairs = new Map<number, ContactPairState>();
  private _prevTriggerPairs = new Map<number, ContactPairState>();
  private _currentCollisionPairs = new Map<number, ContactPairState>();
  private _prevCollisionPairs = new Map<number, ContactPairState>();

  /** The pairs discovered this step (sorted in place by the caller before solving). */
  public get activePairs(): ContactPair[] {
    return this._activePairs;
  }

  /** Call at the start of a physics step so the previous discovery set is forgotten. */
  public beginDiscovery(): void {
    this._seenKeys.clear();
  }

  /**
   * Marks a pair as part of this step's discovery. Returns `true` only the first time the pair
   * is seen within the step, so the broadphase discovers each unordered pair exactly once.
   */
  public markDiscovered(idA: number, idB: number): boolean {
    const key = pairKey(idA, idB);
    if (this._seenKeys.has(key)) return false;
    this._seenKeys.add(key);
    return true;
  }

  /** Acquires a pooled ContactPair entry and registers it as an active pair for this step. */
  public acquirePair(first: Collidable, second: Collidable, idA: number, idB: number): ContactPair {
    const pair = this._pairPool.pop();
    let entry: ContactPair;
    if (pair) {
      pair.first = first;
      pair.second = second;
      pair.idA = idA;
      pair.idB = idB;
      pair.colliding = false;
      pair.normal.set(0, 0, 0);
      pair.depth = 0;
      (pair.contactPt ??= new Vector3D()).set(0, 0, 0);
      (pair.rA ??= new Vector3D()).set(0, 0, 0);
      (pair.rB ??= new Vector3D()).set(0, 0, 0);
      pair.effInvMassN = 0;
      pair.accNormalImpulse = 0;
      pair.accFriction.set(0, 0, 0);
      pair.bounceTarget = 0;
      entry = pair;
    } else {
      entry = {
        first,
        second,
        idA,
        idB,
        colliding: false,
        normal: new Vector3D(),
        depth: 0,
        contactPt: new Vector3D(),
        rA: new Vector3D(),
        rB: new Vector3D(),
        effInvMassN: 0,
        accNormalImpulse: 0,
        accFriction: new Vector3D(),
        bounceTarget: 0,
      };
    }
    this._activePairs.push(entry);
    return entry;
  }

  /** Returns every active pair entry to the pool and empties the active list (end of step). */
  public releasePairs(): void {
    for (let i = 0; i < this._activePairs.length; i++) {
      this._pairPool.push(this._activePairs[i]!);
    }
    this._activePairs.length = 0;
  }

  /**
   * Registers a trigger pair for this step and returns its pooled state; `state.wasPresent` says
   * whether the pair was already present last step (so the caller can dispatch enter vs. stay, then the shared
   * `physics:trigger` / `physics:collision` events).
   */
  public trackTrigger(key: number): ContactPairState {
    let state = this._currentTriggerPairs.get(key);
    if (!state) {
      state = this._acquireState();
      this._currentTriggerPairs.set(key, state);
    }
    state.wasPresent = this._prevTriggerPairs.has(key);
    return state;
  }

  /** See {@link trackTrigger} — the collision-pair counterpart. */
  public trackCollision(key: number): ContactPairState {
    let state = this._currentCollisionPairs.get(key);
    if (!state) {
      state = this._acquireState();
      this._currentCollisionPairs.set(key, state);
    }
    state.wasPresent = this._prevCollisionPairs.has(key);
    return state;
  }

  /**
   * Retrieves the collision state tracked during the previous step for the given pair key, if any.
   * Used by {@link ContactSolver} to warm-start accumulated PGS impulses on resting contacts.
   */
  public getPreviousCollisionState(key: number): ContactPairState | undefined {
    return this._prevCollisionPairs.get(key);
  }

  /**
   * Ends the step's lifecycle bookkeeping: dispatches `exit` events for every previously tracked
   * pair that did not recur, releases the previous states back to the pool and rolls the current
   * maps into the previous slot for the next step. Must be called exactly once per step.
   */
  public endStep(events: EventDispatcherImpl): void {
    for (const [key, state] of this._prevTriggerPairs) {
      if (!this._currentTriggerPairs.has(key)) {
        events.dispatchEvent("physics:trigger-exit", {
          objectA: state.objectA,
          objectB: state.objectB,
        });
      }
      this._releaseState(state);
    }
    this._prevTriggerPairs.clear();
    const tempTrig = this._prevTriggerPairs;
    this._prevTriggerPairs = this._currentTriggerPairs;
    this._currentTriggerPairs = tempTrig;

    for (const [key, state] of this._prevCollisionPairs) {
      if (!this._currentCollisionPairs.has(key)) {
        events.dispatchEvent("physics:collision-exit", {
          objectA: state.objectA,
          objectB: state.objectB,
        });
      }
      this._releaseState(state);
    }
    this._prevCollisionPairs.clear();
    const tempColl = this._prevCollisionPairs;
    this._prevCollisionPairs = this._currentCollisionPairs;
    this._currentCollisionPairs = tempColl;
  }

  /**
   * Releases all tracked pair state and resets the enter/stay/exit bookkeeping.
   */
  public clear(): void {
    for (const [, state] of this._prevTriggerPairs) {
      this._releaseState(state);
    }
    this._prevTriggerPairs.clear();
    for (const [, state] of this._currentTriggerPairs) {
      this._releaseState(state);
    }
    this._currentTriggerPairs.clear();
    for (const [, state] of this._prevCollisionPairs) {
      this._releaseState(state);
    }
    this._prevCollisionPairs.clear();
    for (const [, state] of this._currentCollisionPairs) {
      this._releaseState(state);
    }
    this._currentCollisionPairs.clear();
    this.releasePairs();
    this._seenKeys.clear();
  }

  private _acquireState(): ContactPairState {
    const s = this._statePool.pop();
    if (s) {
      s.depth = 0;
      s.impulse = 0;
      s.accNormalImpulse = 0;
      s.accFriction.set(0, 0, 0);
      s.wasPresent = false;
      s.normal.set(0, 0, 0);
      return s;
    }
    return {
      objectA: undefined as unknown as Collidable,
      objectB: undefined as unknown as Collidable,
      normal: new Vector3D(),
      depth: 0,
      impulse: 0,
      accNormalImpulse: 0,
      accFriction: new Vector3D(),
      wasPresent: false,
    };
  }

  private _releaseState(state: ContactPairState): void {
    state.objectA = undefined as unknown as Collidable;
    state.objectB = undefined as unknown as Collidable;
    this._statePool.push(state);
  }
}
