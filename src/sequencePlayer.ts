// In-game WebGPU Dialogue HUD & runtime state machine.
//
// Visual layout:
//   - Main text frame: `/library/medieval-fantasy/hud/medium-box.png` (32x32, 6px 9-slice), centered at the bottom.
//     Responsive width: 2/3 of screen width at >= 16:9, adapting smoothly up to full screen width at 4:3 and clamping there.
//   - Portrait frame: `/library/medieval-fantasy/hud/little-box.png` (16x16, 4px 9-slice), placed at the top-right of
//     the main frame and protruding 1/3 above its top edge.
//
// Input rules while active:
//   - Player movement, attacking, lifting/throwing and build mode are locked (`level.dialogueActive = true`).
//   - While text is appearing, pressing E / Space / Enter (or clicking) skips the text appearance to show the full text.
//   - Once text has appeared, pressing E / Space / Enter advances to the next node (or confirms the selected choice;
//     Up / Down or W / S picks between choices on Decision nodes).

import {
  DEFAULT_DIALOGUE_TEXT_STYLE,
  type DialogueDef,
  type DialogueNodeDef,
  type DialogueParticipantDef,
  type DialoguesFile,
} from './dialogues';
import { loadTextureInfo, type TextureInfo } from './gpu';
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

/** Characters revealed per second when the node's text style has no custom `intro` animation. */
const TYPEWRITER_CPS = 38;
/** Duration (s) of the subtle settle fade on each newly revealed typewriter glyph. */
const GLYPH_FADE_SEC = 0.055;

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

export class DialogueHud {
  private readonly ui: UiQuadRenderer;
  private mediumBoxTex: TextureInfo | null = null;
  private littleBoxTex: TextureInfo | null = null;

  private readonly portraitCache = new Map<string, TextureInfo>();
  private readonly portraitLoading = new Set<string>();

  private dialogues = new Map<string, DialogueDef>();
  private participants = new Map<string, DialogueParticipantDef>();
  private styles = new Map<string, TextStyleDef>();
  private readonly fallbackStyle = defaultTextStyle(DEFAULT_DIALOGUE_TEXT_STYLE, 'Dialogue');

