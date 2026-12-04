/**
 * 校样页应用状态仓库（与 DOM 无关，可在 Vitest 中直接测试）。
 *
 * 关键语义：
 * - 任何影响排法的输入（保留区、两档尺寸、预算、边距/间隙、锁定）变化后立即重排。
 * - 求解成功：plan 指向新排法，diagnosis 清空。
 * - 求解失败：plan 置 null（“撤下旧排法”，预览不再显示旧小窗位置），
 *   diagnosis 记录最早排不下去的镜头；所有 shot.lock 原样保留。
 */
import {
  solve,
  type Assignment,
  type LockChoice,
  type Rect,
  type SizeTier,
  type SolveFailure,
  type SolveSuccess,
  type ShotConstraint,
} from './solver';
import { clamp, uid } from './format';

export interface ShotState {
  id: string;
  /** 镜头入点（秒，相对原片时间轴） */
  start: number;
  /** 镜头出点（秒） */
  end: number;
  /** 要保留的矩形（原片像素） */
  preserve: Rect;
  /** 已审镜头锁定的角/档；null 表示未锁定，由排法决定 */
  lock: LockChoice | null;
}

export interface MediaMeta {
  name: string;
  url: string;
  width: number;
  height: number;
  duration: number;
  /** url 是否为需要回收的 blob: URL */
  revokeUrl?: boolean;
}

export interface AppState {
  hasVideo: boolean;
  videoName: string | null;
  videoUrl: string | null;
  videoRevoke: boolean;
  frameWidth: number;
  frameHeight: number;
  duration: number;

  tiers: [SizeTier, SizeTier];
  maxAdjustments: number;
  edgeMargin: number;
  clearance: number;

  shots: ShotState[];
  /** 画布上正在编辑保留区的镜头（点击镜头卡片或失败定位时设置） */
  activeShotId: string | null;

  plan: SolveSuccess | null;
  diagnosis: SolveFailure | null;

  signName: string | null;
  signUrl: string | null;
  signRevoke: boolean;
}

/** 默认两档：按原片宽高的同一比例缩放，保持与原片一致的宽高比 */
export function defaultTiers(width: number, height: number): [SizeTier, SizeTier] {
  return [
    { id: 0, label: '档一 · 大窗', width: Math.max(64, Math.round(width * 0.24)), height: Math.max(36, Math.round(height * 0.24)) },
    { id: 1, label: '档二 · 小窗', width: Math.max(48, Math.round(width * 0.15)), height: Math.max(27, Math.round(height * 0.15)) },
  ];
}

/**
 * 默认保留区：画面底部约 12% 的通栏字幕带。
 * 剪辑师可在画面上直接拖框覆盖/替换为字幕、人物等任意区域。
 */
export function defaultPreserve(width: number, height: number): Rect {
  const band = Math.max(16, Math.round(height * 0.12));
  return { x: 0, y: height - band, w: width, h: band };
}

function initialState(): AppState {
  return {
    hasVideo: false,
    videoName: null,
    videoUrl: null,
    videoRevoke: false,
    frameWidth: 0,
    frameHeight: 0,
    duration: 0,
    tiers: [
      { id: 0, label: '档一 · 大窗', width: 0, height: 0 },
      { id: 1, label: '档二 · 小窗', width: 0, height: 0 },
    ],
    maxAdjustments: 3,
    edgeMargin: 12,
    clearance: 0,
    shots: [],
    activeShotId: null,
    plan: null,
    diagnosis: null,
    signName: null,
    signUrl: null,
    signRevoke: false,
  };
}

export class ProofStore {
  state: AppState;
  private listeners = new Set<() => void>();

