/**
 * 原片上的保留区编辑层（Canvas）。
 * 坐标全程在「原片像素」与「CSS 显示像素」之间换算，与视频实际渲染尺寸无关。
 * 支持：空白处拖出新保留框、拖动已有框、拖四个角手柄缩放。
 * 手势结束时才提交给 store（拖动过程中只画草稿，不触发重排）。
 */
import type { ProofStore } from './store';
import type { Rect } from './solver';

type DragMode = 'new' | 'move' | 'resize';
type HandleId = 'nw' | 'ne' | 'sw' | 'se';

interface DragState {
  mode: DragMode;
  pointerId: number;
  startSource: { x: number; y: number };
  origin: Rect;
  handle?: HandleId;
  draft?: Rect;
}

const HANDLE_CSS = 9; // 手柄显示边长（CSS px）
const HIT_TOL_CSS = 11; // 手柄命中半径（CSS px）
const MIN_RECT_PX = 2; // 提交的最小原片尺寸

export class PreserveOverlay {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private store: ProofStore;
  private ro: ResizeObserver;
  private drag: DragState | null = null;
  private hoverHandle: HandleId | null = null;
  private hoverBody = false;
  private unsubscribe: () => void;

  constructor(canvas: HTMLCanvasElement, store: ProofStore) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.store = store;

    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(canvas);
    this.resize();

    canvas.addEventListener('pointerdown', this.onPointerDown);
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerup', this.onPointerUp);
    canvas.addEventListener('pointercancel', this.onPointerCancel);
    canvas.addEventListener('pointerleave', this.onPointerLeave);

