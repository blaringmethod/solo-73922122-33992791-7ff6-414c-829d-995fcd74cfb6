/**
 * 原片播放器 + 进度条 + 小窗预览同步。
 * - rAF 循环刷新时间码与进度条；跨镜头时重算小窗位置。
 * - 小窗位置完全由「当前播放时间所属镜头」的排法 + 原片像素几何算出，
 *   用百分比定位，缩放显示也不偏移。
 * - 可选的手语参考视频会跟随主片播放/暂停/拖动。
 */
import { ProofStore, shotAtTime, type ShotState } from './store';
import {
  pipRectFor,
  cornerLabel,
  type Assignment,
  type SolveConfig,
} from './solver';
import { formatClock, clamp } from './format';

export interface PlayerElements {
  video: HTMLVideoElement;
  playBtn: HTMLButtonElement;
  restartBtn: HTMLButtonElement;
  timeLabel: HTMLElement;
  durationLabel: HTMLElement;
  range: HTMLInputElement;
  ticks: HTMLElement;
  pipBox: HTMLElement;
  pipTag: HTMLElement;
  pipSize: HTMLElement;
  pipPlaceholder: HTMLElement;
  signVideo: HTMLVideoElement;
}

export class PlayerController {
  private store: ProofStore;
  private el: PlayerElements;
  private raf = 0;
  private scrubbing = false;
  private lastShotId: string | null = null;
  private unsubscribe: () => void;

  constructor(store: ProofStore, el: PlayerElements) {
    this.store = store;
    this.el = el;

    el.video.addEventListener('loadedmetadata', this.onLoadedMetadata);
    el.video.addEventListener('play', this.onPlayState);
    el.video.addEventListener('pause', this.onPlayState);
    el.video.addEventListener('ended', this.onPlayState);
    el.playBtn.addEventListener('click', this.togglePlay);
    el.restartBtn.addEventListener('click', this.restart);

    el.range.addEventListener('pointerdown', () => {
      this.scrubbing = true;
    });
    window.addEventListener('pointerup', this.onWindowPointerUp);
    el.range.addEventListener('input', this.onRangeInput);

    el.signVideo.addEventListener('loadeddata', () => {
      el.signVideo.hidden = false;
      el.pipPlaceholder.hidden = true;
    });

    this.unsubscribe = store.subscribe(() => {
      this.renderTicks();
      this.renderPip();
    });

    this.renderTicks();
    this.loop();
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.unsubscribe();
    window.removeEventListener('pointerup', this.onWindowPointerUp);
  }

  get video(): HTMLVideoElement {
    return this.el.video;
  }

  currentShot(): ShotState | null {
    return shotAtTime(this.store.state.shots, this.el.video.currentTime || 0);
  }

  seek(time: number): void {
    const d = this.el.video.duration || this.store.state.duration || 0;
    this.el.video.currentTime = clamp(time, 0, d || time);
    this.renderPip();
  }

  nudge(delta: number): void {
    this.seek((this.el.video.currentTime || 0) + delta);
  }

  togglePlay = (): void => {
    const v = this.el.video;
    if (!v.src) return;
    if (v.paused) {
      void v.play().catch(() => {
        // 浏览器自动播放策略或解码失败时保持暂停
      });
    } else {
      v.pause();
    }
  };

  restart = (): void => {
    this.seek(0);
  };

  loadSign(url: string): void {
    this.el.signVideo.src = url;
    this.el.signVideo.load();
  }

  clearSign(): void {
    this.el.signVideo.removeAttribute('src');
    this.el.signVideo.load();
    this.el.signVideo.hidden = true;
    this.el.pipPlaceholder.hidden = false;
  }

  private onLoadedMetadata = (): void => {
    const d = this.el.video.duration;
    if (Number.isFinite(d) && d > 0) {
      this.el.range.max = String(d);
      this.el.durationLabel.textContent = formatClock(d);
    }
    this.renderTicks();
  };

