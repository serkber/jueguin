// Entity behaviours (Unity-style components): runtime side. An Actor is a live entity driven by the behaviours its
// EntityDef lists (src/behaviours.ts holds their parameter schemas). Each behaviour reads its parameters from the
// actor's current def every frame, so edits made in the Inspector apply right away, even while playing.
// Behaviours talk to each other through `actor.get(Type)` (like Unity's GetComponent) and to the world (props,
// collisions, thrown objects) through the ActorWorld interface that VillageLevel implements.

import type { TileCollisionGrid } from './collision';
import { getBehaviourParams, type BehaviourParams, type BehaviourType } from './behaviours';
import type { EntityDef, FacingDir } from './entities';
import { isDown } from './input';
import type { PlacedProp } from './level';

/** Axis-aligned box in world px (x0/y0 inclusive top-left, x1/y1 bottom-right). */
export interface WorldBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** What behaviours need from the world they live in (implemented by VillageLevel). */
export interface ActorWorld {
  readonly collisionGrid: TileCollisionGrid;
  readonly collisionsEnabled: boolean;
  readonly worldWidth: number;
  readonly worldHeight: number;
  /** False while build mode is on: Space / E place and cycle builds instead of attacking or lifting. */
  readonly attackEnabled: boolean;
  /** Prop in `box` closest to (fromX, fromY), optionally only those passing `accept`. */
  findPropInBox(box: WorldBox, fromX: number, fromY: number, accept?: (p: PlacedProp) => boolean): PlacedProp | null;
  /** Knocks a prop out (smoke cloud). */
  destroyProp(prop: PlacedProp): void;
  /** Removes a prop from the world to carry it; returns its definition. */
  pickUpProp(prop: PlacedProp): EntityDef | null;
  /** Launches a thrown object from ground position (x, y) at height z. */
  launchThrown(stamp: EntityDef, x: number, y: number, z: number, vx: number, vy: number, vz: number, gravity: number): void;
}

export abstract class Behaviour<T extends BehaviourType = BehaviourType> {
  abstract readonly type: T;
  constructor(readonly actor: Actor) {}

  /** Current parameters, read from the actor's def (live Inspector edits). */
  get params(): BehaviourParams<T> {
    return getBehaviourParams(this.actor.def, this.type)!;
  }

  /** Back to the initial state (scene load, Play / Reset). */
  reset(): void {}
  update(_dt: number): void {}
}

/** Box of half size `half` centered `reach` px in front of the actor's feet, in its facing direction. */
function frontBox(a: Actor, reach: number, half: number): WorldBox {
  let hx = a.x;
  let hy = a.feetCenterY;
  if (a.dir === 'left') hx -= reach;
  else if (a.dir === 'right') hx += reach;
  else if (a.dir === 'up') hy -= reach;
  else hy += reach;
  return { x0: hx - half, y0: hy - half, x1: hx + half, y1: hy + half };
}

// ---------------------------------------------------------------------------
// Behaviours
// ---------------------------------------------------------------------------

/** Keyboard controller: feeds Locomotion and triggers Attack / Lift & Throw. */
export class PlayerInput extends Behaviour<'playerInput'> {
  readonly type = 'playerInput';
  private attackHeld = false;
  private liftHeld = false;

  reset(): void {
    this.attackHeld = false;
    this.liftHeld = false;
  }

  update(): void {
    const a = this.actor;
    let mx = 0, my = 0;
    if (isDown('KeyA') || isDown('ArrowLeft')) mx -= 1;
    if (isDown('KeyD') || isDown('ArrowRight')) mx += 1;
    if (isDown('KeyW') || isDown('ArrowUp')) my -= 1;
    if (isDown('KeyS') || isDown('ArrowDown')) my += 1;
    // Plant your feet while celebrating a placed build
    if (a.get(Builder)?.busy) mx = my = 0;
    a.get(Locomotion)?.setInput(mx, my);

    const enabled = a.world.attackEnabled;
    const attackDown = enabled && isDown('Space');
    const liftDown = enabled && isDown('KeyE');
    const attackPressed = attackDown && !this.attackHeld;
    const liftPressed = liftDown && !this.liftHeld;
    this.attackHeld = attackDown;
    this.liftHeld = liftDown;

    const carry = a.get(CarryThrow);
    if (carry?.carried) {
      // While carrying, E or Space throws (no attacking with a boulder overhead)
      if (attackPressed || liftPressed) carry.throwCarried();
      return;
    }
    const attack = a.get(Attack);
    if (attack && attackDown) attack.holdSwing();
    // Only a fresh press hits (holding Space doesn't keep destroying things)
    if (attack && attackPressed) attack.strike();
    if (carry && liftPressed) carry.tryLift();
  }
}

