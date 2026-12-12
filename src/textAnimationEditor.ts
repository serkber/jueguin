// Animations dock UI (bottom-center dock, F4) for the Text editor (texts.html).
//
// Two distinct, visually separated timelines:
//   1. Top General Timeline ("Full text"): controlled by Play / Pause (Space), Stop, Loop, Play All, or direct mouse
//      scrubbing. Animates ALL letters of the sample text across the total staggered clip duration (or full sequence).
//   2. Bottom Track Ruler ("1st Letter Tracks", [0 .. duration]): scrubbing this ruler (or dragging/editing keyframes)
//      animates ONLY the first letter (glyph 0) while all other letters stay still in their rest style.

import {
  boundedLoopDuration,
  computeGlyphStaggerOffsets,
  createSeededTrack,
  defaultTextAnimation,
  evalTextInterp,
  evaluateGlyphAnimation,
  evaluateTrackColorHex,
  evaluateTrackNumber,
  getSlotSpec,
  glyphLocalTime,
  hasActiveTracks,
  listTextAnimSlots,
  pushAnimatedText,
  pushBoundedLoopText,
  roundTime,
  sortTrackKeys,
  TEXT_INTERP_MODES,
  TEXT_TRACK_DEFS,
  TEXT_TRACK_MAP,
  totalAnimationDuration,
  type TextAnimationDef,
  type TextInterpMode,
  type TextKeyframe,
  type TextStaggerFrom,
  type TextStaggerMode,
  type TextTrackDef,
  type TextTrackGroup,
  type TextTrackProperty,
} from './textAnimations';
import type { ShapedText, TextRenderer } from './textRenderer';
import { toGlyphInstance, type TextStyleDef } from './textStyles';
import { isTextEditing } from './undoHistory';

/**
 * - 'stopped': stage displays static base style on every letter
 * - 'global-play' / 'global-pause': top general timeline drives ALL letters with stagger
 * - 'sequence-play' / 'sequence-pause': top general timeline drives Intro -> Idle -> Outro across ALL letters
 * - 'letter-scrub': track timeline drives ONLY the 1st letter (`glyphs[0]`), keeping `glyphs[1..N-1]` at rest
 */
export type AnimPreviewState =
  | 'stopped'
  | 'global-play'
  | 'global-pause'
  | 'sequence-play'
  | 'sequence-pause'
  | 'letter-scrub';

interface SequenceStage {
  slotId: string;
  label: string;
  anim: TextAnimationDef;
  start: number;
  duration: number;
  cycles: number;
}

const LANE_PAD_PX = 12;

export class TextAnimationEditor {
  private style: TextStyleDef | null = null;
  private activeSlotId = 'intro';
  private state: AnimPreviewState = 'stopped';

  /** General timeline playhead (seconds in `[0, totalClipDuration]` or `[0, seqTotalDuration]`). */
  private globalPlayhead = 0;
  /** Single-letter track playhead (seconds in `[0, anim.duration]`). */
  private letterPlayhead = 0;

  private loopPreview = true;
  private selectedTrackProp: TextTrackProperty | null = null;
  private selectedKeyIdx = -1;

  // Play All sequence stages
  private seqStages: SequenceStage[] = [];
  private seqTotalDuration = 0;

  // Latest shaped text metrics from the stage
  private lastMaxOffset = 0;
  private lastFirstOffset = 0;
  private lastFontPx = 64;
  private lastShaped: ShapedText | null = null;

  // Header DOM
  private readonly tabsEl: HTMLElement;
  private readonly btnClearSlot: HTMLButtonElement;

  // Top General Full-Text Timeline DOM
  private readonly btnPlay: HTMLButtonElement;
  private readonly btnStop: HTMLButtonElement;
  private readonly btnLoopPreview: HTMLButtonElement;
  private readonly btnPlayAll: HTMLButtonElement;
  private readonly globalRulerEl: HTMLElement;
  private readonly globalSpansEl: HTMLElement;
  private readonly globalTicksEl: HTMLElement;
  private readonly globalPlayheadEl: HTMLElement;
  private readonly timeReadoutEl: HTMLElement;

  // Bottom Letter Tracks Section DOM
  private readonly addTrackSel: HTMLSelectElement;
  private readonly durInput: HTMLInputElement;
  private readonly loopChk: HTMLInputElement;
  private readonly staggerModeSel: HTMLSelectElement;
  private readonly staggerFromSel: HTMLSelectElement;
  private readonly staggerDelayInput: HTMLInputElement;
  private readonly letterNoteEl: HTMLElement;

  private readonly trackLabelsEl: HTMLElement;
  private readonly rulerTicksEl: HTMLElement;
  private readonly rulerAreaEl: HTMLElement;
  private readonly lanesScrollEl: HTMLElement;
  private readonly lanesInnerEl: HTMLElement;
  private readonly playheadLineEl: HTMLElement;
  private readonly keyPaneEl: HTMLElement;

  private readonly liveValueEls = new Map<TextTrackProperty, HTMLElement>();