  private currentDialogue: DialogueDef | null = null;
  private currentNode: DialogueNodeDef | null = null;
  private nodeTime = 0;
  private revealSkipped = false;
  private choiceIndex = 0;
  private lastRevealTotal = 0;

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
    return this.currentDialogue !== null && this.currentNode !== null;
  }

  private async loadHudTextures(): Promise<void> {
    const [med, lit] = await Promise.all([
      loadTextureInfo(this.device, MEDIUM_BOX_URL, 'hud-medium-box').catch((err) => {
        console.warn('[DialogueHud] medium-box load failed:', err);
        return null;
      }),
      loadTextureInfo(this.device, LITTLE_BOX_URL, 'hud-little-box').catch((err) => {
        console.warn('[DialogueHud] little-box load failed:', err);
        return null;
      }),
    ]);
    this.mediumBoxTex = med;
    this.littleBoxTex = lit;
  }

  setData(file: DialoguesFile, textStyles: readonly TextStyleDef[]): void {
    this.dialogues = new Map(file.dialogues.map((d) => [d.id, d]));
    this.participants = new Map(file.participants.map((p) => [p.id, p]));
    this.styles = new Map(textStyles.map((s) => [s.id, s]));

    for (const p of file.participants) {
      if (p.portrait) this.ensurePortrait(p.portrait);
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

  /** Starts `dialogueId` from its entry node. Returns true if the dialogue exists and opened. */
  start(dialogueId: string): boolean {
    const dlg = this.dialogues.get(dialogueId);
    if (!dlg || dlg.nodes.length === 0) return false;
    const entry = (dlg.entryNodeId ? dlg.nodes.find((n) => n.id === dlg.entryNodeId) : undefined) ?? dlg.nodes[0];
    if (!entry) return false;

    this.currentDialogue = dlg;
    this.enterNode(entry);
    return true;
  }

  close(): void {
    this.currentDialogue = null;
    this.currentNode = null;
    this.nodeTime = 0;
    this.revealSkipped = false;
    this.choiceHitRects = [];
  }

  private enterNode(node: DialogueNodeDef | undefined): void {
    if (!node) {
      this.close();
      return;
    }
    this.currentNode = node;
    this.nodeTime = 0;
    this.revealSkipped = false;
    this.choiceIndex = 0;
    this.lastRevealTotal = 0;

    const style = this.resolveStyle(node.textStyle);
    void this.ensureTextRenderer(style.font || DEFAULT_TEXT_FONT);
    const speaker = node.speakerId ? this.participants.get(node.speakerId) : undefined;
    if (speaker?.portrait) this.ensurePortrait(speaker.portrait);
  }

  private resolveStyle(styleId: string): TextStyleDef {
    return this.styles.get(styleId) ?? this.styles.get(DEFAULT_DIALOGUE_TEXT_STYLE) ?? this.fallbackStyle;
  }

  private isRevealComplete(): boolean {
    return this.revealSkipped || this.nodeTime >= this.lastRevealTotal - 1e-4;
  }

  private onConfirmInput(): void {
    const dlg = this.currentDialogue;
    const node = this.currentNode;
    if (!dlg || !node) return;
    // Guard against the very same frame / keydown that opened the dialogue
    if (this.nodeTime < 0.04) return;

    if (!this.isRevealComplete()) {
      this.revealSkipped = true;
      return;
    }

    if (node.type === 'line') {
      const next = node.next ? dlg.nodes.find((n) => n.id === node.next) : undefined;
      this.enterNode(next);
    } else if (node.type === 'choice') {
      const ch = node.choices[this.choiceIndex];
      const next = ch?.next ? dlg.nodes.find((n) => n.id === ch.next) : undefined;
      this.enterNode(next);
    }
  }

  private installInput(signal?: AbortSignal): void {
    const isEditable = (t: EventTarget | null) => {
      const tag = (t as HTMLElement | null)?.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };

    window.addEventListener('keydown', (e) => {
      if (!this.active || isEditable(e.target)) return;
      const node = this.currentNode!;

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
  }

  render(encoder: GPUCommandEncoder, view: GPUTextureView, screenW: number, screenH: number, dpr: number): void {
    const node = this.currentNode;
    if (!this.active || !node || !this.mediumBoxTex) return;

    const style = this.resolveStyle(node.textStyle);
    const textRenderer = this.getTextRenderer(style.font || DEFAULT_TEXT_FONT)
      ?? this.getTextRenderer(DEFAULT_TEXT_FONT);

    // 1. Responsive width: 2/3 of screenW at >= 16:9, smoothly adapting to 100% of screenW at <= 4:3
    const aspect = screenW / Math.max(1, screenH);
    const narrowT = clamp01((WIDE_ASPECT - aspect) / (WIDE_ASPECT - NARROW_ASPECT));
    const widthFrac = (2 / 3) + (1 - 2 / 3) * narrowT;
    const boxW = Math.min(screenW, Math.round(screenW * widthFrac));

    const uiScale = Math.max(2, Math.round(3 * dpr));
    const mainBorderPx = MEDIUM_SLICE_PX * uiScale;
    const padX = mainBorderPx + Math.round(12 * dpr);
    const padY = mainBorderPx + Math.round(10 * dpr);

    // Base box height scales gently with screen height and expands if a Decision node has many choices
    const extraChoicesH = node.type === 'choice' ? Math.max(0, node.choices.length - 2) * Math.round(28 * dpr) : 0;
    const boxH = Math.min(
      Math.round(screenH * 0.45),
      Math.round(Math.max(132 * dpr, Math.min(204 * dpr, screenH * 0.22))) + extraChoicesH,
    );
    const bottomMargin = Math.round(16 * dpr * (1 - narrowT));
    const boxX = Math.round((screenW - boxW) * 0.5);
    const boxY = Math.round(screenH - boxH - bottomMargin);

    // 2. Portrait frame (little-box.png): top-right of main frame, protruding 1/3 above its top edge
    const speaker = node.speakerId ? this.participants.get(node.speakerId) : undefined;
    const portraitTex = speaker?.portrait ? this.ensurePortrait(speaker.portrait) : null;
    const showPortraitBox = !!(this.littleBoxTex && portraitTex);

    const portSize = Math.round(Math.min(118 * dpr, Math.max(76 * dpr, boxH * 0.66)));
    const portX = Math.round(boxX + boxW - portSize - mainBorderPx);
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

    // Inner text bounds (kept clear of the portrait box on the right)
    const contentX = boxX + padX;
    const contentRight = showPortraitBox
      ? portX - Math.round(12 * dpr)
      : boxX + boxW - padX;
    const contentW = Math.max(64 * dpr, contentRight - contentX);
    let cursorY = boxY + padY;

    this.choiceHitRects = [];

    // Pre-compute choice row geometry so highlight rect draws inside the UI quad pass underneath the text
    const r = textRenderer;
    const bodyScale = r ? (style.size * dpr) / r.layout.fontPx : 1;
    const nameScale = bodyScale * 0.78;
    const speakerName = speaker?.name?.trim() ?? '';

    const speakerShaped = r && speakerName
      ? r.shape(speakerName, { letterSpacing: style.letterSpacing, align: 'left' })
      : null;
    const textTopY = speakerShaped
      ? cursorY + Math.round(speakerShaped.height * nameScale + 4 * dpr)
      : cursorY;

    const rawText = node.text.trim();
    const wrappedBody = r && rawText
      ? r.wrapText(rawText, contentW / Math.max(1e-4, bodyScale), style.letterSpacing)
      : '';
    const bodyShaped = r && wrappedBody
      ? r.shape(wrappedBody, { ...toShapeOptions(style), align: 'left' })
      : null;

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

    // Choice rows layout (if Decision node and prompt reveal is complete)
    const choiceScale = bodyScale * 0.92;
    const choiceRowGap = Math.round(4 * dpr);
    const shapedChoices: { shaped: ReturnType<TextRenderer['shape']>; x: number; y: number; h: number }[] = [];
    if (r && node.type === 'choice' && revealDone) {
      let cy = bodyShaped
        ? textTopY + Math.round(bodyShaped.height * bodyScale + 8 * dpr)
        : textTopY;
      for (let i = 0; i < node.choices.length; i++) {
        const prefix = i === this.choiceIndex ? '> ' : '  ';
        const lineTxt = r.wrapText(`${prefix}${node.choices[i].text}`, contentW / Math.max(1e-4, choiceScale), style.letterSpacing);
        const sh = r.shape(lineTxt, { letterSpacing: style.letterSpacing, lineSpacing: style.lineSpacing, align: 'left' });
        const rowH = Math.max(Math.round(22 * dpr), Math.round(sh.height * choiceScale));
        const hitRect = { x: contentX - Math.round(6 * dpr), y: cy - Math.round(2 * dpr), w: contentW + Math.round(12 * dpr), h: rowH + Math.round(4 * dpr) };
        this.choiceHitRects.push(hitRect);
        if (i === this.choiceIndex) {
          this.ui.drawRect(hitRect.x, hitRect.y, hitRect.w, hitRect.h, [1.0, 0.85, 0.55, 0.14]);
        }
        shapedChoices.push({ shaped: sh, x: contentX, y: cy, h: rowH });
        cy += rowH + choiceRowGap;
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
          const lt = glyphLocalTime(idle, this.nodeTime, idleOffsets[i]);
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