/** Velocity-based movement with acceleration / braking and axis-separated AABB collisions at the feet. */
export class Locomotion extends Behaviour<'locomotion'> {
  readonly type = 'locomotion';
  vx = 0;
  vy = 0;
  /** Multiplier on max speed set by other behaviours (e.g. carrying something). */
  speedScale = 1;
  private inputX = 0;
  private inputY = 0;

  /** Desired direction for this frame (any length; normalized here), set by a controller. */
  setInput(x: number, y: number): void {
    this.inputX = x;
    this.inputY = y;
  }

  reset(): void {
    this.vx = this.vy = 0;
    this.inputX = this.inputY = 0;
    this.speedScale = 1;
  }

  update(dt: number): void {
    const a = this.actor;
    const p = this.params;
    const len = Math.hypot(this.inputX, this.inputY);
    let tx = 0, ty = 0;
    if (len > 0) {
      const speed = p.maxSpeed * this.speedScale;
      tx = (this.inputX / len) * speed;
      ty = (this.inputY / len) * speed;
      a.dir = this.inputX < 0 ? 'left' : this.inputX > 0 ? 'right' : this.inputY < 0 ? 'up' : 'down';
    }

    // Steer the velocity toward the target at the acceleration (input) or braking (no input) rate
    const rate = len > 0 ? p.acceleration : p.deceleration;
    const dvx = tx - this.vx;
    const dvy = ty - this.vy;
    const dl = Math.hypot(dvx, dvy);
    const step = rate * dt;
    if (dl <= step) {
      this.vx = tx;
      this.vy = ty;
    } else {
      this.vx += (dvx / dl) * step;
      this.vy += (dvy / dl) * step;
    }

    const dx = this.vx * dt;
    const dy = this.vy * dt;
    if (dx !== 0 || dy !== 0) {
      const w = a.world;
      if (w.collisionsEnabled) {
        const res = w.collisionGrid.moveAabb({ x: a.x, y: a.y - p.feetHalfH, halfW: p.feetHalfW, halfH: p.feetHalfH }, dx, dy);
        a.x = res.x;
        a.y = res.y + p.feetHalfH;
        if (res.hitX) this.vx = 0;
        if (res.hitY) this.vy = 0;
      } else {
        a.x += dx;
        a.y += dy;
      }
    }

    // Walk cycle while steering or still sliding to a stop
    a.moving = len > 0 || Math.hypot(this.vx, this.vy) > 4;
    a.animTime = a.moving ? a.animTime + dt : 0;
  }
}

/** Melee swing in front of the feet. */
export class Attack extends Behaviour<'attack'> {
  readonly type = 'attack';
  /** Seconds left of the swing pose. */
  swingTimer = 0;

  reset(): void {
    this.swingTimer = 0;
  }

  get hitBox(): WorldBox {
    const p = this.params;
    return frontBox(this.actor, p.reach, p.hitBoxHalf);
  }

  /** Keeps the swing pose up (held Space). */
  holdSwing(): void {
    this.swingTimer = this.params.swingTime;
  }

  /** One hit: knocks out the closest prop in the hit box. */
  strike(): void {
    const a = this.actor;
    const target = a.world.findPropInBox(this.hitBox, a.x, a.feetCenterY);
    if (target) a.world.destroyProp(target);
  }

  update(dt: number): void {
    if (this.swingTimer > 0) this.swingTimer = Math.max(0, this.swingTimer - dt);
  }
}

/** Seconds the swing pose is shown after a throw. */
const THROW_POSE_TIME = 0.22;

/** Lifts throwable entities (`EntityDef.throwable`), carries them overhead and throws them. */
export class CarryThrow extends Behaviour<'carryThrow'> {
  readonly type = 'carryThrow';
  /** Entity held overhead, or null. */
  carried: EntityDef | null = null;
  /** Seconds left of the throw pose. */
  throwPoseTimer = 0;

  reset(): void {
    this.carried = null;
    this.throwPoseTimer = 0;
  }

  get liftBox(): WorldBox {
    const p = this.params;
    return frontBox(this.actor, p.liftReach, p.liftBoxHalf);
  }

  tryLift(): void {
    const a = this.actor;
    const target = a.world.findPropInBox(this.liftBox, a.x, a.feetCenterY, (p) => p.stamp.throwable === true);
    if (!target) return;
    this.carried = a.world.pickUpProp(target);
    const attack = a.get(Attack);
    if (attack) attack.swingTimer = 0;
  }

