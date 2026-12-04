import { describe, expect, it } from 'vitest';
import {
  ALL_ASSIGNMENTS,
  isPlacementFeasible,
  pipRectFor,
  rectsOverlap,
  solve,
  type Assignment,
  type SolveConfig,
  type ShotConstraint,
} from '../src/solver';

function makeConfig(over: Partial<SolveConfig> = {}): SolveConfig {
  return {
    frameWidth: 1920,
    frameHeight: 1080,
    tiers: [
      { id: 0, label: '档一', width: 461, height: 259 },
      { id: 1, label: '档二', width: 288, height: 162 },
    ],
    maxAdjustments: 3,
    edgeMargin: 22,
    clearance: 0,
    ...over,
  };
}

function makeShot(id: string, index: number, over: Partial<ShotConstraint> = {}): ShotConstraint {
  return {
    id,
    index,
    start: index * 4,
    end: (index + 1) * 4,
    preserve: { x: 900, y: 500, w: 120, h: 80 },
    lock: null,
    ...over,
  };
}

const CENTER_PRESERVE = { x: 900, y: 500, w: 120, h: 80 };
const SUBTITLE_BAND = { x: 0, y: 950, w: 1920, h: 130 };

describe('几何：角位矩形与避让', () => {
  it('四角锚定 + 边距的原片像素坐标正确', () => {
    const cfg = makeConfig();
    expect(pipRectFor({ corner: 'tl', tier: 0 }, cfg)).toEqual({ x: 22, y: 22, w: 461, h: 259 });
    expect(pipRectFor({ corner: 'tr', tier: 0 }, cfg)).toEqual({ x: 1920 - 22 - 461, y: 22, w: 461, h: 259 });
    expect(pipRectFor({ corner: 'bl', tier: 1 }, cfg)).toEqual({ x: 22, y: 1080 - 22 - 162, w: 288, h: 162 });
    expect(pipRectFor({ corner: 'br', tier: 1 }, cfg)).toEqual({ x: 1920 - 22 - 288, y: 1080 - 22 - 162, w: 288, h: 162 });
  });

  it('仅共用边界不算重叠，相交才算', () => {
    expect(rectsOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBe(false);
    expect(rectsOverlap({ x: 0, y: 0, w: 10, h: 10 }, { x: 9, y: 0, w: 10, h: 10 })).toBe(true);
  });

  it('底部通栏字幕带会封死两个下角，上两角仍合法', () => {
    const cfg = makeConfig();
    const shot = makeShot('s', 0, { preserve: SUBTITLE_BAND });
    for (const a of ALL_ASSIGNMENTS) {
      const feasible = isPlacementFeasible(a, shot, cfg);
      if (a.corner === 'tl' || a.corner === 'tr') expect(feasible).toBe(true);
      else expect(feasible).toBe(false);
    }
  });

  it('尺寸超过画面（含边距）时全部候选非法', () => {
    const cfg = makeConfig({
      tiers: [
        { id: 0, label: '大', width: 2000, height: 100 },
        { id: 1, label: '更大', width: 2000, height: 2000 },
      ],
    });
    const r = solve([makeShot('s', 0)], cfg);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.kind).toBe('geometry');
  });

  it('clearance 间隙会把保留区外扩后再判定', () => {
    // 档二小窗左下：x 22..310，y 896..1058；保留区 x=300,y=900,w=20,h=20 已相交
    const cfg = makeConfig({ clearance: 0 });
    const shot = makeShot('s', 0, { preserve: { x: 300, y: 900, w: 20, h: 20 } });
    const choice: Assignment = { corner: 'bl', tier: 1 };
    expect(isPlacementFeasible(choice, shot, cfg)).toBe(false);
    // 加 30px 间隙只会更严格；换一个远离的保留区验证间隙生效路径
    const shot2 = makeShot('s', 0, { preserve: { x: 330, y: 900, w: 20, h: 20 } });
    expect(isPlacementFeasible(choice, shot2, { ...cfg, clearance: 0 })).toBe(true);
    expect(isPlacementFeasible(choice, shot2, { ...cfg, clearance: 25 })).toBe(false);
  });
});