  constructor(state?: AppState) {
    this.state = state ?? initialState();
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  /** 用当前状态重新求解并更新 plan/diagnosis */
  recompute(): void {
    const s = this.state;
    const cfg = {
      frameWidth: s.frameWidth,
      frameHeight: s.frameHeight,
      tiers: s.tiers,
      maxAdjustments: s.maxAdjustments,
      edgeMargin: s.edgeMargin,
      clearance: s.clearance,
    };
    const constraints: ShotConstraint[] = s.shots.map((shot, index) => ({
      id: shot.id,
      index,
      start: shot.start,
      end: shot.end,
      preserve: shot.preserve,
      lock: shot.lock,
    }));
    const result = solve(constraints, cfg);
    if (result.ok) {
      s.plan = result;
      s.diagnosis = null;
    } else {
      // 无解：撤下旧排法，但锁定与全部输入保留
      s.plan = null;
      s.diagnosis = result;
    }
  }

  // ---- 素材 ----

  loadMedia(meta: MediaMeta): void {
    const s = this.state;
    if (s.videoUrl && s.videoRevoke && s.videoUrl.startsWith('blob:')) {
      URL.revokeObjectURL(s.videoUrl);
    }
    s.hasVideo = true;
    s.videoName = meta.name;
    s.videoUrl = meta.url;
    s.videoRevoke = meta.revokeUrl ?? false;
    s.frameWidth = meta.width;
    s.frameHeight = meta.height;
    s.duration = meta.duration;

    // 新短片：重置为单镜头 + 默认字幕保留带 + 按原片像素推导两档
    s.tiers = defaultTiers(meta.width, meta.height);
    s.edgeMargin = Math.max(8, Math.round(meta.height * 0.02));
    s.clearance = 0;
    s.maxAdjustments = 3;
    const shot: ShotState = {
      id: uid(),
      start: 0,
      end: meta.duration,
      preserve: defaultPreserve(meta.width, meta.height),
      lock: null,
    };
    s.shots = [shot];
    s.activeShotId = shot.id;
    s.signName = null;
    s.signUrl = null;
    s.signRevoke = false;

    this.recompute();
    this.emit();
  }

  setSignVideo(name: string, url: string, revoke = true): void {
    const s = this.state;
    if (s.signUrl && s.signRevoke && s.signUrl.startsWith('blob:')) URL.revokeObjectURL(s.signUrl);
    s.signName = name;
    s.signUrl = url;
    s.signRevoke = revoke;
    this.emit();
  }

  clearSignVideo(): void {
    const s = this.state;
    if (s.signUrl && s.signRevoke && s.signUrl.startsWith('blob:')) URL.revokeObjectURL(s.signUrl);
    s.signName = null;
    s.signUrl = null;
    s.signRevoke = false;
    this.emit();
  }

  // ---- 规格 / 预算 ----

  setTierSize(tierIndex: 0 | 1, field: 'width' | 'height', value: number): void {
    const tier = this.state.tiers[tierIndex];
    if (!Number.isFinite(value) || value <= 0) return;
    tier[field] = Math.round(value);
    this.recompute();
    this.emit();
  }

  setMaxAdjustments(value: number): void {
    if (!Number.isFinite(value)) return;
    this.state.maxAdjustments = Math.max(0, Math.floor(value));
    this.recompute();
    this.emit();
  }

  setEdgeMargin(value: number): void {
    if (!Number.isFinite(value)) return;
    this.state.edgeMargin = Math.max(0, Math.round(value));
    this.recompute();
    this.emit();
  }

  setClearance(value: number): void {
    if (!Number.isFinite(value)) return;
    this.state.clearance = Math.max(0, Math.round(value));
    this.recompute();
    this.emit();
  }

  // ---- 镜头 ----

  selectShot(id: string): void {
    if (this.state.activeShotId === id) return;
    this.state.activeShotId = id;
    this.emit();
  }

  getShot(id: string): ShotState | undefined {
    return this.state.shots.find((s) => s.id === id);
  }

  shotIndex(id: string): number {
    return this.state.shots.findIndex((s) => s.id === id);
  }

  /** 规范化并写入保留矩形（坐标已在原片像素空间） */
  setPreserveRect(id: string, rect: Rect): void {
    const shot = this.getShot(id);
    if (!shot) return;
    const W = this.state.frameWidth;
    const H = this.state.frameHeight;
    let w = Math.max(1, Math.round(rect.w));
    let h = Math.max(1, Math.round(rect.h));
    let x = Math.round(rect.x);
    let y = Math.round(rect.y);
    if (W > 0) {
      w = Math.min(w, W);
      h = Math.min(h, H);
      x = clamp(x, 0, W - w);
      y = clamp(y, 0, H - h);
    }
    shot.preserve = { x, y, w, h };
    this.recompute();
    this.emit();
  }

  /** 数值输入框提交保留区某一维 */
  commitPreserveField(id: string, field: keyof Rect, raw: string): void {
    const shot = this.getShot(id);
    if (!shot) return;
    const n = Number.parseFloat(raw);
    if (!Number.isFinite(n)) return;
    const next: Rect = { ...shot.preserve, [field]: Math.max(0, Math.round(n)) };
    this.setPreserveRect(id, next);
  }

  commitShotTime(id: string, field: 'start' | 'end', raw: string): void {
    const shot = this.getShot(id);
    if (!shot) return;
    const n = Number.parseFloat(raw);
    if (!Number.isFinite(n)) return;
    let v = Math.max(0, n);
    if (this.state.duration > 0) v = Math.min(v, this.state.duration);
    shot[field] = Math.round(v * 1000) / 1000;
    this.emit();
  }

  /**
   * 在指定时间把镜头切成两段（切点录入）。
   * 新镜头继承原保留区（作为起点，可再改），不继承锁定。
   * 返回新镜头 id；时间不在镜头内部足够位置时返回 null。
   */
  splitShotAt(id: string, time: number): string | null {
    const i = this.shotIndex(id);
    const shot = this.state.shots[i];
    if (!shot) return null;
    const minLen = 0.2;
    if (!(time > shot.start + minLen && time < shot.end - minLen)) return null;

    const right: ShotState = {
      id: uid(),
      start: Math.round(time * 1000) / 1000,
      end: shot.end,
      preserve: { ...shot.preserve },
      lock: null,
    };
    shot.end = right.start;
    this.state.shots.splice(i + 1, 0, right);
    this.state.activeShotId = right.id;
    this.recompute();
    this.emit();
    return right.id;
  }

  /**
   * 删除镜头并吸收时间区间：
   * - 删中间镜头：前一个镜头出点延伸到被删镜头出点；
   * - 删首个镜头：第二个镜头入点前移到被删镜头入点；
   * - 至少保留一个镜头。
   */
  deleteShot(id: string): boolean {
    const i = this.shotIndex(id);
    if (i < 0 || this.state.shots.length <= 1) return false;
    const removed = this.state.shots[i];
    if (i > 0 && i < this.state.shots.length - 1) {
      this.state.shots[i - 1].end = removed.end;
    } else if (i === 0 && this.state.shots.length > 1) {
      this.state.shots[1].start = removed.start;
    }
    this.state.shots.splice(i, 1);
    if (this.state.activeShotId === id) {
      this.state.activeShotId = this.state.shots[Math.min(i, this.state.shots.length - 1)].id;
    }
    this.recompute();
    this.emit();
    return true;
  }

  /** 追加一个镜头（默认 3 秒，接在最后一个镜头之后；时间可在卡片里改） */
  addShot(): string {
    const shots = this.state.shots;
    const last = shots[shots.length - 1];
    const start = last ? last.end : 0;
    const end = start + 3;
    const shot: ShotState = {
      id: uid(),
      start,
      end,
      preserve: defaultPreserve(this.state.frameWidth || 1920, this.state.frameHeight || 1080),
      lock: null,
    };
    shots.push(shot);
    this.state.activeShotId = shot.id;
    this.recompute();
    this.emit();
    return shot.id;
  }

  // ---- 锁定 ----

  /**
   * 锁定当前排法中该镜头的角/档（“锁定已审镜头”）。
   * 无解（没有 plan）时不允许锁定。
   */
  lockCurrentAssignment(id: string): boolean {
    const i = this.shotIndex(id);
    const shot = this.state.shots[i];
    const plan = this.state.plan;
    if (!shot || !plan) return false;
    const assignment: Assignment | undefined = plan.assignments[i];
    if (!assignment) return false;
    shot.lock = { corner: assignment.corner, tier: assignment.tier };
    this.recompute();
    this.emit();
    return true;
  }

  /** 直接修改已锁定镜头的角/档（改锁定值同样触发重排） */
  setLockedChoice(id: string, choice: LockChoice): void {
    const shot = this.getShot(id);
    if (!shot) return;
    shot.lock = { ...choice };
    this.recompute();
    this.emit();
  }

  unlockShot(id: string): void {
    const shot = this.getShot(id);
    if (!shot || !shot.lock) return;
    shot.lock = null;
    this.recompute();
    this.emit();
  }
}

/** 按播放时间找到所属镜头；边界采用左闭右开，最后一帧归最后一个镜头 */
export function shotAtTime(shots: ShotState[], time: number): ShotState | null {
  if (shots.length === 0) return null;
  for (const s of shots) {
    if (time >= s.start - 1e-6 && time < s.end - 1e-6) return s;
  }
  // 容差：落在切点上或区间外时，取时间最近的镜头
  let best = shots[0];
  let bestDist = Infinity;
  for (const s of shots) {
    const d = time < s.start ? s.start - time : time > s.end ? time - s.end : 0;
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}