  /** Throws the carried object in the facing direction (a short arc; it lands as a prop again). */
  throwCarried(): void {
    const stamp = this.carried;
    if (!stamp) return;
    const a = this.actor;
    const p = this.params;
    const dx = a.dir === 'left' ? -1 : a.dir === 'right' ? 1 : 0;
    const dy = a.dir === 'up' ? -1 : a.dir === 'down' ? 1 : 0;
    a.world.launchThrown(stamp, a.x, a.y, p.carryHeight, dx * p.throwSpeed, dy * p.throwSpeed, p.throwUpSpeed, p.gravity);
    this.carried = null;
    this.throwPoseTimer = THROW_POSE_TIME;
  }

  update(dt: number): void {
    if (this.throwPoseTimer > 0) this.throwPoseTimer = Math.max(0, this.throwPoseTimer - dt);
    const loco = this.actor.get(Locomotion);
    if (loco) loco.speedScale = this.carried ? this.params.carrySpeedScale : 1;
  }
}

/** Build mode permission + the "build placed" celebration (jump, then arms raised). */
export class Builder extends Behaviour<'builder'> {
  readonly type = 'builder';
  /** Seconds left of the celebration (feet planted while > 0). */
  celebrateTimer = 0;

  reset(): void {
    this.celebrateTimer = 0;
  }

  get busy(): boolean {
    return this.celebrateTimer > 0;
  }

  /** Seconds since the celebration started (0 when not celebrating). */
  get celebrateElapsed(): number {
    return this.busy ? this.params.celebrateTime - this.celebrateTimer : 0;
  }

  /** Called after the actor placed a build. */
  celebrate(): void {
    this.celebrateTimer = this.params.celebrateTime;
    const attack = this.actor.get(Attack);
    if (attack) attack.swingTimer = 0;
  }

  update(dt: number): void {
    if (this.celebrateTimer > 0) this.celebrateTimer = Math.max(0, this.celebrateTimer - dt);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyBehaviour = Behaviour<any>;
type BehaviourClass = new (actor: Actor) => AnyBehaviour;

/** Runtime class per behaviour type, in update order (controllers first, movement last). */
const BEHAVIOUR_CLASSES: readonly [BehaviourType, BehaviourClass][] = [
  ['playerInput', PlayerInput],
  ['builder', Builder],
  ['attack', Attack],
  ['carryThrow', CarryThrow],
  ['locomotion', Locomotion],
];

// ---------------------------------------------------------------------------
// Actor
// ---------------------------------------------------------------------------

export class Actor {
  x = 0;
  y = 0;
  dir: FacingDir = 'down';
  moving = false;
  animTime = 0;
  private behaviours: AnyBehaviour[] = [];
  private typesKey = '';

  constructor(
    readonly world: ActorWorld,
    public def: EntityDef,
  ) {
    this.rebuild();
  }

  /** Switches to another definition (e.g. an instance-local copy). Behaviour state survives unless the list changed. */
  setDef(def: EntityDef): void {
    this.def = def;
    this.rebuild();
  }

  private rebuild(): void {
    const types = new Set((this.def.behaviours ?? []).map((b) => b.type));
    const key = BEHAVIOUR_CLASSES.filter(([t]) => types.has(t)).map(([t]) => t).join(',');
    if (key === this.typesKey) return;
    this.typesKey = key;
    const kept = this.behaviours;
    this.behaviours = BEHAVIOUR_CLASSES
      .filter(([t]) => types.has(t))
      .map(([t, Cls]) => kept.find((b) => b.type === t) ?? new Cls(this));
  }

  /** The behaviour of class `cls`, if the entity has it (Unity's GetComponent). */
  get<B extends AnyBehaviour>(cls: new (actor: Actor) => B): B | undefined {
    for (const b of this.behaviours) if (b instanceof cls) return b as B;
    return undefined;
  }

  /** Feet AABB half size (from Locomotion, or a small default for actors that can't move). */
  get halfW(): number {
    return this.get(Locomotion)?.params.feetHalfW ?? 5;
  }

  get halfH(): number {
    return this.get(Locomotion)?.params.feetHalfH ?? 4;
  }

  /** Y of the feet AABB center. */
  get feetCenterY(): number {
    return this.y - this.halfH;
  }

  /** Puts the actor at (x, y), idle, facing down, with every behaviour reset. */
  reset(x: number, y: number): void {
    this.x = x;
    this.y = y;
    this.dir = 'down';
    this.moving = false;
    this.animTime = 0;
    for (const b of this.behaviours) b.reset();
  }

  update(dt: number): void {
    for (const b of this.behaviours) b.update(dt);
    // Stay inside the world
    const w = this.world;
    this.x = Math.max(this.halfW, Math.min(w.worldWidth - this.halfW, this.x));
    this.y = Math.max(this.halfH * 2, Math.min(w.worldHeight, this.y));
  }
}