describe('求解：调整计数与预算', () => {
  it('相邻镜头角或档不同各记 1 次；角档同时变化仍只记 1 次', () => {
    const shots = [
      makeShot('a', 0, { lock: { corner: 'tl', tier: 0 } }),
      makeShot('b', 1, { lock: { corner: 'tr', tier: 0 } }), // 只变角
      makeShot('c', 2, { lock: { corner: 'tr', tier: 1 } }), // 只换档
      makeShot('d', 3, { lock: { corner: 'br', tier: 0 } }), // 角档都变
    ];
    const r = solve(shots, makeConfig({ maxAdjustments: 3 }));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.adjustments).toBe(3);
      expect(r.changedBoundaries).toEqual([0, 1, 2]);
    }
  });

  it('预算 0 时所有镜头必须同角同档；冲突锁定在第 3 个镜头最早失败', () => {
    const shots = [
      makeShot('a', 0, { preserve: CENTER_PRESERVE, lock: { corner: 'tl', tier: 0 } }),
      makeShot('b', 1, { preserve: CENTER_PRESERVE }),
      makeShot('c', 2, { preserve: CENTER_PRESERVE, lock: { corner: 'br', tier: 1 } }),
    ];
    const r = solve(shots, makeConfig({ maxAdjustments: 0 }));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.earliestShotIndex).toBe(2);
      expect(r.earliestShotId).toBe('c');
      expect(r.kind).toBe('budget');
      expect(r.neededAdjustmentsToEarliest).toBe(1);
      expect(r.neededAdjustmentsTotal).toBe(1);
      expect(r.reason).toContain('镜头 3');
    }
    // 预算 1 即可经中间镜头一次切换接通
    const r2 = solve(shots, makeConfig({ maxAdjustments: 1 }));
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.adjustments).toBe(1);
      expect(r2.assignments[0]).toEqual({ corner: 'tl', tier: 0 });
      expect(r2.assignments[2]).toEqual({ corner: 'br', tier: 1 });
    }
  });

  it('锁定值压保留区属于 geometry 死路，且指出该镜头', () => {
    const shots = [
      makeShot('a', 0, { preserve: CENTER_PRESERVE }),
      makeShot('b', 1, { preserve: SUBTITLE_BAND, lock: { corner: 'br', tier: 0 } }),
    ];
    const r = solve(shots, makeConfig());
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.earliestShotIndex).toBe(1);
      expect(r.kind).toBe('geometry');
      expect(r.reason).toContain('锁定');
    }
  });

  it('成功解满足全部约束：锁定一致、几何合法、次数不超预算', () => {
    const shots = [
      makeShot('a', 0, { preserve: SUBTITLE_BAND, lock: { corner: 'tl', tier: 1 } }),
      makeShot('b', 1, { preserve: CENTER_PRESERVE }),
      makeShot('c', 2, { preserve: { x: 0, y: 0, w: 400, h: 300 } }),
      makeShot('d', 3, { preserve: SUBTITLE_BAND, lock: { corner: 'tr', tier: 0 } }),
    ];
    const cfg = makeConfig({ maxAdjustments: 2 });
    const r = solve(shots, cfg);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.adjustments).toBeLessThanOrEqual(2);
      shots.forEach((s, i) => {
        const a = r.assignments[i];
        if (s.lock) expect(a).toEqual(s.lock);
        expect(isPlacementFeasible(a, s, cfg)).toBe(true);
      });
    }
  });

  it('空镜头列表返回空成功解', () => {
    const r = solve([], makeConfig());
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.assignments).toEqual([]);
  });
});

