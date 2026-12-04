/**
 * 复核窗版本状态机：送审接收、待接收挂起、接收切换、失败回退、作废语义。
 */
import { describe, expect, it } from 'vitest';
import { ReviewSession } from '../src/reviewSession';
import type { ReviewSubmission } from '../src/reviewProtocol';

let seq = 0;
function makeSub(version: number, over: Partial<ReviewSubmission> = {}): ReviewSubmission {
  seq += 1;
  return {
    id: `sub-${version}-${seq}`,
    version,
    sentAt: new Date(2026, 0, 1, 12, 0, version).toISOString(),
    mainName: `main-v${version}.mp4`,
    signName: `sign-v${version}.mp4`,
    mainBlob: new Blob([`main-${version}`], { type: 'video/mp4' }),
    signBlob: new Blob([`sign-${version}`], { type: 'video/mp4' }),
    layout: {
      frameWidth: 1920,
      frameHeight: 1080,
      edgeMargin: 22,
      tiers: [
        { id: 0, label: '档一', width: 461, height: 259 },
        { id: 1, label: '档二', width: 288, height: 162 },
      ],
      adjustments: 1,
      maxAdjustments: 3,
      shots: [
        { id: 's1', start: 0, end: 4, corner: 'tl', tier: 0 },
        { id: 's2', start: 4, end: 8, corner: 'tr', tier: 1 },
      ],
    },
    ...over,
  };
}

describe('复核窗版本状态机', () => {
  it('第一版直接开始切换；两路首帧都读到后成为当前版本', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    const r = s.receive(v1);
    expect(r.kind).toBe('auto-switch');
    expect(s.switching).toBe(v1);
    expect(s.current).toBeNull();

    expect(s.commitSwitch(v1)).toBe(true);
    expect(s.current).toBe(v1);
    expect(s.switching).toBeNull();
  });

  it('第一版读取失败：放弃该版，回到等待送审状态', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    s.receive(v1);
    expect(s.failSwitch(v1)).toBe(true);
    expect(s.current).toBeNull();
    expect(s.switching).toBeNull();
    // 下一版仍是「第一版」，照样自动切换
    const v2 = makeSub(2);
    expect(s.receive(v2).kind).toBe('auto-switch');
  });

  it('再送一版：挂起为待接收，当前版本照常；点接收才进入切换', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    s.receive(v1);
    s.commitSwitch(v1);

    const v2 = makeSub(2);
    const r = s.receive(v2);
    expect(r.kind).toBe('pending');
    expect(s.current).toBe(v1);
    expect(s.pending).toBe(v2);
    expect(s.switching).toBeNull();

    const accepted = s.accept();
    expect(accepted).toBe(v2);
    expect(s.pending).toBeNull();
    expect(s.switching).toBe(v2);
    expect(s.current).toBe(v1); // 切换期间旧版继续

    s.commitSwitch(v2);
    expect(s.current).toBe(v2);
  });

  it('等换版时又收到送审：前一份作废，新的一份仍要点接收', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    s.receive(v1);
    s.commitSwitch(v1);

    const v2 = makeSub(2);
    s.receive(v2);
    const v3 = makeSub(3);
    const r = s.receive(v3);
    expect(r.kind).toBe('pending');
    if (r.kind === 'pending') expect(r.replaced).toBe(v2); // 前一份作废
    expect(s.pending).toBe(v3);

    // 被作废的 v2 不会再被接收；accept 只认最新的 v3
    expect(s.accept()).toBe(v3);
    expect(s.switching).toBe(v3);
  });

  it('切换失败：放弃该版，旧版保持为当前版本', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    s.receive(v1);
    s.commitSwitch(v1);
    const v2 = makeSub(2);
    s.receive(v2);
    s.accept();

    expect(s.failSwitch(v2)).toBe(true);
    expect(s.current).toBe(v1); // 旧版继续
    expect(s.switching).toBeNull();
    expect(s.pending).toBeNull();
  });

  it('切换期间又收到送审：新作待接收；切换完成后仍需点接收', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    s.receive(v1);
    s.commitSwitch(v1);
    const v2 = makeSub(2);
    s.receive(v2);
    s.accept();

    const v3 = makeSub(3);
    const r = s.receive(v3);
    expect(r.kind).toBe('pending');
    expect(s.pending).toBe(v3);

    s.commitSwitch(v2);
    expect(s.current).toBe(v2);
    expect(s.pending).toBe(v3); // 仍要点接收
    expect(s.accept()).toBe(v3);
  });

  it('重复送审（同 id）被忽略：补发/重发不会打断当前状态', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    s.receive(v1);
    expect(s.receive(v1).kind).toBe('duplicate');
    s.commitSwitch(v1);
    expect(s.receive(v1).kind).toBe('duplicate');
    expect(s.current).toBe(v1);
    expect(s.pending).toBeNull();
  });

  it('没有待接收或正在切换时，accept 返回 null', () => {
    const s = new ReviewSession();
    expect(s.accept()).toBeNull();
    const v1 = makeSub(1);
    s.receive(v1); // 自动切换中
    expect(s.accept()).toBeNull();
  });

  it('提交/失败只对「在切的那一份」生效', () => {
    const s = new ReviewSession();
    const v1 = makeSub(1);
    const stray = makeSub(9);
    s.receive(v1);
    expect(s.commitSwitch(stray)).toBe(false);
    expect(s.failSwitch(stray)).toBe(false);
    expect(s.switching).toBe(v1);
  });
});
