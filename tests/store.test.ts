import { describe, expect, it } from 'vitest';
import { ProofStore, shotAtTime } from '../src/store';

function freshStore(): ProofStore {
  const store = new ProofStore();
  store.loadMedia({
    name: 'unit-sample.mp4',
    url: 'unit-sample.mp4',
    width: 1920,
    height: 1080,
    duration: 12,
  });
  return store;
}

describe('ProofStore 状态语义', () => {
  it('载入媒体后初始化单镜头、两档原片像素尺寸与默认字幕保留带', () => {
    const s = freshStore();
    expect(s.state.hasVideo).toBe(true);
    expect(s.state.shots).toHaveLength(1);
    expect(s.state.frameWidth).toBe(1920);
    expect(s.state.tiers[0].width).toBe(461);
    expect(s.state.tiers[1].height).toBe(162);
    expect(s.state.shots[0].preserve).toEqual({ x: 0, y: 950, w: 1920, h: 130 });
    // 默认预算 3，单镜头必然可排
    expect(s.state.plan?.ok).toBe(true);
    expect(s.state.diagnosis).toBeNull();
  });

  it('切分镜头：切点正确、新镜头继承保留区且无锁定', () => {
    const s = freshStore();
    const first = s.state.shots[0];
    const newId = s.splitShotAt(first.id, 4);
    expect(newId).not.toBeNull();
    expect(s.state.shots).toHaveLength(2);
    expect(s.state.shots[0].end).toBe(4);
    expect(s.state.shots[1].start).toBe(4);
    expect(s.state.shots[1].end).toBe(12);
    expect(s.state.shots[1].preserve).toEqual(first.preserve);
    expect(s.state.shots[1].lock).toBeNull();
    // 太贴近端点的切分被拒绝
    expect(s.splitShotAt(s.state.shots[1].id, 11.95)).toBeNull();
  });

  it('删除镜头会把时间区间并入相邻镜头，且至少保留一个', () => {
    const s = freshStore();
    const a = s.state.shots[0];
    s.splitShotAt(a.id, 4);
    s.splitShotAt(s.state.shots[1].id, 8);
    expect(s.state.shots).toHaveLength(3);
    const middleId = s.state.shots[1].id;
    expect(s.deleteShot(middleId)).toBe(true);
    expect(s.state.shots).toHaveLength(2);
    expect(s.state.shots[0].end).toBe(8); // 吸收被删镜头出点
    expect(s.deleteShot(s.state.shots[0].id)).toBe(true);
    expect(s.deleteShot(s.state.shots[0].id)).toBe(false); // 最后一个不可删
  });

  it('锁定当前排法会捕获该镜头的角/档，并以锁定为硬约束重排', () => {
    const s = freshStore();
    const id = s.state.shots[0].id;
    const planAssignment = s.state.plan!.assignments[0];
    expect(s.lockCurrentAssignment(id)).toBe(true);
    expect(s.state.shots[0].lock).toEqual({
      corner: planAssignment.corner,
      tier: planAssignment.tier,
    });
    expect(s.state.plan).not.toBeNull();
    expect(s.state.plan!.assignments[0]).toEqual(s.state.shots[0].lock);
  });

  it('核心流程：锁定冲突导致无解时保留锁定、撤下旧排法并记录最早镜头', () => {
    const s = freshStore();
    const [first] = s.state.shots;
    s.splitShotAt(first.id, 4);
    s.splitShotAt(s.state.shots[1].id, 8);
    const ids = s.state.shots.map((x) => x.id);
    // 用中心小保留区排除几何因素
    for (const shot of s.state.shots) {
      s.setPreserveRect(shot.id, { x: 900, y: 500, w: 120, h: 80 });
    }
    s.setMaxAdjustments(0);
    expect(s.state.plan).not.toBeNull(); // 无锁定、预算 0：同角同档可排

    s.setLockedChoice(ids[0], { corner: 'tl', tier: 0 });
    s.setLockedChoice(ids[2], { corner: 'br', tier: 1 });

    expect(s.state.plan).toBeNull(); // 旧排法已撤下
    expect(s.state.diagnosis).not.toBeNull();
    expect(s.state.diagnosis?.earliestShotIndex).toBe(2);
    expect(s.state.diagnosis?.earliestShotId).toBe(ids[2]);
    // 锁定原样保留
    expect(s.state.shots[0].lock).toEqual({ corner: 'tl', tier: 0 });
    expect(s.state.shots[2].lock).toEqual({ corner: 'br', tier: 1 });

    // 改保留区同样触发重排；把冲突锁定对应的保留区挪开无济于事（预算冲突），
    // 但解锁后立即恢复
    s.unlockShot(ids[2]);
    expect(s.state.plan).not.toBeNull();
    expect(s.state.diagnosis).toBeNull();
  });

  it('修改保留区后重排；若新保留区封死锁定项则给出 geometry 诊断', () => {
    const s = freshStore();
    const id = s.state.shots[0].id;
    s.lockCurrentAssignment(id);
    const locked = s.state.shots[0].lock!;
    // 找到锁定小窗所在区域，用全屏保留区覆盖
    s.setPreserveRect(id, { x: 0, y: 0, w: 1920, h: 1080 });
    expect(s.state.plan).toBeNull();
    expect(s.state.diagnosis?.kind).toBe('geometry');
    expect(s.state.shots[0].lock).toEqual(locked);
  });

  it('预算/规格变更立即重算', () => {
    const s = freshStore();
    s.setMaxAdjustments(0);
    expect(s.state.plan?.adjustments).toBe(0);
    s.setTierSize(0, 'width', 100);
    s.setTierSize(0, 'height', 100);
    expect(s.state.tiers[0].width).toBe(100);
    expect(s.state.tiers[0].height).toBe(100);
  });

  it('shotAtTime 左闭右开并在越界时回退最近镜头', () => {
    const s = freshStore();
    const [a] = s.state.shots;
    s.splitShotAt(a.id, 4);
    const shots = s.state.shots;
    expect(shotAtTime(shots, 0)?.id).toBe(shots[0].id);
    expect(shotAtTime(shots, 4)?.id).toBe(shots[1].id);
    expect(shotAtTime(shots, 11.99)?.id).toBe(shots[1].id);
  });
});