  constructor(
    private readonly dockRoot: HTMLElement,
    private readonly onEdited: () => void,
  ) {
    const header = dockRoot.querySelector<HTMLElement>('.dock-header')!;
    const collapseBtn = header.querySelector<HTMLElement>('.dock-collapse')!;

    const headerControls = document.createElement('div');
    headerControls.className = 'anim-head-bar';
    headerControls.innerHTML = `
      <div class="anim-tabs"></div>
      <div class="anim-head-right">
        <button class="dbg-btn mini anim-clear-btn" title="Remove all tracks and reset this animation slot">Reset slot</button>
      </div>`;
    header.insertBefore(headerControls, collapseBtn);

    this.tabsEl = headerControls.querySelector('.anim-tabs')!;
    this.btnClearSlot = headerControls.querySelector('.anim-clear-btn')!;
    this.btnClearSlot.addEventListener('mousedown', (e) => e.preventDefault());

    const body = dockRoot.querySelector<HTMLElement>('.dock-body')!;
    body.innerHTML = `
      <div class="anim-global-panel">
        <div class="anim-transport">
          <button class="dbg-btn mini" data-act="play" title="Play / Pause full-text animation (Space)">&#9654; Play</button>
          <button class="dbg-btn mini" data-act="stop" title="Stop preview and show static base style">&#9632; Stop</button>
          <button class="dbg-btn mini active" data-act="loop-preview" title="Repeat full-text playback">Loop</button>
          <button class="dbg-btn mini" data-act="play-all" title="Play full sequence (Intro → Idle → Outro) on all letters">Play All</button>
        </div>
        <span class="anim-global-lbl" title="Total timeline across all staggered letters">Full text</span>
        <div class="anim-global-ruler" title="Scrub full animation across all letters (Shift snaps 0.05s)">
          <div class="anim-global-spans"></div>
          <div class="anim-global-ticks"></div>
          <div class="anim-global-playhead"><div class="anim-global-playhead-cap"></div></div>
        </div>
        <span class="anim-time">0.00s</span>
      </div>

      <div class="anim-section-gap"></div>

      <div class="anim-toolbar">
        <select class="anim-add-track" title="Add an animatable property track"></select>
        <label class="anim-ctl" title="Single-letter track duration">
          <span>Letter duration</span>
          <input type="number" class="dbg-input anim-num" data-ctl="duration" min="0.05" step="0.05" />
          <span class="anim-unit">s</span>
        </label>
        <label class="chk anim-ctl" title="Continuously wrap each letter's timeline (typical for Idle)">
          <input type="checkbox" data-ctl="loop" />
          <span>Loop clip</span>
        </label>
        <span class="anim-sep"></span>
        <label class="anim-ctl" title="How each letter's start offset is calculated in Full text">
          <span>Letter offset</span>
          <select data-ctl="stagger-mode">
            <option value="index">Letter order</option>
            <option value="x">X coordinate</option>
          </select>
        </label>
        <select data-ctl="stagger-from" title="Direction / origin of the letter wave">
          <option value="start">From start</option>
          <option value="center">From center</option>
          <option value="end">From end</option>
        </select>
        <label class="anim-ctl" title="Start delay per letter (or per char width in X mode)">
          <span>Delay</span>
          <input type="number" class="dbg-input anim-num" data-ctl="stagger-delay" min="0" step="0.01" />
          <span class="anim-unit">s</span>
        </label>
        <span class="anim-letter-note">Track bar scrubs 1st letter only</span>
      </div>

      <div class="anim-workspace">
        <div class="anim-left">
          <div class="anim-left-head">
            <span>1st Letter Tracks</span>
            <button class="dbg-btn mini" data-act="key-playhead" title="Insert keyframe at track playhead">+ Key</button>
          </div>
          <div class="anim-track-labels"></div>
        </div>
        <div class="anim-center">
          <div class="anim-ruler" title="Scrub 1st letter only across [0 .. duration] (Shift snaps 0.05s)">
            <div class="anim-ruler-ticks"></div>
          </div>
          <div class="anim-lanes-scroll">
            <div class="anim-lanes-inner"></div>
          </div>
          <div class="anim-playhead"><div class="anim-playhead-cap"></div></div>
        </div>
        <div class="anim-key-pane"></div>
      </div>`;

    this.btnPlay = body.querySelector('[data-act="play"]')!;
    this.btnStop = body.querySelector('[data-act="stop"]')!;
    this.btnLoopPreview = body.querySelector('[data-act="loop-preview"]')!;
    this.btnPlayAll = body.querySelector('[data-act="play-all"]')!;
    this.globalRulerEl = body.querySelector('.anim-global-ruler')!;
    this.globalSpansEl = body.querySelector('.anim-global-spans')!;
    this.globalTicksEl = body.querySelector('.anim-global-ticks')!;
    this.globalPlayheadEl = body.querySelector('.anim-global-playhead')!;
    this.timeReadoutEl = body.querySelector('.anim-time')!;

    for (const b of [this.btnPlay, this.btnStop, this.btnLoopPreview, this.btnPlayAll]) {
      b.addEventListener('mousedown', (e) => e.preventDefault());
    }

    this.addTrackSel = body.querySelector('.anim-add-track')!;
    this.durInput = body.querySelector('[data-ctl="duration"]')!;
    this.loopChk = body.querySelector('[data-ctl="loop"]')!;
    this.staggerModeSel = body.querySelector('[data-ctl="stagger-mode"]')!;
    this.staggerFromSel = body.querySelector('[data-ctl="stagger-from"]')!;
    this.staggerDelayInput = body.querySelector('[data-ctl="stagger-delay"]')!;
    this.letterNoteEl = body.querySelector('.anim-letter-note')!;

    this.trackLabelsEl = body.querySelector('.anim-track-labels')!;
    this.rulerAreaEl = body.querySelector('.anim-ruler')!;
    this.rulerTicksEl = body.querySelector('.anim-ruler-ticks')!;
    this.lanesScrollEl = body.querySelector('.anim-lanes-scroll')!;
    this.lanesInnerEl = body.querySelector('.anim-lanes-inner')!;
    this.playheadLineEl = body.querySelector('.anim-playhead')!;
    this.keyPaneEl = body.querySelector('.anim-key-pane')!;

    this.bindEvents();
    this.renderAll();
  }

  /** Selects the style being edited (called when selection changes or undo/redo runs). */
  setStyle(style: TextStyleDef | null): void {
    const changedStyle = this.style?.id !== style?.id;
    this.style = style;
    if (changedStyle) {
      this.selectedTrackProp = null;
      this.selectedKeyIdx = -1;
      if (this.isSequenceMode()) this.stop();
    }
    this.clampSelection();
    this.recomputeStaggerMetrics();
    if (this.isSequenceMode()) this.rebuildSequenceStages();
    this.renderAll();
  }

  stop(): void {
    this.state = 'stopped';
    this.globalPlayhead = 0;
    this.letterPlayhead = 0;
    this.syncTransportUi();
    this.renderGlobalRuler();
    this.updatePlayheadVisuals();
    this.updateLiveTrackValues();
  }

  private isPlaying(): boolean {
    return this.state === 'global-play' || this.state === 'sequence-play';
  }

  private isSequenceMode(): boolean {
    return this.state === 'sequence-play' || this.state === 'sequence-pause';
  }

  private getViewAnim(): TextAnimationDef {
    return this.style?.animations[this.activeSlotId] ?? defaultTextAnimation(this.activeSlotId);
  }

  /** Lazily creates and returns `style.animations[activeSlotId]` when the user edits the slot. */
  private ensureMutAnim(): TextAnimationDef | null {
    if (!this.style) return null;
    if (!this.style.animations[this.activeSlotId]) {
      this.style.animations[this.activeSlotId] = defaultTextAnimation(this.activeSlotId);
    }
    return this.style.animations[this.activeSlotId];
  }

  private currentGlobalMaxTime(): number {
    if (this.isSequenceMode() && this.seqTotalDuration > 0) {
      return this.seqTotalDuration;
    }
    return this.currentTotalDuration(this.getViewAnim());
  }

  private currentTotalDuration(anim: TextAnimationDef): number {
    return totalAnimationDuration(anim, this.lastMaxOffset);
  }

