// Animations dock UI (bottom-center dock, F4) for the Text editor (texts.html).
//
// Features:
//   - Dynamic slot tabs (Intro, Idle, Outro + any custom slots on the style) with active-tracks indicator
//   - Transport controls: Play / Pause (Space), Stop (returns stage to static style), Loop preview, Play All sequence
//   - Animation settings: + Add Track (all 26 text properties), Duration, Loop, Letter Offset (Order vs X, Start/Center/End, Delay)
//   - Synchronized Dope Sheet: track list with live evaluated values, interactive scrubbing Time Ruler, draggable keyframe diamonds
//   - Dedicated Keyframe Inspector column: Time, Value (slider+number or color+hex), Interpolation mode + live curve canvas

import {
  boundedLoopDuration,
  computeGlyphStaggerOffsets,
  createSeededTrack,
  defaultTextAnimation,
  evalTextInterp,
  evaluateTrackColorHex,
  evaluateTrackNumber,
  getSlotSpec,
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
import type { TextStyleDef } from './textStyles';
import { isTextEditing } from './undoHistory';

export type AnimPreviewMode = 'stopped' | 'playing' | 'paused' | 'sequence';

interface SequenceStage {
  slotId: string;
  anim: TextAnimationDef;
  duration: number;
  cycles: number;
}

const LANE_PAD_PX = 12;

export class TextAnimationEditor {
  private style: TextStyleDef | null = null;
  private activeSlotId = 'intro';
  private mode: AnimPreviewMode = 'stopped';
  private playhead = 0;
  private loopPreview = true;
  private selectedTrackProp: TextTrackProperty | null = null;
  private selectedKeyIdx = -1;

  // Play All sequence state
  private seqStages: SequenceStage[] = [];
  private seqIdx = 0;
  private seqTime = 0;

  // Latest shaped text metrics from the stage (used for exact stagger tail duration)
  private lastMaxOffset = 0;
  private lastFontPx = 64;
  private lastShaped: ShapedText | null = null;

  // Header & toolbar DOM
  private readonly tabsEl: HTMLElement;
  private readonly btnPlay: HTMLButtonElement;
  private readonly btnStop: HTMLButtonElement;
  private readonly btnLoopPreview: HTMLButtonElement;
  private readonly btnPlayAll: HTMLButtonElement;
  private readonly timeReadoutEl: HTMLElement;

  // Body DOM
  private readonly addTrackSel: HTMLSelectElement;
  private readonly durInput: HTMLInputElement;
  private readonly loopChk: HTMLInputElement;
  private readonly staggerModeSel: HTMLSelectElement;
  private readonly staggerFromSel: HTMLSelectElement;
  private readonly staggerDelayInput: HTMLInputElement;
  private readonly totalHintEl: HTMLElement;
  private readonly btnClearSlot: HTMLButtonElement;

  private readonly trackLabelsEl: HTMLElement;
  private readonly rulerTicksEl: HTMLElement;
  private readonly rulerAreaEl: HTMLElement;
  private readonly lanesScrollEl: HTMLElement;
  private readonly lanesInnerEl: HTMLElement;
  private readonly playheadLineEl: HTMLElement;
  private readonly keyPaneEl: HTMLElement;

  // Live value badges per track property (updated every frame without rebuilding DOM)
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
      <div class="anim-transport">
        <button class="dbg-btn mini" data-act="play" title="Play / Pause active animation (Space)">&#9654; Play</button>
        <button class="dbg-btn mini" data-act="stop" title="Stop preview and show static base style">&#9632; Stop</button>
        <button class="dbg-btn mini active" data-act="loop-preview" title="Repeat playback while previewing">Loop</button>
        <button class="dbg-btn mini" data-act="play-all" title="Play full sequence (Intro → Idle → Outro)">Play All</button>
        <span class="anim-time">0.00s</span>
      </div>`;
    header.insertBefore(headerControls, collapseBtn);

    this.tabsEl = headerControls.querySelector('.anim-tabs')!;
    this.btnPlay = headerControls.querySelector('[data-act="play"]')!;
    this.btnStop = headerControls.querySelector('[data-act="stop"]')!;
    this.btnLoopPreview = headerControls.querySelector('[data-act="loop-preview"]')!;
    this.btnPlayAll = headerControls.querySelector('[data-act="play-all"]')!;
    this.timeReadoutEl = headerControls.querySelector('.anim-time')!;

    for (const b of [this.btnPlay, this.btnStop, this.btnLoopPreview, this.btnPlayAll]) {
      b.addEventListener('mousedown', (e) => e.preventDefault());
    }

    const body = dockRoot.querySelector<HTMLElement>('.dock-body')!;
    body.innerHTML = `
      <div class="anim-toolbar">
        <select class="anim-add-track" title="Add an animatable property track"></select>
        <label class="anim-ctl" title="Track timeline duration for a single letter">
          <span>Duration</span>
          <input type="number" class="dbg-input anim-num" data-ctl="duration" min="0.05" step="0.05" />
          <span class="anim-unit">s</span>
        </label>
        <label class="chk anim-ctl" title="Continuously wrap each letter's timeline (typical for Idle)">
          <input type="checkbox" data-ctl="loop" />
          <span>Loop clip</span>
        </label>
        <span class="anim-sep"></span>
        <label class="anim-ctl" title="How each letter's start offset is calculated">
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
        <span class="anim-total-hint"></span>
        <button class="dbg-btn mini anim-clear-btn" title="Remove all tracks and reset this animation slot">Reset slot</button>
      </div>
      <div class="anim-workspace">
        <div class="anim-left">
          <div class="anim-left-head">
            <span>Tracks</span>
            <button class="dbg-btn mini" data-act="key-playhead" title="Insert keyframe at current playhead on selected track">+ Key</button>
          </div>
          <div class="anim-track-labels"></div>
        </div>
        <div class="anim-center">
          <div class="anim-ruler" title="Click or drag to scrub playhead (Shift snaps 0.05s)">
            <div class="anim-ruler-ticks"></div>
          </div>
          <div class="anim-lanes-scroll">
            <div class="anim-lanes-inner"></div>
          </div>
          <div class="anim-playhead"><div class="anim-playhead-cap"></div></div>
        </div>
        <div class="anim-key-pane"></div>
      </div>`;

    this.addTrackSel = body.querySelector('.anim-add-track')!;
    this.durInput = body.querySelector('[data-ctl="duration"]')!;
    this.loopChk = body.querySelector('[data-ctl="loop"]')!;
    this.staggerModeSel = body.querySelector('[data-ctl="stagger-mode"]')!;
    this.staggerFromSel = body.querySelector('[data-ctl="stagger-from"]')!;
    this.staggerDelayInput = body.querySelector('[data-ctl="stagger-delay"]')!;
    this.totalHintEl = body.querySelector('.anim-total-hint')!;
    this.btnClearSlot = body.querySelector('.anim-clear-btn')!;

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
      if (this.mode === 'sequence') this.stop();
    }
    this.clampSelection();
    this.renderAll();
  }

  stop(): void {
    this.mode = 'stopped';
    this.playhead = 0;
    this.syncTransportUi();
    this.updatePlayheadVisual();
    this.updateLiveTrackValues();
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

    // Transport
    this.btnPlay.addEventListener('click', () => this.togglePlay());
    this.btnStop.addEventListener('click', () => this.stop());
    this.btnLoopPreview.addEventListener('click', () => {
      this.loopPreview = !this.loopPreview;
      this.btnLoopPreview.classList.toggle('active', this.loopPreview);
    });
    this.btnPlayAll.addEventListener('click', () => this.startSequence());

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
      if (this.mode === 'stopped') {
        this.mode = 'paused';
        this.playhead = 0;
      }
      this.onEdited();
      this.renderAll();
    });

    // + Key at playhead button
    this.dockRoot.querySelector('[data-act="key-playhead"]')?.addEventListener('click', () => {
      const anim = this.ensureMutAnim();
      if (!anim || anim.tracks.length === 0 || !this.style) return;
      const track = anim.tracks.find((t) => t.property === this.selectedTrackProp) ?? anim.tracks[0];
      const t = Math.min(anim.duration, Math.max(0, roundTime(this.playhead)));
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
      this.playhead = Math.min(this.playhead, this.currentTotalDuration(anim));
      this.onEdited();
      this.renderAll();
    });

    // Loop clip
    this.loopChk.addEventListener('change', () => {
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.loop = this.loopChk.checked;
      this.onEdited();
      this.syncTotalHint();
      this.renderRuler();
    });

    // Stagger controls
    this.staggerModeSel.addEventListener('change', () => {
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.stagger.mode = this.staggerModeSel.value as TextStaggerMode;
      this.onEdited();
      this.recomputeStaggerMetrics();
      this.syncTotalHint();
    });
    this.staggerFromSel.addEventListener('change', () => {
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.stagger.from = this.staggerFromSel.value as TextStaggerFrom;
      this.onEdited();
      this.recomputeStaggerMetrics();
      this.syncTotalHint();
    });
    this.staggerDelayInput.addEventListener('input', () => {
      const v = Number(this.staggerDelayInput.value);
      if (this.staggerDelayInput.value === '' || !Number.isFinite(v)) return;
      const anim = this.ensureMutAnim();
      if (!anim) return;
      anim.stagger.delay = Math.max(0, roundTime(v));
      this.onEdited();
      this.recomputeStaggerMetrics();
      this.syncTotalHint();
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
      if (this.mode !== 'stopped') this.stop();
      this.onEdited();
      this.renderAll();
    });

    // Interactive ruler scrubbing
    this.rulerAreaEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || !this.style) return;
      e.preventDefault();
      this.rulerAreaEl.setPointerCapture(e.pointerId);
      const scrub = (ev: PointerEvent) => {
        const anim = this.getViewAnim();
        const t = this.clientXToTrackTime(ev.clientX, anim.duration, ev.shiftKey);
        this.mode = 'paused';
        this.playhead = t;
        this.syncTransportUi();
        this.updatePlayheadVisual();
        this.updateLiveTrackValues();
      };
      scrub(e);
      const onUp = () => {
        this.rulerAreaEl.removeEventListener('pointermove', scrub);
        this.rulerAreaEl.removeEventListener('pointerup', onUp);
        this.rulerAreaEl.removeEventListener('pointercancel', onUp);
      };
      this.rulerAreaEl.addEventListener('pointermove', scrub);
      this.rulerAreaEl.addEventListener('pointerup', onUp);
      this.rulerAreaEl.addEventListener('pointercancel', onUp);
    });

    // Global keyboard shortcuts: Space toggles Play/Pause, Delete removes selected keyframe
    window.addEventListener('keydown', (e) => {
      if (this.dockRoot.classList.contains('collapsed') || !this.style) return;
      if (isTextEditing(e.target)) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey && tag !== 'BUTTON' && tag !== 'SELECT') {
        if (hasActiveTracks(this.getViewAnim()) || this.mode !== 'stopped') {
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
      this.renderRuler();
      this.updatePlayheadVisual();
    });
  }

  private clientXToTrackTime(clientX: number, duration: number, snap50ms: boolean): number {
    const rect = this.rulerAreaEl.getBoundingClientRect();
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
    if (this.mode === 'playing' || this.mode === 'sequence') {
      this.mode = 'paused';
    } else {
      const anim = this.getViewAnim();
      const total = this.currentTotalDuration(anim);
      if (this.playhead >= total - 1e-4) this.playhead = 0;
      this.mode = 'playing';
    }
    this.syncTransportUi();
  }

  private startSequence(): void {
    if (!this.style) return;
    const slots = listTextAnimSlots(this.style.animations);
    const stages: SequenceStage[] = [];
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
      stages.push({ slotId: s.id, anim, duration: dur, cycles });
    }
    if (stages.length === 0) return;
    this.seqStages = stages;
    this.seqIdx = 0;
    this.seqTime = 0;
    this.activeSlotId = stages[0].slotId;
    this.playhead = 0;
    this.mode = 'sequence';
    this.renderAll();
  }

  private currentTotalDuration(anim: TextAnimationDef): number {
    return totalAnimationDuration(anim, this.lastMaxOffset);
  }

  private recomputeStaggerMetrics(): void {
    if (!this.lastShaped) {
      this.lastMaxOffset = 0;
      return;
    }
    const anim = this.getViewAnim();
    this.lastMaxOffset = computeGlyphStaggerOffsets(this.lastShaped, this.lastFontPx, anim.stagger).maxOffset;
  }

  /**
   * Advances playback by `dt` seconds and pushes glyphs into `renderer` (either animated when playing / scrubbing
   * or returning `false` when Stopped so the caller renders the static base style).
   */
  tickAndPush(dt: number, renderer: TextRenderer, style: TextStyleDef, shaped: ShapedText): boolean {
    this.lastShaped = shaped;
    this.lastFontPx = renderer.layout.fontPx;

    if (this.mode === 'sequence') {
      if (this.seqStages.length === 0) {
        this.stop();
        return false;
      }
      this.seqTime += dt;
      let stage = this.seqStages[this.seqIdx];
      while (this.seqTime >= stage.duration) {
        this.seqTime -= stage.duration;
        this.seqIdx++;
        if (this.seqIdx >= this.seqStages.length) {
          if (this.loopPreview) {
            this.seqIdx = 0;
          } else {
            this.seqIdx = this.seqStages.length - 1;
            this.seqTime = this.seqStages[this.seqIdx].duration;
            this.mode = 'paused';
            break;
          }
        }
        stage = this.seqStages[this.seqIdx];
        if (this.activeSlotId !== stage.slotId) {
          this.activeSlotId = stage.slotId;
          this.selectedTrackProp = null;
          this.selectedKeyIdx = -1;
          this.renderAll();
        }
      }
      this.playhead = this.seqTime;
      this.lastMaxOffset = computeGlyphStaggerOffsets(shaped, renderer.layout.fontPx, stage.anim.stagger).maxOffset;
      this.updatePlayheadVisual();
      this.updateLiveTrackValues();
      if (stage.anim.loop) {
        pushBoundedLoopText(renderer, style, shaped, stage.anim, this.playhead, stage.cycles);
      } else {
        pushAnimatedText(renderer, style, shaped, stage.anim, this.playhead);
      }
      return true;
    }

    const anim = this.getViewAnim();
    const { maxOffset } = computeGlyphStaggerOffsets(shaped, renderer.layout.fontPx, anim.stagger);
    if (Math.abs(maxOffset - this.lastMaxOffset) > 1e-4) {
      this.lastMaxOffset = maxOffset;
      this.syncTotalHint();
    }

    if (this.mode === 'stopped') {
      this.updateLiveTrackValues();
      return false;
    }

    const total = totalAnimationDuration(anim, maxOffset);
    if (this.mode === 'playing') {
      this.playhead += dt;
      if (anim.loop) {
        this.playhead = this.playhead % Math.max(0.05, anim.duration);
      } else if (this.playhead >= total) {
        if (this.loopPreview) {
          this.playhead = this.playhead % Math.max(0.05, total);
        } else {
          this.playhead = total;
          this.mode = 'paused';
          this.syncTransportUi();
        }
      }
    }

    this.updatePlayheadVisual();
    this.updateLiveTrackValues();

    if (!hasActiveTracks(anim)) {
      return false;
    }
    pushAnimatedText(renderer, style, shaped, anim, this.playhead);
    return true;
  }

  // ---------- Keyframe & Track Mutations ----------

  private insertKeyAt(track: TextTrackDef, time: number): void {
    if (!this.style) return;
    const spec = TEXT_TRACK_MAP.get(track.property)!;
    const rest = spec.restValue(this.style);
    const val = spec.kind === 'color'
      ? evaluateTrackColorHex(track, time, String(rest))
      : Math.round(evaluateTrackNumber(track, time, Number(rest)) * 1000) / 1000;

    // Replace if a key already sits within 5ms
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
    if (this.mode === 'stopped') this.mode = 'paused';
    this.playhead = time;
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
    this.renderRuler();
    this.renderTracksAndLanes();
    this.renderKeyInspector();
    this.updatePlayheadVisual();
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
        if (this.activeSlotId === slot.id) return;
        this.activeSlotId = slot.id;
        this.selectedTrackProp = null;
        this.selectedKeyIdx = -1;
        this.playhead = 0;
        if (this.mode === 'sequence') this.mode = 'playing';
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

    // Rebuild + Add track options grouped by category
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
    this.syncTotalHint();
  }

  private syncTotalHint(): void {
    const anim = this.getViewAnim();
    if (!anim.loop && this.lastMaxOffset > 0.005) {
      const total = totalAnimationDuration(anim, this.lastMaxOffset);
      this.totalHintEl.textContent = `total ${total.toFixed(2)}s`;
    } else {
      this.totalHintEl.textContent = '';
    }
  }

  private syncTransportUi(): void {
    const hasStyle = !!this.style;
    const playing = this.mode === 'playing' || this.mode === 'sequence';
    this.btnPlay.disabled = !hasStyle;
    this.btnPlay.innerHTML = playing ? '&#10074;&#10074; Pause' : '&#9654; Play';
    this.btnPlay.classList.toggle('active', this.mode === 'playing');
    this.btnStop.disabled = !hasStyle || this.mode === 'stopped';
    const anySlotTracks = !!this.style && listTextAnimSlots(this.style.animations)
      .some((s) => hasActiveTracks(this.style!.animations[s.id]));
    this.btnPlayAll.disabled = !anySlotTracks;
    this.btnPlayAll.classList.toggle('active', this.mode === 'sequence');
  }

  private renderRuler(): void {
    this.rulerTicksEl.replaceChildren();
    const dur = Math.max(0.05, this.getViewAnim().duration);
    // Pick clean major tick step targeting ~5-10 labels
    const candidates = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5];
    const major = candidates.find((c) => dur / c <= 10) ?? 5;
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
      this.rulerTicksEl.append(tick);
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

      // Left row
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
      btnKey.title = 'Add keyframe at current playhead';
      btnKey.addEventListener('click', (e) => {
        e.stopPropagation();
        const mut = this.ensureMutAnim();
        const mt = mut?.tracks.find((t) => t.property === track.property);
        if (!mt || !mut) return;
        const t = Math.min(mut.duration, Math.max(0, roundTime(this.playhead)));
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

      // Timeline lane
      const lane = document.createElement('div');
      lane.className = `anim-lane${isTrackSel ? ' active' : ''}${!track.enabled ? ' off' : ''}`;
      lane.title = 'Double-click to insert a keyframe here';

      lane.addEventListener('dblclick', (e) => {
        if ((e.target as HTMLElement).classList.contains('anim-key')) return;
        const mut = this.ensureMutAnim();
        const mt = mut?.tracks.find((t) => t.property === track.property);
        if (!mt || !mut) return;
        const t = this.clientXToTrackTime(e.clientX, mut.duration, e.shiftKey);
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
          if (this.mode !== 'playing' && this.mode !== 'sequence') {
            this.mode = 'paused';
            this.playhead = key.time;
            this.syncTransportUi();
            this.updatePlayheadVisual();
            this.updateLiveTrackValues();
          }
          if (!wasSelected) {
            // Update selection highlight classes in place so pointer capture stays intact
            this.dockRoot.querySelectorAll('.anim-key.selected').forEach((el) => el.classList.remove('selected'));
            diamond.classList.add('selected');
            this.renderKeyInspector();
          }

          let moved = false;
          const onMove = (ev: PointerEvent) => {
            const mut = this.ensureMutAnim();
            if (!mut) return;
            const newT = this.clientXToTrackTime(ev.clientX, mut.duration, ev.shiftKey);
            if (newT === key.time) return;
            moved = true;
            key.time = newT;
            diamond.style.left = this.timeToLanePercent(newT, mut.duration);
            diamond.title = `${spec.label} @ ${key.time.toFixed(2)}s = ${key.value}${spec.unit} (${key.interp})`;
            this.mode = 'paused';
            this.playhead = newT;
            this.updatePlayheadVisual();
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

    // Time row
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
      if (this.mode !== 'playing' && this.mode !== 'sequence') {
        this.mode = 'paused';
        this.playhead = key.time;
      }
      this.onEdited();
      this.renderTracksAndLanes();
      this.renderKeyInspector();
      this.updatePlayheadVisual();
      this.updateLiveTrackValues();
    });
    timeRow.append(timeLbl, timeBox);
    body.append(timeRow);

    // Value row (numeric slider+box OR color picker+hex)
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
        if (this.mode !== 'playing' && this.mode !== 'sequence') {
          this.mode = 'paused';
          this.playhead = key.time;
        }
        this.onEdited();
        this.renderTracksAndLanes();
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
        if (this.mode !== 'playing' && this.mode !== 'sequence') {
          this.mode = 'paused';
          this.playhead = key.time;
        }
        this.onEdited();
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

    // Interpolation curve row + mini curve canvas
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

    // Baseline guides at y=0 and y=1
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

  private updatePlayheadVisual(): void {
    const anim = this.getViewAnim();
    const dur = Math.max(0.05, anim.duration);
    const total = this.currentTotalDuration(anim);
    const clampedTrackT = Math.min(dur, Math.max(0, this.playhead));
    this.playheadLineEl.style.left = this.timeToLanePercent(clampedTrackT, dur);
    this.playheadLineEl.classList.toggle('inactive', this.mode === 'stopped');
    this.playheadLineEl.classList.toggle('in-tail', this.playhead > dur + 1e-3);

    if (this.mode === 'sequence' && this.seqStages[this.seqIdx]) {
      const st = this.seqStages[this.seqIdx];
      this.timeReadoutEl.textContent = `${getSlotSpec(st.slotId).label} ${this.playhead.toFixed(2)}s`;
    } else if (this.mode === 'stopped') {
      this.timeReadoutEl.textContent = `Rest · ${dur.toFixed(2)}s`;
    } else {
      this.timeReadoutEl.textContent = `${this.playhead.toFixed(2)}s / ${total.toFixed(2)}s`;
    }
  }

  private updateLiveTrackValues(): void {
    if (!this.style || this.liveValueEls.size === 0) return;
    const anim = this.getViewAnim();
    const localT = Math.min(anim.duration, Math.max(0, this.playhead));
    for (const track of anim.tracks) {
      const el = this.liveValueEls.get(track.property);
      if (!el) continue;
      const spec = TEXT_TRACK_MAP.get(track.property)!;
      const rest = spec.restValue(this.style);
      if (spec.kind === 'color') {
        const hex = this.mode === 'stopped' ? String(rest) : evaluateTrackColorHex(track, localT, String(rest));
        el.textContent = hex;
        el.style.color = hex;
      } else {
        const v = this.mode === 'stopped' ? Number(rest) : evaluateTrackNumber(track, localT, Number(rest));
        const formatted = Number.isInteger(spec.step) ? Math.round(v).toString() : v.toFixed(2).replace(/\.?0+$/, '');
        el.textContent = `${formatted}${spec.unit}`;
      }
    }
  }
}