/** 暴力穷举预言机：枚举 8^n 种分配，返回是否有解、最小次数、最早不可排前缀 */
function bruteOracle(shots: ShotConstraint[], cfg: SolveConfig): {
  ok: boolean;
  minCost: number | null;
  earliest: number | null;
} {
  const corners = ['tl', 'tr', 'bl', 'br'] as const;
  const options: Assignment[] = corners.flatMap((c) => [
    { corner: c, tier: 0 as const },
    { corner: c, tier: 1 as const },
  ]);

  const prefixFeasible = (upto: number, cap: number): boolean => {
    const n = upto + 1;
    const total = 8 ** n;
    for (let code = 0; code < total; code += 1) {
      let x = code;
      const picks: Assignment[] = [];
      for (let i = 0; i < n; i += 1) {
        picks.push(options[x % 8]);
        x = Math.floor(x / 8);
      }
      let valid = true;
      for (let i = 0; i < n; i += 1) {
        const s = shots[i];
        const p = picks[i];
        if (s.lock && (s.lock.corner !== p.corner || s.lock.tier !== p.tier)) {
          valid = false;
          break;
        }
        if (!isPlacementFeasible(p, s, cfg)) {
          valid = false;
          break;
        }
      }
      if (!valid) continue;
      let cost = 0;
      for (let i = 0; i + 1 < n; i += 1) {
        if (picks[i].corner !== picks[i + 1].corner || picks[i].tier !== picks[i + 1].tier) cost += 1;
      }
      if (cost <= cap) return true;
    }
    return false;
  };

  let earliest: number | null = null;
  for (let i = 0; i < shots.length; i += 1) {
    if (!prefixFeasible(i, cfg.maxAdjustments)) {
      earliest = i;
      break;
    }
  }
  if (earliest !== null) return { ok: false, minCost: null, earliest };

  // 全片最小次数（预算放宽到无穷后枚举）
  let minCost: number | null = null;
  const n = shots.length;
  const total = 8 ** n;
  for (let code = 0; code < total; code += 1) {
    let x = code;
    const picks: Assignment[] = [];
    for (let i = 0; i < n; i += 1) {
      picks.push(options[x % 8]);
      x = Math.floor(x / 8);
    }
    let valid = true;
    for (let i = 0; i < n; i += 1) {
      const s = shots[i];
      const p = picks[i];
      if (s.lock && (s.lock.corner !== p.corner || s.lock.tier !== p.tier)) {
        valid = false;
        break;
      }
      if (!isPlacementFeasible(p, s, cfg)) {
        valid = false;
        break;
      }
    }
    if (!valid) continue;
    let cost = 0;
    for (let i = 0; i + 1 < n; i += 1) {
      if (picks[i].corner !== picks[i + 1].corner || picks[i].tier !== picks[i + 1].tier) cost += 1;
    }
    if (minCost === null || cost < minCost) minCost = cost;
  }
  return { ok: minCost !== null && minCost <= cfg.maxAdjustments, minCost, earliest: null };
}

describe('DP 与暴力穷举对拍（确定性随机）', () => {
  it('120 个随机小实例的可行性与最早失败镜头完全一致', () => {
    let seed = 20261204;
    const rand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 4294967296;
    };
    const corners = ['tl', 'tr', 'bl', 'br'] as const;
    for (let tc = 0; tc < 120; tc += 1) {
      const n = 1 + Math.floor(rand() * 5);
      const k = Math.floor(rand() * 3);
      const cfg = makeConfig({ maxAdjustments: k });
      const shots: ShotConstraint[] = [];
      for (let i = 0; i < n; i += 1) {
        const band = rand() < 0.35;
        const preserve = band
          ? SUBTITLE_BAND
          : {
              x: Math.floor(rand() * 1400),
              y: Math.floor(rand() * 720),
              w: 120 + Math.floor(rand() * 260),
              h: 80 + Math.floor(rand() * 200),
            };
        const lockRoll = rand();
        const lock =
          lockRoll < 0.25
            ? { corner: corners[Math.floor(rand() * 4)], tier: (Math.floor(rand() * 2) as 0 | 1) }
            : null;
        shots.push(makeShot(`s${tc}-${i}`, i, { preserve, lock }));
      }

      const result = solve(shots, cfg);
      const oracle = bruteOracle(shots, cfg);

      expect(result.ok).toBe(oracle.ok);
      if (result.ok) {
        expect(result.adjustments).toBe(oracle.minCost);
        expect(result.adjustments).toBeLessThanOrEqual(k);
      } else {
        expect(result.earliestShotIndex).toBe(oracle.earliest);
      }
    }
  });
});