  private onPlayState = (): void => {
    const playing = !this.el.video.paused;
    this.el.playBtn.textContent = playing ? '⏸' : '▶';
    this.el.playBtn.setAttribute('aria-label', playing ? '暂停' : '播放');
    if (playing) {
      if (this.el.signVideo.src) void this.el.signVideo.play().catch(() => {});
    } else {
      this.el.signVideo.pause();
    }
  };

  private onWindowPointerUp = (): void => {
    this.scrubbing = false;
  };

  private onRangeInput = (): void => {
    const t = Number.parseFloat(this.el.range.value);
    if (Number.isFinite(t)) this.el.video.currentTime = t;
    this.renderPip();
  };

  /** 渲染镜头切点刻度（每个镜头入点一个标记） */
  renderTicks(): void {
    const { shots, duration } = this.store.state;
    const total = duration || this.el.video.duration || 0;
    this.el.ticks.innerHTML = '';
    if (total <= 0) return;
    shots.forEach((s, i) => {
      if (i === 0) return;
      const tick = document.createElement('span');
      tick.className = 'timeline-tick';
      tick.style.left = `${clamp((s.start / total) * 100, 0, 100)}%`;
      tick.title = `镜头 ${i + 1} 入点 ${formatClock(s.start)}`;
      this.el.ticks.appendChild(tick);
    });
  }

  private loop = (): void => {
    const v = this.el.video;
    const t = v.currentTime || 0;
    this.el.timeLabel.textContent = formatClock(t);
    if (!this.scrubbing) this.el.range.value = String(t);

    const shot = shotAtTime(this.store.state.shots, t);
    const shotId = shot?.id ?? null;
    if (shotId !== this.lastShotId) {
      this.lastShotId = shotId;
      this.renderPip();
    }

    // 可选手语参考视频的轻量同步
    const sign = this.el.signVideo;
    if (sign.src && sign.readyState >= 2 && !v.paused) {
      if (Math.abs(sign.currentTime - t) > 0.35) {
        sign.currentTime = clamp(t, 0, sign.duration || t);
      }
    }

    this.raf = requestAnimationFrame(this.loop);
  };

  /** 按当前镜头的排法摆放小窗；无解或无排法时撤下预览框 */
  renderPip(): void {
    const s = this.store.state;
    const box = this.el.pipBox;
    if (!s.hasVideo || !s.plan) {
      box.hidden = true;
      return;
    }
    const shot = shotAtTime(s.shots, this.el.video.currentTime || 0);
    if (!shot) {
      box.hidden = true;
      return;
    }
    const idx = s.shots.findIndex((x) => x.id === shot.id);
    const assignment: Assignment | undefined = s.plan.assignments[idx];
    if (!assignment || s.frameWidth <= 0 || s.frameHeight <= 0) {
      box.hidden = true;
      return;
    }

    const cfg: SolveConfig = {
      frameWidth: s.frameWidth,
      frameHeight: s.frameHeight,
      tiers: s.tiers,
      maxAdjustments: s.maxAdjustments,
      edgeMargin: s.edgeMargin,
      clearance: s.clearance,
    };
    const r = pipRectFor(assignment, cfg);
    box.hidden = false;
    box.style.left = `${(r.x / s.frameWidth) * 100}%`;
    box.style.top = `${(r.y / s.frameHeight) * 100}%`;
    box.style.width = `${(r.w / s.frameWidth) * 100}%`;
    box.style.height = `${(r.h / s.frameHeight) * 100}%`;
    box.dataset.corner = assignment.corner;
    box.dataset.tier = String(assignment.tier);

    this.el.pipTag.textContent = `手语小窗 · 镜头 ${idx + 1} · ${cornerLabel(assignment.corner)} · 档${assignment.tier + 1}`;
    const tier = s.tiers[assignment.tier];
    this.el.pipSize.textContent = `${Math.round(tier.width)}×${Math.round(tier.height)} px（原片）`;
  }
}
