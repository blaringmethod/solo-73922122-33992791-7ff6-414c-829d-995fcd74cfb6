/**
 * 手语小窗排法求解器（纯函数，不依赖 DOM）。
 *
 * 模型：
 * - 每个镜头（shot）有一个原片像素坐标系下的“保留矩形”（字幕 / 人物等不可遮挡区域）。
 * - 小窗只有 4 个角位 × 2 档尺寸 = 8 种候选；每个镜头必须恰好选一种。
 * - 角位按贴边留白 edgeMargin 锚定在画面四角；与保留区（可再外扩 clearance 间隙）
 *   不得相交，且小窗整体必须在画面内。
 * - 相邻镜头的角或档不同，记 1 次调整（同一分界同时变角和换档仍只记 1 次）。
 * - 全片调整次数不得超过 maxAdjustments。
 * - 已锁定镜头的角/档是硬约束。
 *
 * 求解：按镜头做动态规划，状态为「角:档」并保留到达该状态的最少调整次数
 * （同状态下代价小的路径支配代价大的路径），父指针用于还原排法。
 * 若带预算的 DP 在第 i 层第一次没有任何可达状态，则 i 就是「最早排不下去的镜头」。
 */

export type CornerId = 'tl' | 'tr' | 'bl' | 'br';
export type TierId = 0 | 1;

/** 原片像素矩形（x/y 为左上角，w/h 为宽高，均以源视频像素为单位） */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SizeTier {
  id: TierId;
  label: string;
  width: number;
  height: number;
}

export interface LockChoice {
  corner: CornerId;
  tier: TierId;
}

export interface Assignment extends LockChoice {}

export interface ShotConstraint {
  id: string;
  /** 从 0 开始的镜头序号（也是 DP 层号） */
  index: number;
  start: number;
  end: number;
  preserve: Rect;
  lock: LockChoice | null;
}

export interface SolveConfig {
  /** 原片宽（像素） */
  frameWidth: number;
  /** 原片高（像素） */
  frameHeight: number;
  /** 两档小窗尺寸（原片像素） */
  tiers: [SizeTier, SizeTier];
  /** 全片允许的最大调整次数 */
  maxAdjustments: number;
  /** 小窗距画面边缘的留白（原片像素） */
  edgeMargin: number;
  /** 小窗与保留区之间要求的额外间隙（原片像素，默认 0） */
  clearance: number;
}

export interface SolveSuccess {
  ok: true;
  /** 每个镜头的最终选择，下标与 shots 对齐 */
  assignments: Assignment[];
  /** 全片实际调整次数（最小代价解） */
  adjustments: number;
  /** 发生调整的分界下标：boundary i 表示镜头 i -> i+1 不同 */
  changedBoundaries: number[];
}

export type FailureKind = 'geometry' | 'budget';

export interface SolveFailure {
  ok: false;
  /** 最早排不下去的镜头下标（0 起） */
  earliestShotIndex: number;
  earliestShotId: string;
  kind: FailureKind;
  /** 可直接展示给剪辑师的中文结论 */
  reason: string;
  /** 忽略预算后，排完全片所需的最少调整次数；若存在几何死路则为 null */
  neededAdjustmentsTotal: number | null;
  /** 仅排到最早失败镜头为止（忽略预算）所需的最少调整次数 */
  neededAdjustmentsToEarliest: number | null;
  /** 该镜头在几何上合法的候选数（已计入锁定过滤） */
  feasibleCountAtEarliest: number;
}

export type SolveResult = SolveSuccess | SolveFailure;

export const CORNERS: readonly { id: CornerId; label: string; short: string }[] = [
  { id: 'tl', label: '左上角', short: '左上' },
  { id: 'tr', label: '右上角', short: '右上' },
  { id: 'bl', label: '左下角', short: '左下' },
  { id: 'br', label: '右下角', short: '右下' },
];

export const ALL_ASSIGNMENTS: readonly Assignment[] = CORNERS.flatMap((c) => [
  { corner: c.id, tier: 0 as TierId },
  { corner: c.id, tier: 1 as TierId },
]);

export function cornerLabel(c: CornerId): string {
  return CORNERS.find((x) => x.id === c)?.label ?? c;
}

export function tierLabel(tier: TierId, cfg?: SolveConfig): string {
  if (cfg) {
    const t = cfg.tiers[tier];
    return `档${tier + 1}（${Math.round(t.width)}×${Math.round(t.height)}）`;
  }
  return `档${tier + 1}`;
}

export function assignmentLabel(a: Assignment, cfg?: SolveConfig): string {
  return `${cornerLabel(a.corner)} · ${tierLabel(a.tier, cfg)}`;
}

