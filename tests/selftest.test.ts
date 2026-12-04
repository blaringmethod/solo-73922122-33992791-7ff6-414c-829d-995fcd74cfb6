import { describe, expect, it } from 'vitest';
import { runSolverSelfChecks } from '../src/selftest';

/** 页面「算法自检」面板与自动化测试共用的场景必须全部通过 */
describe('应用内自检场景', () => {
  it('6 个确定性场景全部通过，含锁定后无解', () => {
    const results = runSolverSelfChecks();
    const failed = results.filter((r) => !r.passed);
    for (const r of results) {
      // 输出便于在 CI 日志中核对
      console.log(`[selfcheck] ${r.passed ? 'PASS' : 'FAIL'} ${r.name} — ${r.detail}`);
    }
    expect(results.length).toBe(6);
    expect(failed).toEqual([]);
    const lockCase = results.find((r) => r.name.includes('锁定后无解'));
    expect(lockCase?.passed).toBe(true);
  });
});
