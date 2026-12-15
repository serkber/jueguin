// In-game sequence player: runs sequence graphs (parallel node runner) and draws the WebGPU dialogue box.
//
// Visual layout:
//   - Main text frame: `/library/medieval-fantasy/hud/medium-box.png` (32x32, 6px 9-slice), centered at the bottom.
//     Responsive width: 2/3 of screen width at >= 16:9, adapting smoothly up to full screen width at 4:3 and clamping there.
//     UI scale: below REF_UI_HEIGHT CSS px of screen height the frame, paddings, portrait and text all shrink with the
//     screen; the box grows to fit its text (up to MAX_BOX_HEIGHT_FRAC of the screen) and shrinks further if it still
//     doesn't fit, so long lines are never cut off.
//   - Portrait frame: `/library/medieval-fantasy/hud/little-box.png` (16x16, 4px 9-slice), placed at the top-right of
//     the main frame and protruding 1/3 above its top edge.
//
// Input rules while active:
//   - Player movement, attacking, lifting/throwing and build mode are locked (`level.sequenceActive = true`).
//   - While text is appearing, pressing E / Space / Enter (or clicking) skips the text appearance to show the full text.
//   - Once text has appeared, pressing E / Space / Enter advances to the next node (or confirms the selected choice;
//     Up / Down or W / S picks between choices on Decision nodes).
//   - Parallel flow (see the rules in src/sequences.ts): every output may start several nodes at once; a node with
//     several incoming links starts when no running / waiting node can still reach it (a bottleneck after a fork).
//     Only one text node (line / choice) shows at a time; action nodes (Move to tile, Jump...) show no box and run through
//     `actions` (set by main.ts on the level). The sequence closes when nothing runs or waits any more.
//   - Sequences with problems (validateSequence) don't start: the game logs them instead.
//   - Variables (`variables`: global + scene stores, src/variables.ts): Set variable nodes write them, If variable nodes read them and go
//     on by their True or False output; both finish at once.
//   - A sequence doesn't start while an entity it involves (sequenceEntities) is dead (`actions.isEntityDead`).

import {
  DEFAULT_DIALOGUE_TEXT_STYLE,
  canReach,
  isActionNode,
  successorMap,
  validateSequence,
  blockingIssues,
  sequenceEntities,
  startNodes,
  type SequenceDef,
  type SequenceNodeDef,
  type SequenceParticipantDef,
  type SequencesFile,
} from './sequences';
import { loadTextureInfo, type TextureInfo } from './gpu';
import { applyVariable, compareVariable, GameVariables, getVariable, type VariableStores } from './variables';
import { sayText, stopSpeech } from './sfx';
import {
  computeGlyphStaggerOffsets,
  evaluateGlyphAnimation,
  glyphLocalTime,
  hasActiveTracks,
  totalAnimationDuration,
} from './textAnimations';
import type { GlyphInstance, TextRenderer } from './textRenderer';
import {
  DEFAULT_TEXT_FONT,
  defaultTextStyle,
  toGlyphInstance,
  toRendererStyle,
  toShapeOptions,
  type TextStyleDef,
} from './textStyles';
import { UiQuadRenderer } from './uiQuadRenderer';

const MEDIUM_BOX_URL = '/library/medieval-fantasy/hud/medium-box.png';
const LITTLE_BOX_URL = '/library/medieval-fantasy/hud/little-box.png';
const MEDIUM_SLICE_PX = 6;
const LITTLE_SLICE_PX = 4;

const WIDE_ASPECT = 16 / 9;
const NARROW_ASPECT = 4 / 3;

/** Screen height (CSS px) the dialogue box is designed for: shorter screens scale the whole box and its text down. */
const REF_UI_HEIGHT = 900;
/** Smallest UI scale the dialogue box shrinks to (on tiny screens or very long text). */
const MIN_UI_SCALE = 0.35;
/** Tallest the dialogue box may grow, as a fraction of the screen height. */
const MAX_BOX_HEIGHT_FRAC = 0.45;