/** 计算某角位 + 某档在原片像素坐标系下的小窗矩形 */
export function pipRectFor(choice: LockChoice, cfg: SolveConfig): Rect {
  const t = cfg.tiers[choice.tier];
  const m = Math.max(0, cfg.edgeMargin);
  const w = t.width;
  const h = t.height;
  let x = m;
  let y = m;
  if (choice.corner === 'tr') x = cfg.frameWidth - m - w;
  if (choice.corner === 'bl') y = cfg.frameHeight - m - h;
  if (choice.corner === 'br') {
    x = cfg.frameWidth - m - w;
    y = cfg.frameHeight - m - h;
  }
  return { x, y, w, h };
}

/** 严格相交判定：仅共用边界不算遮挡 */
export function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function isPositiveRect(r: Rect): boolean {
  return Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0;
}

/**
 * 判定某个候选在几何上是否可行：
 * 尺寸有效、小窗（含边距）落在画面内、不与保留区（含间隙）相交。
 */
export function isPlacementFeasible(choice: LockChoice, shot: ShotConstraint, cfg: SolveConfig): boolean {
  const tier = cfg.tiers[choice.tier];
  if (!tier || !Number.isFinite(tier.width) || !Number.isFinite(tier.height)) return false;
  if (tier.width <= 0 || tier.height <= 0) return false;

  const m = Math.max(0, cfg.edgeMargin);
  // 小窗加上两侧留白后必须能放进原片
  if (tier.width > cfg.frameWidth - 2 * m || tier.height > cfg.frameHeight - 2 * m) return false;
  if (cfg.frameWidth <= 0 || cfg.frameHeight <= 0) return false;

  const pip = pipRectFor(choice, cfg);
  // 兜底：锚定结果不应越界
  if (pip.x < -1e-6 || pip.y < -1e-6) return false;
  if (pip.x + pip.w > cfg.frameWidth + 1e-6 || pip.y + pip.h > cfg.frameHeight + 1e-6) return false;

  const p = shot.preserve;
  if (!isPositiveRect(p)) return true; // 该镜头没有有效保留区

  const g = Math.max(0, cfg.clearance);
  const inflated: Rect = { x: p.x - g, y: p.y - g, w: p.w + 2 * g, h: p.h + 2 * g };
  return !rectsOverlap(pip, inflated);
}

/** 某镜头全部几何合法候选；若有锁定则进一步过滤到锁定值 */
export function feasibleChoices(shot: ShotConstraint, cfg: SolveConfig): Assignment[] {
  const geometric = ALL_ASSIGNMENTS.filter((a) => isPlacementFeasible(a, shot, cfg));
  if (!shot.lock) return geometric.map((a) => ({ ...a }));
  return geometric.filter(
    (a) => a.corner === shot.lock!.corner && a.tier === shot.lock!.tier,
  );
}

export function assignmentKey(a: Assignment): string {
  return `${a.corner}:${a.tier}`;
}

function parseKey(key: string): Assignment {
  const [corner, tier] = key.split(':');
  return { corner: corner as CornerId, tier: Number(tier) as TierId };
}

interface DpNode {
  /** 到达该状态的最少调整次数 */
  cost: number;
  /** 上一层状态 key（用于还原）；第 0 层为 null */
  parent: string | null;
}

interface DpRun {
  layers: Map<string, DpNode>[];
  /** 第一个无法形成任何可达状态的层号；全部可达为 null */
  firstEmpty: number | null;
}

/**
 * 前向 DP。cap 为预算上限（Infinity 表示不限制，用于诊断最少次数）。
 * 每层每个「角:档」只保留最小代价节点（同状态低代价支配高代价）。
 */
function runDp(allowed: Assignment[][], cap: number): DpRun {
  const layers: Map<string, DpNode>[] = [];
  if (allowed.length === 0) return { layers, firstEmpty: null };

  const first = new Map<string, DpNode>();
  for (const a of allowed[0]) first.set(assignmentKey(a), { cost: 0, parent: null });
  layers.push(first);
  if (first.size === 0) return { layers, firstEmpty: 0 };

  for (let i = 1; i < allowed.length; i += 1) {
    const prev = layers[i - 1];
    const next = new Map<string, DpNode>();

    for (const a of allowed[i]) {
      const ak = assignmentKey(a);
      let bestCost = Infinity;
      let bestParent: string | null = null;

      for (const [pk, node] of prev) {
        const p = parseKey(pk);
        const changed = p.corner !== a.corner || p.tier !== a.tier ? 1 : 0;
        const cost = node.cost + changed;
        if (cost > cap) continue;
        if (cost < bestCost) {
          bestCost = cost;
          bestParent = pk;
        }
      }

      if (bestParent !== null) next.set(ak, { cost: bestCost, parent: bestParent });
    }

    layers.push(next);
    if (next.size === 0) return { layers, firstEmpty: i };
  }

  return { layers, firstEmpty: null };
}

