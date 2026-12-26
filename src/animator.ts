// Sprite animation of an actor whose entity uses a generic sheet (src/spriteAnimations.ts): which frames it shows,
// picked from its behaviours' state (Locomotion, Attack, Lift & Throw, Builder). Every Actor owns one
// (`actor.animator`); VillageLevel only draws the frames it returns.
//
// An entity drawn in parts (`sprite.parts`, e.g. the hero) shows:
// - idle / walk / run: the legs sheet's frame with the upper body's (the albedo's sheet) on top, both playing the same
//   animation; while carrying, the upper body holds its `hold` pose over the walking legs;
// - one-shot actions (strike, throw, dig, the build jump / cheer): one whole-body frame from the actions sheet.
// An animation a part lacks falls back to the albedo's sheet, so single-sheet entities go through the same code.
// A `head` part (a sheet with the head on its own) is drawn over the topmost frame that has a `head` anchor, its own
// `neck` anchor on that point (`head()`): the head keeps the same hand-drawn pixels whatever the body does.

import { Attack, Builder, CarryThrow, Locomotion, type Actor } from './actor';
import { HEAD_ANCHOR, NECK_ANCHOR } from './spriteAnimations';
import {
  entitySheetAnimMs,
  entitySheetFrame,
  entitySheetFrameStartMs,
  type EntityDef,
  type FacingDir,
  type SheetFrame,
  type SheetPart,
} from './entities';

/**
 * Frames where an action takes effect, hard-coded for now (the hero's sheets; to become per-animation data): the
 * strike's hit lands on frame 7, the dig's impact lands on frame 4, the throw's object leaves the hands on frame 2
 * (0-based indices here).
 */
export const STRIKE_HIT_FRAME = 6;
export const DIG_IMPACT_FRAME = 3;
export const THROW_RELEASE_FRAME = 1;

/** Length (ms) of action `role` facing `dir`: in the entity's actions sheet if it has it, else its albedo's. */
export function actionDurationMs(def: EntityDef, role: string, dir: FacingDir): number {
  return entitySheetAnimMs(def, role, dir, 'actions') || entitySheetAnimMs(def, role, dir);
}

/**
 * When (ms after it starts) frame `frame` of the action animation `role` begins: in the entity's actions sheet if it
 * has that animation, else in its albedo's; 0 when neither has it (the action then takes effect at once).
 */
export function actionFrameStartMs(def: EntityDef, role: string, dir: FacingDir, frame: number): number {
  const t = entitySheetFrameStartMs(def, role, dir, frame, 'actions');
  if (t >= 0 && entitySheetAnimMs(def, role, dir, 'actions') > 0) return t;
  return Math.max(0, entitySheetFrameStartMs(def, role, dir, frame));
}

/** Where the head sprite goes: its frame, and its top-left relative to the top-left of the frame it sits on. */
export interface HeadPlacement {
  frame: SheetFrame;
  /** The frame (one of `frames()`) whose `head` anchor it sits on. */
  on: SheetFrame;
  dx: number;
  dy: number;
}

export class Animator {
  /** The one-shot action animation playing (strike / dig / lift / throw), started at `start` ms of render time. */
  private action: { role: string; start: number } | null = null;
  /** Last swing / throw / lift press seen: a new one restarts the animation. */
  private seenSwing = 0;
  private seenThrow = 0;
  private seenLift = 0;

  constructor(readonly actor: Actor) {}

  /** Back to the initial state (scene load, Play / Reset). */
  reset(): void {
    this.action = null;
  }

