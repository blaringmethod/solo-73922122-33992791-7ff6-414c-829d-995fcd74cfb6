/**
 * 应用内算法自检：与 Vitest 用例共享同一组确定性场景，
 * 页面右侧「算法自检」面板和 `npm test` 都会执行这里的断言。
 * 重点覆盖任务要求的「锁定后无解 → 保留锁定、撤下旧排法、指出最早镜头」。
 */
import { solve, type SolveConfig, type ShotConstraint } from './solver';
import { ProofStore } from './store';

export interface SelfCheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

function baseConfig(over: Partial<SolveConfig> = {}): SolveConfig {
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

function baseShot(id: string, over: Partial<ShotConstraint> = {}): ShotConstraint {
  return {
    id,
    index: 0,
    start: 0,
    end: 4,
    preserve: { x: 900, y: 500, w: 120, h: 80 },
    lock: null,
    ...over,
  };
}

export function runSolverSelfChecks(): SelfCheckResult[] {
  const results: SelfCheckResult[] = [];

  // 1) 单镜头中心保留区：8 种放法全部几何合法，预算 0 也应成功
  {
    const r = solve([baseShot('a')], baseConfig({ maxAdjustments: 0 }));
    results.push({
      name: '基础可行：单镜头 + 中心保留区',
      passed: r.ok && r.adjustments === 0 && r.assignments.length === 1,
      detail: r.ok ? `求解成功，选择 ${r.assignments[0].corner}·档${r.assignments[0].tier + 1}，调整 0 次` : r.reason,
    });
  }

  // 2) 底部通栏字幕带：两个下角必须被排除，解只能落在上两角
  {
    const s = baseShot('a', { preserve: { x: 0, y: 950, w: 1920, h: 130 } });
    const r = solve([s], baseConfig());
    const ok = r.ok && (r.assignments[0].corner === 'tl' || r.assignments[0].corner === 'tr');
    results.push({
      name: '避让字幕带：不允许压到底角',
      passed: ok,
      detail: r.ok ? `排到 ${r.assignments[0].corner}（上两角之一）` : r.reason,
    });
  }

  // 3) 调整计数 + 预算门槛：锁定左上·档一 与 右下·档二，中间镜头可中转
  {
    const shots = [
      baseShot('a', { index: 0, lock: { corner: 'tl', tier: 0 } }),
      baseShot('b', { index: 1 }),
      baseShot('c', { index: 2, lock: { corner: 'br', tier: 1 } }),
    ];
    const r0 = solve(shots, baseConfig({ maxAdjustments: 0 }));
    const r1 = solve(shots, baseConfig({ maxAdjustments: 1 }));
    const pass = !r0.ok && r0.earliestShotIndex === 2 && r1.ok && r1.adjustments === 1;
    results.push({
      name: '调整计数：冲突锁定在预算 0 时失败、预算 1 时一次切换接通',
      passed: pass,
      detail: !r0.ok
        ? `预算0：最早失败镜头 #${r0.earliestShotIndex + 1}（${r0.kind}）；预算1：${r1.ok ? `成功且调整 ${r1.adjustments} 次` : '仍失败'}`
        : '预算0 意外成功',
    });
  }

  // 4) 任务核心场景：锁定后无解，必须保留锁定并指出最早镜头
  {
    const store = new ProofStore();
    store.loadMedia({ name: 'selfcheck.mp4', url: 'selfcheck.mp4', width: 1920, height: 1080, duration: 12 });
    const [s0] = store.state.shots;
    store.splitShotAt(s0.id, 4);
    const mid = store.state.shots[1];
    store.splitShotAt(mid.id, 8);
    const ids = store.state.shots.map((s) => s.id);
    // 全部换成中心小保留区，排除几何因素，专门制造“锁定 + 预算”冲突
    for (const s of store.state.shots) store.setPreserveRect(s.id, { x: 900, y: 500, w: 120, h: 80 });
    store.setMaxAdjustments(0);
    const baselineOk = store.state.plan !== null && store.state.diagnosis === null;
    // 锁定镜头 1 = 左上·档一；锁定镜头 3 = 右下·档二（预算 0 不允许任何变化）
    store.setLockedChoice(ids[0], { corner: 'tl', tier: 0 });
    store.setLockedChoice(ids[2], { corner: 'br', tier: 1 });
    const afterLock = store.state;
    const locksKept =
      afterLock.shots[0].lock?.corner === 'tl' &&
      afterLock.shots[0].lock?.tier === 0 &&
      afterLock.shots[2].lock?.corner === 'br' &&
      afterLock.shots[2].lock?.tier === 1;
    const withdrawn = afterLock.plan === null;
    const diagnosis = afterLock.diagnosis;
    const pointsEarliest = diagnosis?.earliestShotIndex === 2 && diagnosis.earliestShotId === ids[2];
    // 解除冲突锁定后应立即恢复排法
    store.unlockShot(ids[2]);
    const recovered = store.state.plan !== null && store.state.diagnosis === null;

    const passed = baselineOk && locksKept && withdrawn && pointsEarliest && recovered;
    results.push({
      name: '锁定后无解：保留锁定 / 撤下旧排法 / 指出最早镜头 / 解锁恢复',
      passed,
      detail: [
        `无锁定基线可排=${baselineOk}`,
        `锁定保留=${locksKept}`,
        `旧排法已撤下=${withdrawn}`,
        `最早排不下去=镜头 ${diagnosis ? diagnosis.earliestShotIndex + 1 : '?'}`,
        `解锁后恢复=${recovered}`,
      ].join('；'),
    });
  }

  // 5) 几何死路 + 锁定值压保留区：最早镜头原因应为 geometry
  {
    const locked = baseShot('a', {
      preserve: { x: 0, y: 0, w: 1920, h: 1080 }, // 全屏保留
      lock: { corner: 'tl', tier: 0 },
    });
    const r = solve([locked], baseConfig());
    results.push({
      name: '几何死路：全屏保留 + 锁定仍冲突 → geometry 诊断',
      passed: !r.ok && r.kind === 'geometry' && r.earliestShotIndex === 0,
      detail: r.ok ? '意外求解成功' : `${r.kind}：${r.reason.slice(0, 48)}…`,
    });
  }

  // 6) 预算量化：锁定链 A … B … A 强制至少两次变化，K=1 失败且给出最少 2 次
  {
    const shots = [
      baseShot('a', { index: 0, lock: { corner: 'tl', tier: 0 } }),
      baseShot('b', { index: 1 }),
      baseShot('c', { index: 2, lock: { corner: 'br', tier: 1 } }),
      baseShot('d', { index: 3, lock: { corner: 'tl', tier: 0 } }),
    ];
    const r = solve(shots, baseConfig({ maxAdjustments: 1 }));
    const pass =
      !r.ok && r.kind === 'budget' && r.neededAdjustmentsTotal === 2 && r.earliestShotIndex === 3;
    results.push({
      name: '预算诊断：冲突链最少 2 次调整，上限 1 时指出镜头 4 并给出量化结论',
      passed: pass,
      detail: !r.ok
        ? `kind=${r.kind}，最早失败镜头 #${r.earliestShotIndex + 1}，全片最少需要 ${r.neededAdjustmentsTotal} 次`
        : '意外成功',
    });
  }

  return results;
}

/** 供 UI 直接调用并渲染 */
export function runSelfCheckSummary(): { total: number; passed: number; results: SelfCheckResult[] } {
  const results = runSolverSelfChecks();
  return { total: results.length, passed: results.filter((r) => r.passed).length, results };
}