  private bindEvents(): void {
    // Sync vertical scroll between track labels and timeline lanes
    let syncingScroll = false;
    this.lanesScrollEl.addEventListener('scroll', () => {
      if (syncingScroll) return;
      syncingScroll = true;
      this.trackLabelsEl.scrollTop = this.lanesScrollEl.scrollTop;
      syncingScroll = false;
    });
    this.trackLabelsEl.addEventListener('scroll', () => {
      if (syncingScroll) return;
      syncingScroll = true;
      this.lanesScrollEl.scrollTop = this.trackLabelsEl.scrollTop;
      syncingScroll = false;
    });

    // Transport (always controls the Top General Full-Text timeline)
    this.btnPlay.addEventListener('click', () => this.togglePlay());
    this.btnStop.addEventListener('click', () => this.stop());
    this.btnLoopPreview.addEventListener('click', () => {
      this.loopPreview = !this.loopPreview;
      this.btnLoopPreview.classList.toggle('active', this.loopPreview);
    });
    this.btnPlayAll.addEventListener('click', () => this.startSequence());

    // Top General Full-Text Timeline scrubbing -> animates ALL letters with stagger
    this.globalRulerEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.style) return;
      e.preventDefault();
      this.globalRulerEl.setPointerCapture(e.pointerId);
      const scrubGlobal = (ev: PointerEvent) => {
        const maxT = this.currentGlobalMaxTime();
        const t = this.clientXToTimeOn(this.globalRulerEl, ev.clientX, maxT, ev.shiftKey);
        this.globalPlayhead = t;
        if (this.isSequenceMode()) {
          this.state = 'sequence-pause';
          this.syncSequenceActiveTab(t);
        } else {
          this.state = 'global-pause';
          const anim = this.getViewAnim();
          this.letterPlayhead = glyphLocalTime(anim, t, this.lastFirstOffset);
        }
        this.syncTransportUi();
        this.updatePlayheadVisuals();
        this.updateLiveTrackValues();
      };
      scrubGlobal(e);
      const onUp = () => {
        this.globalRulerEl.removeEventListener('pointermove', scrubGlobal);
        this.globalRulerEl.removeEventListener('pointerup', onUp);
        this.globalRulerEl.removeEventListener('pointercancel', onUp);
      };
      this.globalRulerEl.addEventListener('pointermove', scrubGlobal);
      this.globalRulerEl.addEventListener('pointerup', onUp);
      this.globalRulerEl.addEventListener('pointercancel', onUp);
    });

    // Bottom Track Ruler scrubbing -> animates ONLY the 1st letter (`glyphs[0]`)
    this.rulerAreaEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.style) return;
      e.preventDefault();
      this.rulerAreaEl.setPointerCapture(e.pointerId);
      const scrubLetter = (ev: PointerEvent) => {
        const anim = this.getViewAnim();
        const t = this.clientXToTimeOn(this.rulerAreaEl, ev.clientX, anim.duration, ev.shiftKey);
        const wasSeq = this.isSequenceMode();
        this.state = 'letter-scrub';
        this.letterPlayhead = t;
        if (wasSeq) this.renderGlobalRuler();
        this.syncTransportUi();
        this.updatePlayheadVisuals();
        this.updateLiveTrackValues();
      };
      scrubLetter(e);
      const onUp = () => {
        this.rulerAreaEl.removeEventListener('pointermove', scrubLetter);
        this.rulerAreaEl.removeEventListener('pointerup', onUp);
        this.rulerAreaEl.removeEventListener('pointercancel', onUp);
      };
      this.rulerAreaEl.addEventListener('pointermove', scrubLetter);
      this.rulerAreaEl.addEventListener('pointerup', onUp);
      this.rulerAreaEl.addEventListener('pointercancel', onUp);
    });

    // Add track dropdown
    this.addTrackSel.addEventListener('change', () => {
      const prop = this.addTrackSel.value as TextTrackProperty;
      this.addTrackSel.value = '';
      if (!prop || !this.style) return;
      const anim = this.ensureMutAnim();
      if (!anim || anim.tracks.some((t) => t.property === prop)) return;
      const track = createSeededTrack(prop, this.style, this.activeSlotId, anim.duration);
      anim.tracks.push(track);
      this.selectedTrackProp = prop;
      this.selectedKeyIdx = 0;
      if (this.state === 'stopped') {
        this.state = 'letter-scrub';
        this.letterPlayhead = 0;
      }
      this.onEdited();
      this.renderAll();
    });

    // + Key at track playhead
    this.dockRoot.querySelector('[data-act="key-playhead"]')?.addEventListener('click', () => {
      const anim = this.ensureMutAnim();
      if (!anim || anim.tracks.length === 0 || !this.style) return;
      const track = anim.tracks.find((t) => t.property === this.selectedTrackProp) ?? anim.tracks[0];
      const t = Math.min(anim.duration, Math.max(0, roundTime(this.letterPlayhead)));
      this.insertKeyAt(track, t);
    });

    // Duration
    this.durInput.addEventListener('change', () => {
      const v = Number(this.durInput.value);
      if (!Number.isFinite(v) || v < 0.05) {
        this.durInput.value = String(this.getViewAnim().duration);
        return;
      }
      const anim = this.ensureMutAnim();
      if (!anim) return;
      const oldDur = Math.max(0.05, anim.duration);
      const newDur = roundTime(Math.max(0.05, v));
      if (newDur === oldDur) return;
      const ratio = newDur / oldDur;
      for (const tr of anim.tracks) {
        for (const k of tr.keys) {
          k.time = Math.min(newDur, roundTime(k.time * ratio));
        }
      }
      anim.duration = newDur;
      this.letterPlayhead = Math.min(this.letterPlayhead, newDur);
      this.globalPlayhead = Math.min(this.globalPlayhead, this.currentTotalDuration(anim));
      this.onEdited();
      this.renderAll();
    });

    // Loop clip
    this.loopChk.addEventListener('change', () => {
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.loop = this.loopChk.checked;
      this.onEdited();
      this.renderGlobalRuler();
      this.renderTrackRuler();
      this.updatePlayheadVisuals();
    });

    // Stagger controls
    this.staggerModeSel.addEventListener('change', () => {
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.stagger.mode = this.staggerModeSel.value as TextStaggerMode;
      this.onEdited();
      this.recomputeStaggerMetrics();
      this.renderGlobalRuler();
      this.updatePlayheadVisuals();
    });
    this.staggerFromSel.addEventListener('change', () => {
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.stagger.from = this.staggerFromSel.value as TextStaggerFrom;
      this.onEdited();
      this.recomputeStaggerMetrics();
      this.renderGlobalRuler();
      this.updatePlayheadVisuals();
    });
    this.staggerDelayInput.addEventListener('input', () => {
      const v = Number(this.staggerDelayInput.value);
      if (this.staggerDelayInput.value === '' || !Number.isFinite(v)) return;
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.stagger.delay = Math.max(0, roundTime(v));
      this.onEdited();
      this.recomputeStaggerMetrics();
      this.renderGlobalRuler();
      this.updatePlayheadVisuals();
    });
    this.staggerDelayInput.addEventListener('change', () => {
      this.staggerDelayInput.value = String(this.getViewAnim().stagger.delay);
    });

    // Reset slot
    this.btnClearSlot.addEventListener('click', () => {
      if (!this.style || !this.style.animations[this.activeSlotId]) return;
      const spec = getSlotSpec(this.activeSlotId);
      if (hasActiveTracks(this.style.animations[this.activeSlotId]) &&
          !window.confirm(`Clear all tracks in "${spec.label}" for "${this.style.name}"?`)) {
        return;
      }
      delete this.style.animations[this.activeSlotId];
      this.selectedTrackProp = null;
      this.selectedKeyIdx = -1;
      if (this.state !== 'stopped') this.stop();
      this.onEdited();
      this.renderAll();
    });

    // Keyboard shortcuts: Space toggles General Play/Pause, Delete removes selected keyframe
    window.addEventListener('keydown', (e) => {
      if (this.dockRoot.classList.contains('collapsed') || !this.style) return;
      if (isTextEditing(e.target)) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey && tag !== 'BUTTON' && tag !== 'SELECT') {
        if (hasActiveTracks(this.getViewAnim()) || this.state !== 'stopped') {
          e.preventDefault();
          this.togglePlay();
        }
      } else if ((e.code === 'Delete' || e.code === 'Backspace') && !e.ctrlKey && !e.metaKey) {
        if (this.selectedTrackProp && this.selectedKeyIdx >= 0) {
          e.preventDefault();
          this.deleteSelectedKey();
        }
      }
    });

    window.addEventListener('resize', () => {
      this.renderGlobalRuler();
      this.renderTrackRuler();
      this.updatePlayheadVisuals();
    });
  }

  private clientXToTimeOn(el: HTMLElement, clientX: number, duration: number, snap50ms: boolean): number {
    const rect = el.getBoundingClientRect();
    const usable = Math.max(1, rect.width - LANE_PAD_PX * 2);
    const u = Math.min(1, Math.max(0, (clientX - rect.left - LANE_PAD_PX) / usable));
    const raw = u * duration;
    const step = snap50ms ? 0.05 : 0.01;
    return Math.min(duration, Math.max(0, roundTime(Math.round(raw / step) * step)));
  }

  private timeToLanePercent(time: number, duration: number): string {
    const u = duration > 1e-6 ? Math.min(1, Math.max(0, time / duration)) : 0;
    return `calc(${LANE_PAD_PX}px + (100% - ${LANE_PAD_PX * 2}px) * ${u.toFixed(5)})`;
  }

  private togglePlay(): void {
    if (!this.style) return;
    if (this.state === 'global-play') {
      this.state = 'global-pause';
    } else if (this.state === 'sequence-play') {
      this.state = 'sequence-pause';
    } else if (this.state === 'sequence-pause') {
      if (this.globalPlayhead >= this.seqTotalDuration - 1e-4) this.globalPlayhead = 0;
      this.state = 'sequence-play';
    } else {
      const anim = this.getViewAnim();
      const total = this.currentTotalDuration(anim);
      if (this.state === 'letter-scrub' || this.state === 'stopped' || this.globalPlayhead >= total - 1e-4) {
        this.globalPlayhead = 0;
      }
      this.state = 'global-play';
    }
    this.syncTransportUi();
    this.updatePlayheadVisuals();
  }

  private rebuildSequenceStages(): boolean {
    if (!this.style) return false;
    const slots = listTextAnimSlots(this.style.animations);
    const stages: SequenceStage[] = [];
    let cursor = 0;
    for (const s of slots) {
      const anim = this.style.animations[s.id];
      if (!hasActiveTracks(anim)) continue;
      const maxOffset = this.lastShaped
        ? computeGlyphStaggerOffsets(this.lastShaped, this.lastFontPx, anim.stagger).maxOffset
        : 0;
      let cycles = 1;
      let dur = totalAnimationDuration(anim, maxOffset);
      if (anim.loop) {
        cycles = Math.max(1, Math.round(2.4 / Math.max(0.05, anim.duration)));
        dur = boundedLoopDuration(anim, cycles, maxOffset);
      }
      stages.push({ slotId: s.id, label: s.label, anim, start: cursor, duration: dur, cycles });
      cursor += dur;
    }
    this.seqStages = stages;
    this.seqTotalDuration = cursor;
    return stages.length > 0;
  }

  private startSequence(): void {
    if (!this.rebuildSequenceStages()) return;
    this.globalPlayhead = 0;
    this.activeSlotId = this.seqStages[0].slotId;
    this.state = 'sequence-play';
    this.renderAll();
  }

  private findSequenceStageAt(globalT: number): { stage: SequenceStage; stageLocalT: number } | null {
    if (this.seqStages.length === 0) return null;
    for (let i = 0; i < this.seqStages.length; i++) {
      const st = this.seqStages[i];
      if (globalT < st.start + st.duration || i === this.seqStages.length - 1) {
        return { stage: st, stageLocalT: Math.min(st.duration, Math.max(0, globalT - st.start)) };
      }
    }
    return null;
  }

  private syncSequenceActiveTab(globalT: number): void {
    const found = this.findSequenceStageAt(globalT);
    if (!found) return;
    const { stage, stageLocalT } = found;
    if (this.activeSlotId !== stage.slotId) {
      this.activeSlotId = stage.slotId;
      this.selectedTrackProp = null;
      this.selectedKeyIdx = -1;
      this.clampSelection();
      this.recomputeStaggerMetrics();
      this.renderTabs();
      this.syncToolbarControls();
      this.renderTrackRuler();
      this.renderTracksAndLanes();
      this.renderKeyInspector();
    }
    this.letterPlayhead = glyphLocalTime(stage.anim, stageLocalT, this.lastFirstOffset);
  }

  private recomputeStaggerMetrics(): void {
    if (!this.lastShaped || this.lastShaped.glyphs.length === 0) {
      this.lastMaxOffset = 0;
      this.lastFirstOffset = 0;
      return;
    }
    const anim = this.getViewAnim();
    const { offsets, maxOffset } = computeGlyphStaggerOffsets(this.lastShaped, this.lastFontPx, anim.stagger);
    this.lastMaxOffset = maxOffset;
    this.lastFirstOffset = offsets[0] ?? 0;
  }

  /**
   * Advances playback by `dt` and pushes glyphs into `renderer`:
   *   - `'stopped'`: returns `false` so caller draws the static base style
   *   - `'letter-scrub'`: animates ONLY glyph 0 at `letterPlayhead`; glyphs 1..N-1 stay in their rest style
   *   - `'global-*'` / `'sequence-*'`: animates ALL glyphs with full stagger at `globalPlayhead`
   */
  tickAndPush(dt: number, renderer: TextRenderer, style: TextStyleDef, shaped: ShapedText): boolean {
    this.lastShaped = shaped;
    this.lastFontPx = renderer.layout.fontPx;

    // Sequence mode (Play All / scrubbed sequence)
    if (this.isSequenceMode()) {
      if (this.seqStages.length === 0 && !this.rebuildSequenceStages()) {
        this.stop();
        return false;
      }
      if (this.state === 'sequence-play') {
        this.globalPlayhead += dt;
        if (this.globalPlayhead >= this.seqTotalDuration) {
          if (this.loopPreview) {
            this.globalPlayhead = this.globalPlayhead % Math.max(0.05, this.seqTotalDuration);
          } else {
            this.globalPlayhead = this.seqTotalDuration;
            this.state = 'sequence-pause';
            this.syncTransportUi();
          }
        }
      }
      this.syncSequenceActiveTab(this.globalPlayhead);
      const found = this.findSequenceStageAt(this.globalPlayhead);
      if (!found) return false;
      this.updatePlayheadVisuals();
      this.updateLiveTrackValues();
      if (found.stage.anim.loop) {
        pushBoundedLoopText(renderer, style, shaped, found.stage.anim, found.stageLocalT, found.stage.cycles);
      } else {
        pushAnimatedText(renderer, style, shaped, found.stage.anim, found.stageLocalT);
      }
      return true;
    }

    const anim = this.getViewAnim();
    const { offsets, maxOffset } = computeGlyphStaggerOffsets(shaped, renderer.layout.fontPx, anim.stagger);
    const firstOff = offsets[0] ?? 0;
    if (Math.abs(maxOffset - this.lastMaxOffset) > 1e-4 || Math.abs(firstOff - this.lastFirstOffset) > 1e-4) {
      this.lastMaxOffset = maxOffset;
      this.lastFirstOffset = firstOff;
      this.renderGlobalRuler();
    }

    if (this.state === 'stopped') {
      this.updateLiveTrackValues();
      return false;
    }

    // Track ruler / keyframe scrub mode: ONLY animate the first letter (glyph 0)!
    if (this.state === 'letter-scrub') {
      this.updatePlayheadVisuals();
      this.updateLiveTrackValues();
      if (!hasActiveTracks(anim) || shaped.glyphs.length === 0) return false;

      const rest = toGlyphInstance(style);
      renderer.begin();
      renderer.push(shaped.glyphs[0], evaluateGlyphAnimation(style, shaped.glyphs[0], anim, this.letterPlayhead));
      for (let i = 1; i < shaped.glyphs.length; i++) {
        renderer.push(shaped.glyphs[i], rest);
      }
      return true;
    }

    // General Full-Text mode (global-play or global-pause)
    const total = totalAnimationDuration(anim, maxOffset);
    if (this.state === 'global-play') {
      this.globalPlayhead += dt;
      if (anim.loop) {
        this.globalPlayhead = this.globalPlayhead % Math.max(0.05, anim.duration);
      } else if (this.globalPlayhead >= total) {
        if (this.loopPreview) {
          this.globalPlayhead = this.globalPlayhead % Math.max(0.05, total);
        } else {
          this.globalPlayhead = total;
          this.state = 'global-pause';
          this.syncTransportUi();
        }
      }
    }

    this.letterPlayhead = glyphLocalTime(anim, this.globalPlayhead, firstOff);
    this.updatePlayheadVisuals();
    this.updateLiveTrackValues();

    if (!hasActiveTracks(anim)) return false;
    pushAnimatedText(renderer, style, shaped, anim, this.globalPlayhead);
    return true;
  }

  // ---------- Keyframe & Track Mutations ----------

  private focusFirstLetterAt(time: number): void {
    const wasSeq = this.isSequenceMode();
    this.state = 'letter-scrub';
    this.letterPlayhead = time;
    if (wasSeq) this.renderGlobalRuler();
    this.syncTransportUi();
  }

  private insertKeyAt(track: TextTrackDef, time: number): void {
    if (!this.style) return;
    const spec = TEXT_TRACK_MAP.get(track.property)!;
    const rest = spec.restValue(this.style);
    const val = spec.kind === 'color'
      ? evaluateTrackColorHex(track, time, String(rest))
      : Math.round(evaluateTrackNumber(track, time, Number(rest)) * 1000) / 1000;

    const existingIdx = track.keys.findIndex((k) => Math.abs(k.time - time) < 0.005);
    let targetKey: TextKeyframe;
    if (existingIdx >= 0) {
      targetKey = track.keys[existingIdx];
      targetKey.value = val;
    } else {
      targetKey = { time, value: val, interp: 'easeOut' };
      track.keys.push(targetKey);
      sortTrackKeys(track);
    }
    this.selectedTrackProp = track.property;
    this.selectedKeyIdx = track.keys.indexOf(targetKey);
    if (!this.isPlaying()) this.focusFirstLetterAt(time);
    this.onEdited();
    this.renderAll();
  }

  private deleteSelectedKey(): void {
    const anim = this.ensureMutAnim();
    if (!anim || !this.selectedTrackProp) return;
    const track = anim.tracks.find((t) => t.property === this.selectedTrackProp);
    if (!track || this.selectedKeyIdx < 0 || this.selectedKeyIdx >= track.keys.length) return;
    track.keys.splice(this.selectedKeyIdx, 1);
    this.selectedKeyIdx = Math.min(this.selectedKeyIdx, track.keys.length - 1);
    this.onEdited();
    this.renderAll();
  }

  private clampSelection(): void {
    const anim = this.style?.animations[this.activeSlotId];
    if (!anim) {
      this.selectedTrackProp = null;
      this.selectedKeyIdx = -1;
      return;
    }
    const track = anim.tracks.find((t) => t.property === this.selectedTrackProp);
    if (!track) {
      this.selectedTrackProp = anim.tracks[0]?.property ?? null;
      this.selectedKeyIdx = anim.tracks[0]?.keys.length ? 0 : -1;
    } else if (this.selectedKeyIdx >= track.keys.length) {
      this.selectedKeyIdx = track.keys.length - 1;
    }
  }

  // ---------- Rendering ----------

  renderAll(): void {
    this.renderTabs();
    this.syncToolbarControls();
    this.syncTransportUi();
    this.renderGlobalRuler();
    this.renderTrackRuler();
    this.renderTracksAndLanes();
    this.renderKeyInspector();
    this.updatePlayheadVisuals();
    this.updateLiveTrackValues();
  }

  private renderTabs(): void {
    this.tabsEl.replaceChildren();
    const slots = listTextAnimSlots(this.style?.animations);
    if (!slots.some((s) => s.id === this.activeSlotId)) {
      this.activeSlotId = slots[0]?.id ?? 'intro';
    }
    for (const slot of slots) {
      const btn = document.createElement('button');
      const active = slot.id === this.activeSlotId;
      const populated = hasActiveTracks(this.style?.animations[slot.id]);
      btn.className = `anim-tab${active ? ' active' : ''}${populated ? ' populated' : ''}`;
      btn.textContent = slot.label;
      if (populated) {
        const dot = document.createElement('span');
        dot.className = 'anim-tab-dot';
        dot.title = 'Has animation tracks';
        btn.append(dot);
      }
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        if (this.activeSlotId === slot.id && !this.isSequenceMode()) return;
        this.activeSlotId = slot.id;
        this.selectedTrackProp = null;
        this.selectedKeyIdx = -1;
        this.globalPlayhead = 0;
        this.letterPlayhead = 0;
        if (this.state === 'sequence-play') this.state = 'global-play';
        else if (this.state === 'sequence-pause') this.state = 'global-pause';
        this.clampSelection();
        this.recomputeStaggerMetrics();
        this.renderAll();
      });
      this.tabsEl.append(btn);
    }
  }

  private syncToolbarControls(): void {
    const hasStyle = !!this.style;
    const anim = this.getViewAnim();
    const existingProps = new Set(anim.tracks.map((t) => t.property));

    this.addTrackSel.replaceChildren(new Option('+ Add track...', ''));
    const groups = new Map<TextTrackGroup, HTMLOptGroupElement>();
    for (const spec of TEXT_TRACK_DEFS) {
      let grp = groups.get(spec.group);
      if (!grp) {
        grp = document.createElement('optgroup');
        grp.label = spec.group;
        groups.set(spec.group, grp);
        this.addTrackSel.append(grp);
      }
      const used = existingProps.has(spec.property);
      const opt = new Option(used ? `✓ ${spec.label}` : spec.label, spec.property);
      opt.disabled = used;
      grp.append(opt);
    }
    this.addTrackSel.disabled = !hasStyle;

    this.durInput.disabled = !hasStyle;
    this.durInput.value = String(anim.duration);
    this.loopChk.disabled = !hasStyle;
    this.loopChk.checked = anim.loop;
    this.staggerModeSel.disabled = !hasStyle;
    this.staggerModeSel.value = anim.stagger.mode;
    this.staggerFromSel.disabled = !hasStyle;
    this.staggerFromSel.value = anim.stagger.from;
    this.staggerDelayInput.disabled = !hasStyle;
    this.staggerDelayInput.value = String(anim.stagger.delay);
    this.btnClearSlot.disabled = !hasStyle || !this.style?.animations[this.activeSlotId];
  }

  private syncTransportUi(): void {
    const hasStyle = !!this.style;
    const playing = this.isPlaying();
    this.btnPlay.disabled = !hasStyle;
    this.btnPlay.innerHTML = playing ? '&#10074;&#10074; Pause' : '&#9654; Play';
    this.btnPlay.classList.toggle('active', this.state === 'global-play');
    this.btnStop.disabled = !hasStyle || this.state === 'stopped';
    const anySlotTracks = !!this.style && listTextAnimSlots(this.style.animations)
      .some((s) => hasActiveTracks(this.style!.animations[s.id]));
    this.btnPlayAll.disabled = !anySlotTracks;
    this.btnPlayAll.classList.toggle('active', this.isSequenceMode());
    this.letterNoteEl.textContent = this.state === 'letter-scrub'
      ? `1st letter preview · ${this.letterPlayhead.toFixed(2)}s`
      : 'Track bar scrubs 1st letter only';
  }

  /** Renders the Top General Full-Text timeline ticks and span blocks. */
  private renderGlobalRuler(): void {
    this.globalSpansEl.replaceChildren();
    this.globalTicksEl.replaceChildren();

    const maxT = Math.max(0.05, this.currentGlobalMaxTime());

    if (this.isSequenceMode() && this.seqStages.length > 0) {
      for (const st of this.seqStages) {
        const span = document.createElement('div');
        span.className = 'anim-global-span';
        span.style.left = this.timeToLanePercent(st.start, maxT);
        span.style.width = `calc((100% - ${LANE_PAD_PX * 2}px) * ${(st.duration / maxT).toFixed(5)})`;
        const lbl = document.createElement('span');
        lbl.className = 'anim-global-span-lbl';
        lbl.textContent = st.label;
        span.append(lbl);
        this.globalSpansEl.append(span);
      }
    } else {
      const anim = this.getViewAnim();
      const firstDur = Math.min(maxT, anim.duration);
      const mainSpan = document.createElement('div');
      mainSpan.className = 'anim-global-span';
      mainSpan.style.left = `${LANE_PAD_PX}px`;
      mainSpan.style.width = `calc((100% - ${LANE_PAD_PX * 2}px) * ${(firstDur / maxT).toFixed(5)})`;
      const mainLbl = document.createElement('span');
      mainLbl.className = 'anim-global-span-lbl';
      mainLbl.textContent = anim.loop ? 'loop cycle' : '1st letter';
      mainSpan.append(mainLbl);
      this.globalSpansEl.append(mainSpan);

      if (!anim.loop && maxOffsetSignificant(maxT - firstDur)) {
        const tailSpan = document.createElement('div');
        tailSpan.className = 'anim-global-span tail';
        tailSpan.style.left = this.timeToLanePercent(firstDur, maxT);
        tailSpan.style.width = `calc((100% - ${LANE_PAD_PX * 2}px) * ${((maxT - firstDur) / maxT).toFixed(5)})`;
        const tailLbl = document.createElement('span');
        tailLbl.className = 'anim-global-span-lbl';
        tailLbl.textContent = `+stagger (${(maxT - firstDur).toFixed(2)}s)`;
        tailSpan.append(tailLbl);
        this.globalSpansEl.append(tailSpan);
      }
    }

    this.populateTicks(this.globalTicksEl, maxT);
  }

  /** Renders the Bottom 1st-Letter Track Ruler ticks (`[0, anim.duration]`). */
  private renderTrackRuler(): void {
    this.rulerTicksEl.replaceChildren();
    const dur = Math.max(0.05, this.getViewAnim().duration);
    this.populateTicks(this.rulerTicksEl, dur);
  }

  private populateTicks(container: HTMLElement, dur: number): void {
    const candidates = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5, 10];
    const major = candidates.find((c) => dur / c <= 9) ?? 10;
    const minor = major * 0.5;

    for (let t = 0; t <= dur + 1e-6; t += minor) {
      const clamped = Math.min(dur, t);
      const isMajor = Math.abs(Math.round(clamped / major) * major - clamped) < 1e-4 || Math.abs(clamped - dur) < 1e-4;
      const tick = document.createElement('div');
      tick.className = `anim-tick${isMajor ? ' major' : ''}`;
      tick.style.left = this.timeToLanePercent(clamped, dur);
      if (isMajor) {
        const lbl = document.createElement('span');
        lbl.textContent = `${Number(clamped.toFixed(2))}s`;
        tick.append(lbl);
      }
      container.append(tick);
      if (clamped >= dur - 1e-6) break;
    }
  }

  private renderTracksAndLanes(): void {
    this.trackLabelsEl.replaceChildren();
    this.lanesInnerEl.replaceChildren();
    this.liveValueEls.clear();

    if (!this.style) {
      const empty = document.createElement('div');
      empty.className = 'anim-empty';
      empty.textContent = 'Select a text style to edit its animations.';
      this.lanesInnerEl.append(empty);
      return;
    }

    const anim = this.getViewAnim();
    if (anim.tracks.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'anim-empty';
      empty.textContent = `No tracks in ${getSlotSpec(this.activeSlotId).label}. Use "+ Add track..." to animate Size, YPos, Rotation, Color, Dissolve and more.`;
      this.lanesInnerEl.append(empty);
      return;
    }

    const dur = Math.max(0.05, anim.duration);

    for (const track of anim.tracks) {
      const spec = TEXT_TRACK_MAP.get(track.property)!;
      const isTrackSel = track.property === this.selectedTrackProp;

      const row = document.createElement('div');
      row.className = `anim-track-row${isTrackSel ? ' active' : ''}${!track.enabled ? ' off' : ''}`;

      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.checked = track.enabled;
      chk.title = 'Enable / mute track';
      chk.addEventListener('click', (e) => e.stopPropagation());
      chk.addEventListener('change', () => {
        const mut = this.ensureMutAnim();
        const mt = mut?.tracks.find((t) => t.property === track.property);
        if (!mt) return;
        mt.enabled = chk.checked;
        row.classList.toggle('off', !mt.enabled);
        this.onEdited();
        this.renderTabs();
        this.syncTransportUi();
      });

      const name = document.createElement('span');
      name.className = 'anim-track-name';
      name.textContent = spec.label;
      name.title = `${spec.group} · ${spec.label}`;

      const valBadge = document.createElement('span');
      valBadge.className = 'anim-track-val';
      this.liveValueEls.set(track.property, valBadge);

      const btnKey = document.createElement('button');
      btnKey.className = 'dbg-btn mini anim-icon-btn';
      btnKey.textContent = '+';
      btnKey.title = 'Add keyframe at track playhead';
      btnKey.addEventListener('click', (e) => {
        e.stopPropagation();
        const mut = this.ensureMutAnim();
        const mt = mut?.tracks.find((t) => t.property === track.property);
        if (!mt || !mut) return;
        const t = Math.min(mut.duration, Math.max(0, roundTime(this.letterPlayhead)));
        this.insertKeyAt(mt, t);
      });

      const btnDel = document.createElement('button');
      btnDel.className = 'dbg-btn mini anim-icon-btn';
      btnDel.innerHTML = '&times;';
      btnDel.title = 'Remove track';
      btnDel.addEventListener('click', (e) => {
        e.stopPropagation();
        const mut = this.ensureMutAnim();
        if (!mut) return;
        const idx = mut.tracks.findIndex((t) => t.property === track.property);
        if (idx >= 0) mut.tracks.splice(idx, 1);
        if (this.selectedTrackProp === track.property) {
          this.selectedTrackProp = mut.tracks[0]?.property ?? null;
          this.selectedKeyIdx = mut.tracks[0]?.keys.length ? 0 : -1;
        }
        this.onEdited();
        this.renderAll();
      });

      row.append(chk, name, valBadge, btnKey, btnDel);
      row.addEventListener('click', () => {
        this.selectedTrackProp = track.property;
        if (this.selectedKeyIdx < 0 || this.selectedKeyIdx >= track.keys.length) {
          this.selectedKeyIdx = track.keys.length ? 0 : -1;
        }
        this.renderTracksAndLanes();
        this.renderKeyInspector();
      });
      this.trackLabelsEl.append(row);

      const lane = document.createElement('div');
      lane.className = `anim-lane${isTrackSel ? ' active' : ''}${!track.enabled ? ' off' : ''}`;
      lane.title = 'Double-click to insert a keyframe here';

      lane.addEventListener('dblclick', (e) => {
        if ((e.target as HTMLElement).classList.contains('anim-key')) return;
        const mut = this.ensureMutAnim();
        const mt = mut?.tracks.find((t) => t.property === track.property);
        if (!mt || !mut) return;
        const t = this.clientXToTimeOn(this.rulerAreaEl, e.clientX, mut.duration, e.shiftKey);
        this.insertKeyAt(mt, t);
      });

      track.keys.forEach((key, kIdx) => {
        const diamond = document.createElement('div');
        const isKeySel = isTrackSel && kIdx === this.selectedKeyIdx;
        diamond.className = `anim-key${isKeySel ? ' selected' : ''}${key.interp === 'step' ? ' step' : ''}`;
        diamond.style.left = this.timeToLanePercent(key.time, dur);
        if (spec.kind === 'color') {
          diamond.style.setProperty('--key-col', String(key.value));
          diamond.classList.add('color-key');
        }
        diamond.title = `${spec.label} @ ${key.time.toFixed(2)}s = ${key.value}${spec.unit} (${key.interp})`;

        diamond.addEventListener('pointerdown', (e) => {
          if (e.button !== 0) return;
          e.stopPropagation();
          e.preventDefault();
          diamond.setPointerCapture(e.pointerId);

          const wasSelected = this.selectedTrackProp === track.property && this.selectedKeyIdx === kIdx;
          this.selectedTrackProp = track.property;
          this.selectedKeyIdx = kIdx;
          if (!this.isPlaying()) {
            this.focusFirstLetterAt(key.time);
            this.updatePlayheadVisuals();
            this.updateLiveTrackValues();
          }
          if (!wasSelected) {
            this.dockRoot.querySelectorAll('.anim-key.selected').forEach((el) => el.classList.remove('selected'));
            diamond.classList.add('selected');
            this.renderKeyInspector();
          }

          let moved = false;
          const onMove = (ev: PointerEvent) => {
            const mut = this.ensureMutAnim();
            if (!mut) return;
            const newT = this.clientXToTimeOn(this.rulerAreaEl, ev.clientX, mut.duration, ev.shiftKey);
            if (newT === key.time) return;
            moved = true;
            key.time = newT;
            diamond.style.left = this.timeToLanePercent(newT, mut.duration);
            diamond.title = `${spec.label} @ ${key.time.toFixed(2)}s = ${key.value}${spec.unit} (${key.interp})`;
            this.focusFirstLetterAt(newT);
            this.updatePlayheadVisuals();
            this.updateLiveTrackValues();
            const timeBox = this.keyPaneEl.querySelector<HTMLInputElement>('[data-kf="time"]');
            if (timeBox) timeBox.value = String(newT);
            this.onEdited();
          };
          const onUp = () => {
            diamond.removeEventListener('pointermove', onMove);
            diamond.removeEventListener('pointerup', onUp);
            diamond.removeEventListener('pointercancel', onUp);
            if (moved) {
              sortTrackKeys(track);
              this.selectedKeyIdx = track.keys.indexOf(key);
            }
            this.renderTracksAndLanes();
            this.renderKeyInspector();
          };
          diamond.addEventListener('pointermove', onMove);
          diamond.addEventListener('pointerup', onUp);
          diamond.addEventListener('pointercancel', onUp);
        });

        lane.append(diamond);
      });

      this.lanesInnerEl.append(lane);
    }
  }

  private renderKeyInspector(): void {
    this.keyPaneEl.replaceChildren();
    const anim = this.style?.animations[this.activeSlotId];
    const track = anim?.tracks.find((t) => t.property === this.selectedTrackProp);
    const key = track && this.selectedKeyIdx >= 0 ? track.keys[this.selectedKeyIdx] : undefined;

    if (!this.style || !anim || !track || !key) {
      const hint = document.createElement('div');
      hint.className = 'anim-kf-empty';
      hint.textContent = 'Select a keyframe ◆ to edit its time, value and curve. Double-click a track lane to insert a key.';
      this.keyPaneEl.append(hint);
      return;
    }

    const spec = TEXT_TRACK_MAP.get(track.property)!;

    const head = document.createElement('div');
    head.className = 'anim-kf-head';
    const title = document.createElement('span');
    title.className = 'anim-kf-title';
    title.textContent = `${spec.label} · Key #${this.selectedKeyIdx + 1}`;
    const btnDel = document.createElement('button');
    btnDel.className = 'dbg-btn mini';
    btnDel.textContent = 'Delete';
    btnDel.title = 'Delete keyframe (Del)';
    btnDel.addEventListener('click', () => this.deleteSelectedKey());
    head.append(title, btnDel);

    const body = document.createElement('div');
    body.className = 'anim-kf-body';

    const timeRow = document.createElement('div');
    timeRow.className = 'anim-kf-row';
    const timeLbl = document.createElement('span');
    timeLbl.className = 'anim-kf-lbl';
    timeLbl.textContent = 'Time (s)';
    const timeBox = document.createElement('input');
    timeBox.type = 'number';
    timeBox.className = 'dbg-input anim-kf-num';
    timeBox.dataset.kf = 'time';
    timeBox.min = '0';
    timeBox.max = String(anim.duration);
    timeBox.step = '0.01';
    timeBox.value = String(key.time);
    timeBox.addEventListener('change', () => {
      const v = Number(timeBox.value);
      if (!Number.isFinite(v)) {
        timeBox.value = String(key.time);
        return;
      }
      key.time = Math.min(anim.duration, Math.max(0, roundTime(v)));
      sortTrackKeys(track);
      this.selectedKeyIdx = track.keys.indexOf(key);
      if (!this.isPlaying()) this.focusFirstLetterAt(key.time);
      this.onEdited();
      this.renderTracksAndLanes();
      this.renderKeyInspector();
      this.updatePlayheadVisuals();
      this.updateLiveTrackValues();
    });
    timeRow.append(timeLbl, timeBox);
    body.append(timeRow);

    const valRow = document.createElement('div');
    valRow.className = 'anim-kf-row';
    const valLbl = document.createElement('span');
    valLbl.className = 'anim-kf-lbl';
    valLbl.textContent = spec.unit ? `Value (${spec.unit})` : 'Value';

    if (spec.kind === 'color') {
      const pick = document.createElement('input');
      pick.type = 'color';
      pick.value = String(key.value);
      const hexBox = document.createElement('input');
      hexBox.type = 'text';
      hexBox.className = 'dbg-input anim-kf-hex';
      hexBox.value = String(key.value);
      const applyCol = (c: string) => {
        key.value = c.toLowerCase();
        if (!this.isPlaying()) this.focusFirstLetterAt(key.time);
        this.onEdited();
        this.renderTracksAndLanes();
        this.updatePlayheadVisuals();
        this.updateLiveTrackValues();
      };
      pick.addEventListener('input', () => {
        hexBox.value = pick.value;
        applyCol(pick.value);
      });
      hexBox.addEventListener('change', () => {
        if (/^#[0-9a-fA-F]{6}$/.test(hexBox.value.trim())) {
          pick.value = hexBox.value.trim();
          applyCol(hexBox.value.trim());
        } else {
          hexBox.value = String(key.value);
        }
      });
      valRow.append(valLbl, pick, hexBox);
    } else {
      const range = document.createElement('input');
      range.type = 'range';
      range.min = String(spec.min);
      range.max = String(spec.max);
      range.step = String(spec.step);
      range.value = String(key.value);

      const numBox = document.createElement('input');
      numBox.type = 'number';
      numBox.className = 'dbg-input anim-kf-num';
      numBox.step = String(spec.step);
      numBox.value = String(key.value);

      const applyNum = (n: number) => {
        key.value = Math.max(spec.hardMin, Math.round(n * 1000) / 1000);
        if (!this.isPlaying()) this.focusFirstLetterAt(key.time);
        this.onEdited();
        this.updatePlayheadVisuals();
        this.updateLiveTrackValues();
      };
      range.addEventListener('input', () => {
        const n = Number(range.value);
        numBox.value = range.value;
        applyNum(n);
      });
      numBox.addEventListener('input', () => {
        const n = Number(numBox.value);
        if (numBox.value === '' || !Number.isFinite(n)) return;
        applyNum(n);
        range.value = String(key.value);
      });
      numBox.addEventListener('change', () => {
        numBox.value = String(key.value);
      });
      valRow.append(valLbl, range, numBox);
    }
    body.append(valRow);

    const curveRow = document.createElement('div');
    curveRow.className = 'anim-kf-row';
    const curveLbl = document.createElement('span');
    curveLbl.className = 'anim-kf-lbl';
    curveLbl.textContent = 'Curve';
    const interpSel = document.createElement('select');
    interpSel.style.flex = '1';
    interpSel.style.minWidth = '0';
    for (const m of TEXT_INTERP_MODES) interpSel.append(new Option(m.label, m.value));
    interpSel.value = key.interp;

    const curveCanvas = document.createElement('canvas');
    curveCanvas.className = 'anim-curve-preview';
    curveCanvas.width = 48;
    curveCanvas.height = 24;
    this.drawCurvePreview(curveCanvas, key.interp);

    interpSel.addEventListener('change', () => {
      key.interp = interpSel.value as TextInterpMode;
      this.drawCurvePreview(curveCanvas, key.interp);
      this.onEdited();
      this.renderTracksAndLanes();
      this.updateLiveTrackValues();
    });
    curveRow.append(curveLbl, interpSel, curveCanvas);
    body.append(curveRow);

    this.keyPaneEl.append(head, body);
  }

  private drawCurvePreview(canvas: HTMLCanvasElement, mode: TextInterpMode): void {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx.clearRect(0, 0, w, h);
    const padX = 4;
    const padY = 5;
    const plotW = w - padX * 2;
    const plotH = h - padY * 2;

    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, padY);
    ctx.lineTo(w - padX, padY);
    ctx.moveTo(padX, h - padY);
    ctx.lineTo(w - padX, h - padY);
    ctx.stroke();

    ctx.strokeStyle = '#8cb4ff';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const u = i / steps;
      const e = evalTextInterp(mode, u);
      const x = padX + u * plotW;
      const y = h - padY - e * plotH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  private updatePlayheadVisuals(): void {
    const anim = this.getViewAnim();
    const trackDur = Math.max(0.05, anim.duration);
    const globalMax = Math.max(0.05, this.currentGlobalMaxTime());

    // Top General Full-Text playhead
    const clampedGlobal = Math.min(globalMax, Math.max(0, this.globalPlayhead));
    this.globalPlayheadEl.style.left = this.timeToLanePercent(clampedGlobal, globalMax);
    const globalActive = this.state === 'global-play' || this.state === 'global-pause' || this.isSequenceMode();
    this.globalPlayheadEl.classList.toggle('inactive', !globalActive);

    // Bottom 1st-Letter Track playhead
    const clampedLetter = Math.min(trackDur, Math.max(0, this.letterPlayhead));
    this.playheadLineEl.style.left = this.timeToLanePercent(clampedLetter, trackDur);
    this.playheadLineEl.classList.toggle('inactive', this.state === 'stopped');
    this.playheadLineEl.classList.toggle('passive', globalActive);

    if (this.isSequenceMode()) {
      const found = this.findSequenceStageAt(clampedGlobal);
      const label = found ? found.stage.label : 'All';
      this.timeReadoutEl.textContent = `${label} ${clampedGlobal.toFixed(2)}s / ${globalMax.toFixed(2)}s`;
    } else if (this.state === 'stopped') {
      this.timeReadoutEl.textContent = `Rest · ${globalMax.toFixed(2)}s`;
    } else if (this.state === 'letter-scrub') {
      this.timeReadoutEl.textContent = `0.00s / ${globalMax.toFixed(2)}s`;
    } else {
      this.timeReadoutEl.textContent = `${clampedGlobal.toFixed(2)}s / ${globalMax.toFixed(2)}s`;
    }

    this.letterNoteEl.textContent = this.state === 'letter-scrub'
      ? `1st letter · ${clampedLetter.toFixed(2)}s / ${trackDur.toFixed(2)}s`
      : 'Track bar scrubs 1st letter only';
  }

  private updateLiveTrackValues(): void {
    if (!this.style || this.liveValueEls.size === 0) return;
    const anim = this.getViewAnim();
    const localT = Math.min(anim.duration, Math.max(0, this.letterPlayhead));
    for (const track of anim.tracks) {
      const el = this.liveValueEls.get(track.property);
      if (!el) continue;
      const spec = TEXT_TRACK_MAP.get(track.property)!;
      const rest = spec.restValue(this.style);
      if (spec.kind === 'color') {
        const hex = this.state === 'stopped' ? String(rest) : evaluateTrackColorHex(track, localT, String(rest));
        el.textContent = hex;
        el.style.color = hex;
      } else {
        const v = this.state === 'stopped' ? Number(rest) : evaluateTrackNumber(track, localT, Number(rest));
        const formatted = Number.isInteger(spec.step) ? Math.round(v).toString() : v.toFixed(2).replace(/\.?0+$/, '');
        el.textContent = `${formatted}${spec.unit}`;
      }
    }
  }
}

function maxOffsetSignificant(tail: number): boolean {
  return tail > 0.005;
}