  /**
   * Frames to draw at render time `time` (s), bottom first: [legs, upper body] for an entity in parts, else one
   * frame. Empty when the entity has no generic sheet or it isn't loaded yet.
   */
  frames(time: number): SheetFrame[] {
    const a = this.actor;
    const def = a.def;
    if (!def.sprite?.sheet) return [];
    const nowMs = time * 1000;
    const dir = a.dir;
    const whole = (role: string, d: FacingDir, ms: number): SheetFrame | null =>
      entitySheetFrame(def, role, d, ms, undefined, 'actions') ?? entitySheetFrame(def, role, d, ms);

    // Build celebration: a hop, then arms raised facing the camera
    const builder = a.get(Builder);
    if (builder?.busy) {
      const t = builder.celebrateElapsed;
      const f = t < builder.params.jumpTime
        ? whole('jump', dir, t * 1000)
        : whole('cheer', 'down', (t - builder.params.jumpTime) * 1000);
      if (f) return [f];
    }

    // A strike / throw starts its animation once and plays it whole at its own timings (holding Space repeats it);
    // walking cuts it
    const act = this.updateAction(nowMs);
    if (act) {
      const f = whole(act.role, dir, nowMs - act.start);
      if (f) return [f];
    }

    // Idle / walk / run: a missing run falls back to walk, a missing walk to idle
    const roles: [string, number][] = [];
    if (a.moving && a.get(Locomotion)?.running) roles.push(['run', a.animTime * 1000]);
    if (a.moving) roles.push(['walk', a.animTime * 1000]);
    roles.push(['idle', nowMs]);
    const firstOf = (part: SheetPart): SheetFrame | null => {
      for (const [role, ms] of roles) {
        const f = entitySheetFrame(def, role, dir, ms, undefined, part);
        if (f) return f;
      }
      return null;
    };
    const legs = firstOf('legs');
    // While carrying: whole-sheet entities play carryWalk while moving when available; otherwise hold pose
    const carry = a.get(CarryThrow);
    const body = (carry?.carried
      ? (!legs && a.moving ? entitySheetFrame(def, 'carryWalk', dir, a.animTime * 1000) : null)
        ?? entitySheetFrame(def, 'hold', dir, nowMs)
      : null) ?? firstOf('body');
    return [legs, body].filter((f): f is SheetFrame => !!f);
  }

  /**
   * The head sprite over `frames` (what `frames(time)` returned): the entity's head sheet frame facing its way, its
   * `neck` anchor (bottom centre when it has none) on the topmost frame's `head` anchor. Null when the entity has no
   * head part, no frame has a `head` anchor (e.g. a whole-body action drawn with its head) or the sheet isn't loaded.
   */
  head(frames: SheetFrame[], time: number): HeadPlacement | null {
    const def = this.actor.def;
    if (!def.sprite?.parts?.head) return null;
    const on = [...frames].reverse().find((f) => f.anchors?.[HEAD_ANCHOR]);
    if (!on) return null;
    const ms = time * 1000;
    const frame = entitySheetFrame(def, 'idle', this.actor.dir, ms, undefined, 'head')
      ?? entitySheetFrame(def, 'head', this.actor.dir, ms, undefined, 'head');
    if (!frame) return null;
    // Anchors name a pixel; a mirrored frame puts it at w - 1 - x
    const a = on.anchors![HEAD_ANCHOR];
    const n = frame.anchors?.[NECK_ANCHOR] ?? { x: Math.floor(frame.w / 2), y: frame.h - 1 };
    const ax = on.mirror ? on.w - 1 - a.x : a.x;
    const nx = frame.mirror ? frame.w - 1 - n.x : n.x;
    return { frame, on, dx: ax - nx, dy: a.y - n.y };
  }

  /** Starts, repeats or ends the action animation; the one playing now, or null. */
  private updateAction(nowMs: number): { role: string; start: number } | null {
    const a = this.actor;
    const attack = a.get(Attack);
    const carry = a.get(CarryThrow);
    const swinging = (attack?.swingTimer ?? 0) > 0;
    const swingRole = attack?.swingRole ?? 'strike';
    const lifting = carry?.lifting ?? false;
    const throwing = carry?.throwing ?? false;
    // A new press starts its animation over, so the hit / release frame lines up with the moment it takes effect
    const freshSwing = (attack?.swingId ?? 0) !== this.seenSwing;
    const freshThrow = (carry?.throwId ?? 0) !== this.seenThrow;
    const freshLift = (carry?.liftId ?? 0) !== this.seenLift;
    this.seenSwing = attack?.swingId ?? 0;
    this.seenThrow = carry?.throwId ?? 0;
    this.seenLift = carry?.liftId ?? 0;
    let act = this.action;
    if (act && nowMs < act.start) act = null; // a clock reset drops it
    else if (a.moving && act?.role !== 'lift') act = null; // walking cuts strikes / digs / throws, not lift
    if (freshLift && lifting) act = { role: 'lift', start: nowMs };
    else if (freshThrow && throwing) act = { role: 'throw', start: nowMs };
    else if (freshSwing && swinging) act = { role: swingRole, start: nowMs };
    else if (!act && (swinging || throwing)) act = { role: swinging ? swingRole : 'throw', start: nowMs };
    if (act) {
      const len = actionDurationMs(a.def, act.role, a.dir);
      if (len <= 0) act = null;
      else if (nowMs - act.start >= len) {
        act = (act.role === 'strike' || act.role === 'dig') && swinging && act.role === swingRole
          ? { role: act.role, start: nowMs }
          : null;
      }
    }
    this.action = act;
    return act;
  }
}