    this.unsubscribe = store.subscribe(() => this.draw());
    this.draw();
  }

  destroy(): void {
    this.ro.disconnect();
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.unsubscribe();
  }

  /** 让画布位图尺寸匹配 CSS 尺寸 × DPR */
  private resize(): void {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (w === 0 || h === 0) return;
    const bw = Math.round(w * dpr);
    const bh = Math.round(h * dpr);
    if (this.canvas.width !== bw || this.canvas.height !== bh) {
      this.canvas.width = bw;
      this.canvas.height = bh;
    }
    this.draw();
  }

  private toSource(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    const W = this.store.state.frameWidth || rect.width;
    const H = this.store.state.frameHeight || rect.height;
    return {
      x: ((clientX - rect.left) / rect.width) * W,
      y: ((clientY - rect.top) / rect.height) * H,
    };
  }

  private toDisplayRect(r: Rect): { x: number; y: number; w: number; h: number } {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const W = this.store.state.frameWidth || 1;
    const H = this.store.state.frameHeight || 1;
    return { x: (r.x / W) * cw, y: (r.y / H) * ch, w: (r.w / W) * cw, h: (r.h / H) * ch };
  }

  private activeRect(): { id: string; rect: Rect; index: number } | null {
    const s = this.store.state;
    if (!s.hasVideo || !s.activeShotId) return null;
    const i = s.shots.findIndex((sh) => sh.id === s.activeShotId);
    if (i < 0) return null;
    return { id: s.shots[i].id, rect: s.shots[i].preserve, index: i };
  }

  /** 命中角手柄（源像素坐标） */
  private hitHandle(p: { x: number; y: number }, r: Rect): HandleId | null {
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const W = this.store.state.frameWidth || 1;
    const H = this.store.state.frameHeight || 1;
    const tolX = (HIT_TOL_CSS / cw) * W;
    const tolY = (HIT_TOL_CSS / ch) * H;
    const corners: [HandleId, number, number][] = [
      ['nw', r.x, r.y],
      ['ne', r.x + r.w, r.y],
      ['sw', r.x, r.y + r.h],
      ['se', r.x + r.w, r.y + r.h],
    ];
    for (const [id, cx, cy] of corners) {
      if (Math.abs(p.x - cx) <= tolX && Math.abs(p.y - cy) <= tolY) return id;
    }
    return null;
  }

  private insideRect(p: { x: number; y: number }, r: Rect): boolean {
    return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
  }

  private onPointerDown = (e: PointerEvent): void => {
    const target = this.activeRect();
    if (!target) return;
    e.preventDefault();
    this.canvas.setPointerCapture(e.pointerId);
    const p = this.toSource(e.clientX, e.clientY);
    const handle = this.hitHandle(p, target.rect);
    if (handle) {
      this.drag = { mode: 'resize', pointerId: e.pointerId, startSource: p, origin: { ...target.rect }, handle };
    } else if (this.insideRect(p, target.rect)) {
      this.drag = { mode: 'move', pointerId: e.pointerId, startSource: p, origin: { ...target.rect } };
    } else {
      this.drag = {
        mode: 'new',
        pointerId: e.pointerId,
        startSource: p,
        origin: { x: p.x, y: p.y, w: 0, h: 0 },
        draft: { x: p.x, y: p.y, w: 0, h: 0 },
      };
    }
    this.draw();
  };

  private onPointerMove = (e: PointerEvent): void => {
    const p = this.toSource(e.clientX, e.clientY);
    const target = this.activeRect();

    if (!this.drag) {
      // 悬停光标反馈
      if (target) {
        const h = this.hitHandle(p, target.rect);
        this.hoverHandle = h;
        this.hoverBody = !h && this.insideRect(p, target.rect);
        this.canvas.style.cursor = h ? this.cursorFor(h) : this.hoverBody ? 'move' : 'crosshair';
      }
      return;
    }

    const d = this.drag;
    const W = this.store.state.frameWidth;
    const H = this.store.state.frameHeight;

    if (d.mode === 'new') {
      const x = Math.min(d.startSource.x, p.x);
      const y = Math.min(d.startSource.y, p.y);
      const w = Math.abs(p.x - d.startSource.x);
      const h = Math.abs(p.y - d.startSource.y);
      d.draft = {
        x: Math.max(0, Math.min(x, W - w)),
        y: Math.max(0, Math.min(y, H - h)),
        w: Math.min(w, W),
        h: Math.min(h, H),
      };
    } else if (d.mode === 'move') {
      const dx = p.x - d.startSource.x;
      const dy = p.y - d.startSource.y;
      d.draft = {
        ...d.origin,
        x: Math.max(0, Math.min(d.origin.x + dx, W - d.origin.w)),
        y: Math.max(0, Math.min(d.origin.y + dy, H - d.origin.h)),
      };
    } else if (d.mode === 'resize' && d.handle) {
      d.draft = this.resizedRect(d.origin, d.handle, p, W, H);
    }
    this.draw();
  };

  private resizedRect(origin: Rect, handle: HandleId, p: { x: number; y: number }, W: number, H: number): Rect {
    let left = origin.x;
    let top = origin.y;
    let right = origin.x + origin.w;
    let bottom = origin.y + origin.h;
    if (handle.includes('w')) left = Math.max(0, Math.min(p.x, right - MIN_RECT_PX));
    if (handle.includes('e')) right = Math.min(W, Math.max(p.x, left + MIN_RECT_PX));
    if (handle.includes('n')) top = Math.max(0, Math.min(p.y, bottom - MIN_RECT_PX));
    if (handle.includes('s')) bottom = Math.min(H, Math.max(p.y, top + MIN_RECT_PX));
    return { x: left, y: top, w: right - left, h: bottom - top };
  }

  private onPointerUp = (e: PointerEvent): void => {
    const d = this.drag;
    this.drag = null;
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch {
      /* 指针捕获可能已释放 */
    }
    if (!d) return;
    const target = this.activeRect();
    const rect = d.draft ?? d.origin;
    if (target && rect.w >= MIN_RECT_PX && rect.h >= MIN_RECT_PX) {
      this.store.setPreserveRect(target.id, rect);
    }
    this.draw();
  };

  private onPointerCancel = (): void => {
    this.drag = null;
    this.draw();
  };

  private onPointerLeave = (): void => {
    if (!this.drag) {
      this.hoverHandle = null;
      this.hoverBody = false;
      this.draw();
    }
  };

  private cursorFor(h: HandleId): string {
    switch (h) {
      case 'nw':
      case 'se':
        return 'nwse-resize';
      case 'ne':
      case 'sw':
        return 'nesw-resize';
    }
  }

  /** 重绘保留区（含草稿与手柄） */
  draw(): void {
    const ctx = this.ctx;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    ctx.clearRect(0, 0, cw, ch);

    const target = this.activeRect();
    if (!target) return;

    const shown = this.drag?.draft ?? target.rect;
    const dr = this.toDisplayRect(shown);

    // 保留区填充 + 虚线边框
    ctx.save();
    ctx.fillStyle = this.drag ? 'rgba(248, 113, 113, 0.22)' : 'rgba(248, 113, 113, 0.15)';
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([7, 5]);
    ctx.fillRect(dr.x, dr.y, dr.w, dr.h);
    ctx.strokeRect(dr.x + 0.5, dr.y + 0.5, Math.max(0, dr.w - 1), Math.max(0, dr.h - 1));
    ctx.restore();

    // 标签
    const label = `保留区 · 镜头 ${target.index + 1}`;
    ctx.font = '600 12px system-ui, "PingFang SC", "Microsoft YaHei", sans-serif';
    const tw = ctx.measureText(label).width;
    const chipW = tw + 14;
    const chipH = 20;
    let chipX = dr.x;
    let chipY = dr.y - chipH - 4;
    if (chipY < 2) chipY = dr.y + 4;
    chipX = Math.max(2, Math.min(chipX, cw - chipW - 2));
    ctx.fillStyle = 'rgba(127, 29, 29, 0.92)';
    roundRect(ctx, chipX, chipY, chipW, chipH, 5);
    ctx.fill();
    ctx.fillStyle = '#fecaca';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, chipX + 7, chipY + chipH / 2 + 0.5);

    // 四角手柄（仅在未拖拽或正在缩放时显示）
    if (!this.drag || this.drag.mode === 'resize') {
      const corners: [HandleId, number, number][] = [
        ['nw', dr.x, dr.y],
        ['ne', dr.x + dr.w, dr.y],
        ['sw', dr.x, dr.y + dr.h],
        ['se', dr.x + dr.w, dr.y + dr.h],
      ];
      for (const [id, cx, cy] of corners) {
        const active = this.hoverHandle === id || this.drag?.handle === id;
        const s = active ? HANDLE_CSS + 2 : HANDLE_CSS;
        ctx.fillStyle = '#fff';
        ctx.strokeStyle = '#dc2626';
        ctx.lineWidth = 1.5;
        ctx.fillRect(cx - s / 2, cy - s / 2, s, s);
        ctx.strokeRect(cx - s / 2 + 0.5, cy - s / 2 + 0.5, s - 1, s - 1);
      }
    }
  }
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}