/** Characters revealed per second when the node's text style has no custom `intro` animation. */
const TYPEWRITER_CPS = 38;
/** Duration (s) of the subtle settle fade on each newly revealed typewriter glyph. */
const GLYPH_FADE_SEC = 0.055;

/**
 * Runs the action nodes that act on the scene (Move to tile, Move to entity, Move in direction, Jump). Returns a "finished" check, or
 * null when there is nothing to wait for. Sound and Wait run in the player itself.
 */
export interface SequenceActions {
  runAction(sequence: SequenceDef, node: SequenceNodeDef): (() => boolean) | null;
  /** True when instance `uid` (of the sequence's scene) died: the sequence won't start. */
  isEntityDead?(sequence: SequenceDef, uid: string): boolean;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export class SequencePlayer {
  private readonly ui: UiQuadRenderer;
  private mediumBoxTex: TextureInfo | null = null;
  private littleBoxTex: TextureInfo | null = null;

  private readonly portraitCache = new Map<string, TextureInfo>();
  private readonly portraitLoading = new Set<string>();

  private sequences = new Map<string, SequenceDef>();
  private styles = new Map<string, TextStyleDef>();
  private readonly fallbackStyle = defaultTextStyle(DEFAULT_DIALOGUE_TEXT_STYLE, 'Dialogue');

  private currentSequence: SequenceDef | null = null;
  /** Text node (line / choice) shown in the box, or null while only actions run. */
  private currentNode: SequenceNodeDef | null = null;
  private nodesById = new Map<string, SequenceNodeDef>();
  private succ = new Map<string, string[]>();
  /** Action nodes running, with their "finished" check (null: finished right away). */
  private readonly running = new Map<string, (() => boolean) | null>();
  /** Nodes a link reached that wait to start (for other branches leading to them, or for the box). */
  private readonly pending = new Set<string>();
  /** Running nodes whose output isn't `next` (If variable's False output). */
  private readonly branchTargets = new Map<string, string[]>();
  /** Variables read / written by the variable nodes: global and the current scene's (the game shares the level's). */
  variables: VariableStores = { global: new GameVariables(), scene: new GameVariables('scene') };
  private nodeTime = 0;
  /** Seconds since the sequence started (Wait nodes count from it). */
  private sequenceTime = 0;
  private revealSkipped = false;
  /** nodeTime when the player skipped the reveal (the idle animation starts from there). */
  private revealSkippedAt = 0;
  private choiceIndex = 0;
  private lastRevealTotal = 0;
  /** Speaker of a line / decision by its `speakerId` (an entity with dialogue fields); set by the game / editor. */
  speakerOf: (id: string) => SequenceParticipantDef | undefined = () => undefined;
  /** Set by the game to run action nodes; without it they are skipped. */
  actions: SequenceActions | null = null;
  /** Node started / finished (the Sequence editor's simulation highlights them). */
  onFlow: ((e: { type: 'start' | 'finish'; nodeId: string; targets: readonly string[] }) => void) | null = null;

  /** What runs right now: the node in the box, running actions, nodes waiting to start. */
  /** Entities the playing sequence involves (held until it ends, see sequenceEntities); [] when none plays. */
  get heldEntities(): string[] {
    return this.currentSequence ? sequenceEntities(this.currentSequence) : [];
  }

  /** The playing sequence locks the player (SequenceDef.lockPlayer); false when none plays. */
  get locksPlayer(): boolean {
    return this.currentSequence?.lockPlayer ?? false;
  }

  get flow(): { showing: string | null; running: string[]; pending: string[] } {
    return { showing: this.currentNode?.id ?? null, running: [...this.running.keys()], pending: [...this.pending] };
  }

  // Cached choice row screen rects from the latest render (for optional mouse hover/click selection)
  private choiceHitRects: { x: number; y: number; w: number; h: number }[] = [];

  constructor(
    private readonly device: GPUDevice,
    format: GPUTextureFormat,
    private readonly canvas: HTMLCanvasElement,
    private readonly getTextRenderer: (font: string) => TextRenderer | null,
    private readonly ensureTextRenderer: (font: string) => Promise<TextRenderer | null>,
    signal?: AbortSignal,
  ) {
    this.ui = new UiQuadRenderer(device, format);
    void this.loadHudTextures();
    this.installInput(signal);
  }

  get active(): boolean {
    return this.currentSequence !== null;
  }

  private async loadHudTextures(): Promise<void> {
    const [med, lit] = await Promise.all([
      loadTextureInfo(this.device, MEDIUM_BOX_URL, 'hud-medium-box').catch((err) => {
        console.warn('[SequencePlayer] medium-box load failed:', err);
        return null;
      }),
      loadTextureInfo(this.device, LITTLE_BOX_URL, 'hud-little-box').catch((err) => {
        console.warn('[SequencePlayer] little-box load failed:', err);
        return null;
      }),
    ]);
    this.mediumBoxTex = med;
    this.littleBoxTex = lit;
  }

  setData(file: SequencesFile, textStyles: readonly TextStyleDef[]): void {
    this.sequences = new Map(file.sequences.map((d) => [d.id, d]));
    this.styles = new Map(textStyles.map((s) => [s.id, s]));

    const speakerIds = new Set(file.sequences.flatMap((d) => d.nodes.map((n) => n.speakerId).filter(Boolean)));
    for (const id of speakerIds) {
      const portrait = this.speakerOf(id)?.portrait;
      if (portrait) this.ensurePortrait(portrait);
    }
    for (const s of textStyles) {
      void this.ensureTextRenderer(s.font || DEFAULT_TEXT_FONT);
    }
  }

  private ensurePortrait(url: string): TextureInfo | null {
    const cached = this.portraitCache.get(url);
    if (cached) return cached;
    if (!this.portraitLoading.has(url)) {
      this.portraitLoading.add(url);
      loadTextureInfo(this.device, url).then(
        (tex) => {
          this.portraitCache.set(url, tex);
          this.portraitLoading.delete(url);
        },
        () => {
          this.portraitLoading.delete(url);
        },
      );
    }
    return null;
  }

  /** Starts `sequenceId` from its start nodes (startNodes: the ones nothing links into). True if it opened. */
  start(sequenceId: string): boolean {
    const dlg = this.sequences.get(sequenceId);
    if (!dlg || dlg.nodes.length === 0) return false;
    const entries = startNodes(dlg);
    if (entries.length === 0) return false;
    const issues = blockingIssues(validateSequence(dlg));
    if (issues.length > 0) {
      console.warn(`[Sequence] '${dlg.id}' has problems and won't start:\n${issues.map((i) => `  - ${i.message}`).join('\n')}`);
      return false;
    }
    const dead = sequenceEntities(dlg).filter((uid) => this.actions?.isEntityDead?.(dlg, uid));
    if (dead.length > 0) {
      console.info(`[Sequence] '${dlg.id}' skipped: ${dead.join(', ')} ${dead.length > 1 ? 'are' : 'is'} dead.`);
      return false;
    }

    this.close();
    this.sequenceTime = 0;
    this.currentSequence = dlg;
    this.nodesById = new Map(dlg.nodes.map((n) => [n.id, n]));
    this.succ = successorMap(dlg);
    for (const id of entries) this.pending.add(id);
    this.advance();
    return this.active;
  }

  close(): void {
    if (this.currentSequence) stopSpeech();
    this.currentSequence = null;
    this.currentNode = null;
    this.running.clear();
    this.pending.clear();
    this.branchTargets.clear();
    this.nodeTime = 0;
    this.revealSkipped = false;
    this.choiceHitRects = [];
  }

  /** Ends node `id` and sends its branch on to `targets`. */
  private finishNode(id: string, targets: readonly string[]): void {
    if (this.currentNode?.id === id) this.currentNode = null;
    this.running.delete(id);
    this.onFlow?.({ type: 'finish', nodeId: id, targets });
    for (const t of targets) if (this.nodesById.has(t)) this.pending.add(t);
    this.advance();
  }

  /** True while node `id` runs (in the box or as an action). */
  private isRunning(id: string): boolean {
    return this.currentNode?.id === id || this.running.has(id);
  }

  /**
   * Starts every waiting node nothing else can still reach, finishes actions that are done, and closes the sequence
   * when nothing runs or waits any more.
   */
  private advance(): void {
    for (let guard = 0; guard < 256 && this.currentSequence; guard++) {
      // Finished actions pass their branch on
      const done = [...this.running].find(([, check]) => !check || check());
      if (done) {
        const targets = this.branchTargets.get(done[0]) ?? this.nodesById.get(done[0])?.next ?? [];
        this.branchTargets.delete(done[0]);
        this.finishNode(done[0], targets);
        return;
      }
      const alive = [...this.running.keys(), ...(this.currentNode ? [this.currentNode.id] : [])];
      let started: string | null = null;
      for (const id of this.pending) {
        const node = this.nodesById.get(id)!;
        if (this.isRunning(id) || (!isActionNode(node) && this.currentNode)) continue;
        const blocked = alive.some((a) => canReach(this.succ, a, id))
          || [...this.pending].some((p) => p !== id && canReach(this.succ, p, id));
        if (!blocked) {
          started = id;
          break;
        }
      }
      // Waiting nodes that only wait for each other (a loop) with nothing running: start the first one
      if (!started && this.pending.size > 0 && alive.length === 0) {
        started = [...this.pending].find((id) => !this.isRunning(id)) ?? null;
      }
      if (!started) break;
      this.pending.delete(started);
      this.startNode(this.nodesById.get(started)!);
    }
    if (this.currentSequence && !this.currentNode && this.running.size === 0 && this.pending.size === 0) this.close();
  }

  private startNode(node: SequenceNodeDef): void {
    this.onFlow?.({ type: 'start', nodeId: node.id, targets: [] });
    if (isActionNode(node)) {
      const dlg = this.currentSequence!;
      if (node.type === 'setVariable') {
        const v = node.setVariable;
        if (v?.variable) applyVariable(this.variables, v.variable, v.op, v.value);
        this.running.set(node.id, null);
      } else if (node.type === 'ifVariable') {
        const v = node.ifVariable;
        const pass = !!v && compareVariable(getVariable(this.variables, v.variable), v.op, v.value);
        if (!pass) this.branchTargets.set(node.id, node.elseNext ?? []);
        this.running.set(node.id, null);
      } else if (node.type === 'sound') {
        const s = node.sound;
        const len = s ? sayText(s.text, s) : 0;
        const end = this.sequenceTime + len;
        this.running.set(node.id, s?.wait ? () => this.sequenceTime >= end - 1e-6 : null);
      } else if (node.type !== 'wait') {
        this.running.set(node.id, this.actions?.runAction(dlg, node) ?? null);
      } else {
        const end = this.sequenceTime + (node.wait?.duration ?? 0);
        this.running.set(node.id, () => this.sequenceTime >= end - 1e-6);
      }
      return;
    }
    this.currentNode = node;
    this.nodeTime = 0;
    this.revealSkipped = false;
    this.choiceIndex = 0;
    this.lastRevealTotal = 0;

    const style = this.resolveStyle(node.textStyle);
    void this.ensureTextRenderer(style.font || DEFAULT_TEXT_FONT);
    const speaker = node.speakerId ? this.speakerOf(node.speakerId) : undefined;
    if (speaker?.portrait) this.ensurePortrait(speaker.portrait);
  }

  private resolveStyle(styleId: string): TextStyleDef {
    return this.styles.get(styleId) ?? this.styles.get(DEFAULT_DIALOGUE_TEXT_STYLE) ?? this.fallbackStyle;
  }

  private isRevealComplete(): boolean {
    return this.revealSkipped || this.nodeTime >= this.lastRevealTotal - 1e-4;
  }

  /** Same as the player pressing E / Space / Enter (or clicking): skips the reveal, or goes on. */
  confirm(): void {
    this.onConfirmInput();
  }

  private onConfirmInput(): void {
    const dlg = this.currentSequence;
    const node = this.currentNode;
    if (!dlg || !node) return;
    // Guard against the very same frame / keydown that opened the sequence
    if (this.nodeTime < 0.04) return;

    if (!this.isRevealComplete()) {
      this.revealSkipped = true;
      this.revealSkippedAt = this.nodeTime;
      return;
    }

    if (node.type === 'choice') this.finishNode(node.id, node.choices[this.choiceIndex]?.next ?? []);
    else this.finishNode(node.id, node.next);
  }

  private installInput(signal?: AbortSignal): void {
    const isEditable = (t: EventTarget | null) => {
      const tag = (t as HTMLElement | null)?.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    window.addEventListener('keydown', (e) => {
      const node = this.currentNode;
      if (!this.active || !node || isEditable(e.target)) return;

      if (node.type === 'choice' && this.isRevealComplete() && node.choices.length > 0) {
        if (e.code === 'ArrowUp' || e.code === 'KeyW') {
          e.preventDefault();
          if (!e.repeat) {
            this.choiceIndex = (this.choiceIndex - 1 + node.choices.length) % node.choices.length;
          }
          return;
        }
        if (e.code === 'ArrowDown' || e.code === 'KeyS') {
          e.preventDefault();
          if (!e.repeat) {
            this.choiceIndex = (this.choiceIndex + 1) % node.choices.length;
          }
          return;
        }
      }

      if (e.code === 'KeyE' || e.code === 'Space' || e.code === 'Enter') {
        e.preventDefault();
        if (!e.repeat) this.onConfirmInput();
      }
    }, { signal });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.active || this.currentNode?.type !== 'choice' || !this.isRevealComplete()) return;
      const rect = this.canvas.getBoundingClientRect();
      const dpr = this.canvas.width / Math.max(1, rect.width);
      const sx = (e.clientX - rect.left) * dpr;
      const sy = (e.clientY - rect.top) * dpr;
      for (let i = 0; i < this.choiceHitRects.length; i++) {
        const r = this.choiceHitRects[i];
        if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) {
          this.choiceIndex = i;
          break;
        }
      }
    }, { signal });

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.active || e.button !== 0) return;
      if (this.currentNode?.type === 'choice' && this.isRevealComplete()) {
        const rect = this.canvas.getBoundingClientRect();
        const dpr = this.canvas.width / Math.max(1, rect.width);
        const sx = (e.clientX - rect.left) * dpr;
        const sy = (e.clientY - rect.top) * dpr;
        for (let i = 0; i < this.choiceHitRects.length; i++) {
          const r = this.choiceHitRects[i];
          if (sx >= r.x && sx <= r.x + r.w && sy >= r.y && sy <= r.y + r.h) {
            this.choiceIndex = i;
            this.onConfirmInput();
            return;
          }
        }
      }
      this.onConfirmInput();
    }, { signal });
  }

  update(dt: number): void {
    if (!this.active) return;
    this.nodeTime += dt;
    this.sequenceTime += dt;
    if (this.running.size > 0) this.advance();
  }

  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number, deviceDpr: number): void {
    const node = this.currentNode;
    if (!this.active || !node || !this.mediumBoxTex) return;

    const style = this.resolveStyle(node.textStyle);
    const textRenderer = this.getTextRenderer(style.font || DEFAULT_TEXT_FONT)
      ?? this.getTextRenderer(DEFAULT_TEXT_FONT);
    const r = textRenderer;

    // 1. Responsive width: 2/3 of screenW at >= 16:9, smoothly adapting to 100% of screenW at <= 4:3
    const aspect = screenW / Math.max(1, screenH);
    const narrowT = clamp01((WIDE_ASPECT - aspect) / (WIDE_ASPECT - NARROW_ASPECT));
    const widthFrac = (2 / 3) + (1 - 2 / 3) * narrowT;
    const boxW = Math.min(screenW, Math.round(screenW * widthFrac));
    const boxX = Math.round((screenW - boxW) * 0.5);
    const maxBoxH = Math.round(screenH * MAX_BOX_HEIGHT_FRAC);

    const speaker = node.speakerId ? this.speakerOf(node.speakerId) : undefined;
    const portraitTex = speaker?.portrait ? this.ensurePortrait(speaker.portrait) : null;
    const showPortraitBox = !!(this.littleBoxTex && portraitTex);
    const speakerName = speaker?.name?.trim() ?? '';
    const rawText = node.text.trim();
    const choiceTexts = node.type === 'choice'
      ? node.choices.map((c, i) => `${i === this.choiceIndex ? '> ' : '  '}${c.text}`)
      : [];

    // 2. Layout at UI scale `k` (1 = designed size). Everything (frame border, paddings, portrait, text) scales with it.
    const layout = (k: number) => {
      const s = deviceDpr * k;
      const uiScale = Math.max(1, Math.round(3 * s));
      const mainBorderPx = MEDIUM_SLICE_PX * uiScale;
      const padX = mainBorderPx + Math.round(12 * s);
      const padY = mainBorderPx + Math.round(10 * s);
      // Base box height scales gently with screen height; it grows (up to maxBoxH) when the text needs more room
      const baseBoxH = Math.min(maxBoxH, Math.round(Math.max(132 * s, Math.min(204 * s, screenH * 0.22))));
      const portSize = Math.round(Math.min(118 * s, Math.max(76 * s, baseBoxH * 0.66)));
      const portX = Math.round(boxX + boxW - portSize - mainBorderPx);
      const contentX = boxX + padX;
      const contentRight = showPortraitBox ? portX - Math.round(12 * s) : boxX + boxW - padX;
      const contentW = Math.max(64 * s, contentRight - contentX);

      const bodyScale = r ? (style.size * s) / r.layout.fontPx : 1;
      const nameScale = bodyScale * 0.78;
      const choiceScale = bodyScale * 0.92;
      const speakerShaped = r && speakerName
        ? r.shape(speakerName, { letterSpacing: style.letterSpacing, align: 'left' })
        : null;
      const nameH = speakerShaped ? Math.round(speakerShaped.height * nameScale + 4 * s) : 0;
      const wrappedBody = r && rawText
        ? r.wrapText(rawText, contentW / Math.max(1e-4, bodyScale), style.letterSpacing)
        : '';
      const bodyShaped = r && wrappedBody
        ? r.shape(wrappedBody, { ...toShapeOptions(style), align: 'left' })
        : null;
      const bodyH = bodyShaped ? Math.round(bodyShaped.height * bodyScale) : 0;

      // Choice rows (measured even before they show, so the box doesn't jump when they appear)
      const choiceRowGap = Math.round(4 * s);
      const choiceRows: { shaped: ReturnType<TextRenderer['shape']>; dy: number; h: number }[] = [];
      let choicesH = 0;
      if (r && choiceTexts.length > 0) {
        let dy = bodyShaped ? bodyH + Math.round(8 * s) : 0;
        const startDy = dy;
        for (const txt of choiceTexts) {
          const lineTxt = r.wrapText(txt, contentW / Math.max(1e-4, choiceScale), style.letterSpacing);
          const sh = r.shape(lineTxt, { letterSpacing: style.letterSpacing, lineSpacing: style.lineSpacing, align: 'left' });
          const h = Math.max(Math.round(22 * s), Math.round(sh.height * choiceScale));
          choiceRows.push({ shaped: sh, dy, h });
          dy += h + choiceRowGap;
        }
        choicesH = dy - choiceRowGap - startDy + (bodyShaped ? Math.round(8 * s) : 0);
      }

      const neededH = padY * 2 + nameH + bodyH + choicesH;
      const boxH = Math.min(maxBoxH, Math.max(baseBoxH, neededH));
      return {
        s, uiScale, mainBorderPx, padY, boxH, neededH, portSize, portX, contentX, contentW,
        bodyScale, nameScale, choiceScale, speakerShaped, nameH, bodyShaped, choiceRows,
      };
    };

    // The UI is designed for screens at least REF_UI_HEIGHT CSS px tall; shorter screens shrink it, and if the text
    // still doesn't fit the tallest allowed box, it shrinks further until it does (never below MIN_UI_SCALE).
    let k = Math.min(1, Math.max(MIN_UI_SCALE, screenH / Math.max(1e-4, deviceDpr) / REF_UI_HEIGHT));
    let L = layout(k);
    for (let i = 0; i < 4 && L.neededH > maxBoxH && k > MIN_UI_SCALE; i++) {
      k = Math.max(MIN_UI_SCALE, k * (maxBoxH / L.neededH) * 0.97);
      L = layout(k);
    }
    const dpr = L.s;
    const { uiScale, mainBorderPx, boxH, portSize, portX, contentX, contentW } = L;
    const { bodyScale, nameScale, choiceScale, speakerShaped, bodyShaped } = L;

    const bottomMargin = Math.round(16 * dpr * (1 - narrowT));
    const boxY = Math.round(screenH - boxH - bottomMargin);

    // 3. Portrait frame (little-box.png): top-right of main frame, protruding 1/3 above its top edge
    const portY = Math.round(boxY - portSize / 3);

    // Queue UI quads (main frame -> portrait frame -> portrait sprite -> optional choice bar / continue pip)
    this.ui.begin();
    this.ui.drawNineSlice(this.mediumBoxTex, boxX, boxY, boxW, boxH, MEDIUM_SLICE_PX, uiScale);

    if (showPortraitBox && this.littleBoxTex && portraitTex) {
      this.ui.drawNineSlice(this.littleBoxTex, portX, portY, portSize, portSize, LITTLE_SLICE_PX, uiScale);
      const portInset = LITTLE_SLICE_PX * uiScale + Math.round(3 * dpr);
      const innerAvail = Math.max(8, portSize - portInset * 2);
      const fitScale = Math.min(innerAvail / portraitTex.width, innerAvail / portraitTex.height);
      const pw = Math.round(portraitTex.width * fitScale);
      const ph = Math.round(portraitTex.height * fitScale);
      const px = Math.round(portX + (portSize - pw) * 0.5);
      const py = Math.round(portY + (portSize - ph) * 0.5);
      this.ui.drawSprite(portraitTex, px, py, pw, ph);
    }

    const cursorY = boxY + L.padY;
    const textTopY = cursorY + L.nameH;

    this.choiceHitRects = [];

    // Compute total reveal duration for the spoken/prompt text
    if (bodyShaped && bodyShaped.glyphs.length > 0 && r) {
      const intro = style.animations.intro;
      if (hasActiveTracks(intro)) {
        const { maxOffset } = computeGlyphStaggerOffsets(bodyShaped, r.layout.fontPx, intro.stagger);
        this.lastRevealTotal = totalAnimationDuration(intro, maxOffset);
      } else {
        this.lastRevealTotal = (bodyShaped.glyphs.length - 1) / TYPEWRITER_CPS + GLYPH_FADE_SEC;
      }
    } else {
      this.lastRevealTotal = 0;
    }

    const revealDone = this.isRevealComplete();

    // Choice rows (if Decision node and prompt reveal is complete); highlight drawn in the UI pass under the text
    const shapedChoices: { shaped: ReturnType<TextRenderer['shape']>; x: number; y: number; h: number }[] = [];
    if (r && node.type === 'choice' && revealDone) {
      for (let i = 0; i < L.choiceRows.length; i++) {
        const row = L.choiceRows[i];
        const cy = textTopY + row.dy;
        const hitRect = { x: contentX - Math.round(6 * dpr), y: cy - Math.round(2 * dpr), w: contentW + Math.round(12 * dpr), h: row.h + Math.round(4 * dpr) };
        this.choiceHitRects.push(hitRect);
        if (i === this.choiceIndex) {
          this.ui.drawRect(hitRect.x, hitRect.y, hitRect.w, hitRect.h, [1.0, 0.85, 0.55, 0.14]);
        }
        shapedChoices.push({ shaped: row.shaped, x: contentX, y: cy, h: row.h });
      }
    }

    // Pulsing continue indicator pip at bottom-right when a line node has finished appearing
    if (node.type === 'line' && revealDone) {
      const bob = Math.round(Math.sin(this.nodeTime * 6.5) * 2 * dpr);
      const pipS = Math.max(4, Math.round(7 * dpr));
      const pipX = boxX + boxW - mainBorderPx - pipS - Math.round(10 * dpr);
      const pipY = boxY + boxH - mainBorderPx - pipS - Math.round(8 * dpr) + bob;
      this.ui.drawRect(pipX, pipY, pipS, Math.round(pipS * 0.45), [0.96, 0.88, 0.68, 0.9]);
      this.ui.drawRect(Math.round(pipX + pipS * 0.2), Math.round(pipY + pipS * 0.45), Math.round(pipS * 0.6), Math.round(pipS * 0.35), [0.96, 0.88, 0.68, 0.9]);
    }

    // Flush UI boxes + portrait pass
    this.ui.render(encoder, view, screenW, screenH);

    if (!r) return;
    const gpuStyle = toRendererStyle(style);

    // Draw Speaker Name
    if (speakerShaped && speakerShaped.glyphs.length > 0) {
      const nameStyle = {
        ...gpuStyle,
        fillColor: [1.0, 0.84, 0.48, 1.0] as [number, number, number, number],
      };
      const baseInst = toGlyphInstance(style);
      r.begin();
      for (const g of speakerShaped.glyphs) r.push(g, baseInst);
      r.render(encoder, view, screenW, screenH, contentX, cursorY, nameScale, nameStyle);
    }

    // Draw Body / Prompt Text (typewriter or style's Intro/Idle animation)
    if (bodyShaped && bodyShaped.glyphs.length > 0) {
      const intro = style.animations.intro;
      const idle = style.animations.idle;
      const hasIntro = hasActiveTracks(intro);
      const hasIdle = hasActiveTracks(idle);
      const introOffsets = hasIntro
        ? computeGlyphStaggerOffsets(bodyShaped, r.layout.fontPx, intro.stagger).offsets
        : null;
      const idleOffsets = hasIdle
        ? computeGlyphStaggerOffsets(bodyShaped, r.layout.fontPx, idle.stagger).offsets
        : null;
      const baseInst = toGlyphInstance(style);
      const idleStart = this.revealSkipped ? Math.min(this.revealSkippedAt, this.lastRevealTotal) : this.lastRevealTotal;

      r.begin();
      for (let i = 0; i < bodyShaped.glyphs.length; i++) {
        const g = bodyShaped.glyphs[i];
        if (!revealDone) {
          if (hasIntro && introOffsets) {
            if (this.nodeTime < introOffsets[i]) continue;
            const lt = glyphLocalTime(intro, this.nodeTime, introOffsets[i]);
            r.push(g, evaluateGlyphAnimation(style, g, intro, lt));
          } else {
            const appearAt = i / TYPEWRITER_CPS;
            if (this.nodeTime < appearAt) continue;
            const p = clamp01((this.nodeTime - appearAt) / GLYPH_FADE_SEC);
            const inst: GlyphInstance = {
              ...baseInst,
              alpha: p,
              offsetY: (1 - p) * -4,
            };
            r.push(g, inst);
          }
        } else if (hasIdle && idleOffsets) {
          // Idle starts when the reveal ends (or was skipped), each glyph at rest until its stagger offset, so it
          // never jumps in mid-cycle (same as the location title)
          const raw = this.nodeTime - idleStart - idleOffsets[i];
          const lt = raw <= 0 ? 0 : glyphLocalTime(idle, raw, 0);
          r.push(g, evaluateGlyphAnimation(style, g, idle, lt));
        } else {
          r.push(g, baseInst);
        }
      }
      r.render(encoder, view, screenW, screenH, contentX, textTopY, bodyScale, gpuStyle);
    }

    // Draw Decision Choices
    for (let i = 0; i < shapedChoices.length; i++) {
      const ch = shapedChoices[i];
      if (ch.shaped.glyphs.length === 0) continue;
      const selected = i === this.choiceIndex;
      const chStyle = {
        ...gpuStyle,
        fillColor: selected
          ? ([1.0, 0.90, 0.56, 1.0] as [number, number, number, number])
          : ([0.84, 0.80, 0.74, 0.92] as [number, number, number, number]),
      };
      const baseInst = toGlyphInstance(style);
      r.begin();
      for (const g of ch.shaped.glyphs) r.push(g, baseInst);
      r.render(encoder, view, screenW, screenH, ch.x, ch.y, choiceScale, chStyle);
    }
  }
}