function minCostAtLayer(layer: Map<string, DpNode> | undefined): number | null {
  if (!layer || layer.size === 0) return null;
  let min = Infinity;
  for (const node of layer.values()) min = Math.min(min, node.cost);
  return Number.isFinite(min) ? min : null;
}

/** 主入口：求解并返回成功排法或最早失败诊断 */
export function solve(shots: ShotConstraint[], cfg: SolveConfig): SolveResult {
  if (shots.length === 0) {
    return { ok: true, assignments: [], adjustments: 0, changedBoundaries: [] };
  }

  const budget = Number.isFinite(cfg.maxAdjustments) ? Math.max(0, Math.floor(cfg.maxAdjustments)) : 0;
  const normalizedCfg: SolveConfig = { ...cfg, maxAdjustments: budget };

  const allowed = shots.map((s) => feasibleChoices(s, normalizedCfg));

  // 带预算的正式求解
  const capped = runDp(allowed, budget);

  if (capped.firstEmpty === null) {
    const lastLayer = capped.layers[capped.layers.length - 1];
    let endKey = '';
    let endNode: DpNode | null = null;
    for (const [k, node] of lastLayer) {
      if (!endNode || node.cost < endNode.cost) {
        endKey = k;
        endNode = node;
      }
    }
    if (!endNode) {
      // 理论上不会发生（firstEmpty 为 null 时末层非空），保守转失败
      return failureAt(0, shots, allowed, normalizedCfg);
    }

    const assignments: Assignment[] = new Array(shots.length);
    let key: string | null = endKey;
    for (let i = shots.length - 1; i >= 0; i -= 1) {
      const layer = capped.layers[i];
      const node: DpNode | undefined = key ? layer.get(key) : undefined;
      if (!node || !key) break;
      assignments[i] = parseKey(key);
      key = node.parent;
    }

    const changedBoundaries: number[] = [];
    for (let i = 0; i + 1 < assignments.length; i += 1) {
      const a = assignments[i];
      const b = assignments[i + 1];
      if (a.corner !== b.corner || a.tier !== b.tier) changedBoundaries.push(i);
    }

    return {
      ok: true,
      assignments,
      adjustments: changedBoundaries.length,
      changedBoundaries,
    };
  }

  return failureAt(capped.firstEmpty, shots, allowed, normalizedCfg);
}

function failureAt(
  earliest: number,
  shots: ShotConstraint[],
  allowed: Assignment[][],
  cfg: SolveConfig,
): SolveFailure {
  const shot = shots[earliest];
  const count = allowed[earliest]?.length ?? 0;

  // 忽略预算再跑一次，给出“最少需要几次调整”的量化诊断
  const unbounded = runDp(allowed, Infinity);
  const neededToEarliest = minCostAtLayer(unbounded.layers[earliest]);
  const neededTotal = unbounded.firstEmpty === null
    ? minCostAtLayer(unbounded.layers[unbounded.layers.length - 1])
    : null;

  let kind: FailureKind;
  let reason: string;

  if (count === 0) {
    kind = 'geometry';
    if (shot.lock) {
      const lockFeasible = isPlacementFeasible(shot.lock, shot, cfg);
      if (!lockFeasible) {
        reason =
          `镜头 ${earliest + 1} 已锁定的「${assignmentLabel(shot.lock, cfg)}」` +
          `在原片像素下与保留区重叠，或小窗尺寸超出画面/边距，锁定值无法自动避让。`;
      } else {
        reason = `镜头 ${earliest + 1} 的锁定角/档不在合法候选中。`;
      }
    } else {
      reason =
        `镜头 ${earliest + 1} 的保留区与两档尺寸×四个角位的全部 8 种放法都冲突` +
        `（或小窗尺寸超出原片画面），几何上无法避让。`;
    }
  } else {
    kind = 'budget';
    const needText = neededToEarliest === null ? '若干' : String(neededToEarliest);
    const totalText = neededTotal === null ? '存在后续几何死路' : `全片最少需 ${neededTotal} 次`;
    reason =
      `镜头 ${earliest + 1} 是最早排不下去的位置：受「全片最多 ${cfg.maxAdjustments} 次调整」限制，` +
      `排到该镜头至少需要 ${needText} 次调整（${totalText}）。` +
      `可提高调整上限、放宽该镜头保留区，或解除/改派与之冲突的锁定。`;
  }

  return {
    ok: false,
    earliestShotIndex: earliest,
    earliestShotId: shot.id,
    kind,
    reason,
    neededAdjustmentsTotal: neededTotal,
    neededAdjustmentsToEarliest: neededToEarliest,
    feasibleCountAtEarliest: count,
  };
}
