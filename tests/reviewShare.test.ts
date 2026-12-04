/**
 * 剪辑窗送审侧：前置条件、快照自包含（深拷贝）、版本递增、review-ready 补发。
 */
import { describe, expect, it } from 'vitest';
import { ProofStore } from '../src/store';
import {
  ReviewShareSession,
  buildReviewSubmission,
  reviewBlockReason,
} from '../src/reviewShare';
import type { ReviewBus, ReviewBusMessage } from '../src/reviewProtocol';

class RecordingBus implements ReviewBus {
  sent: ReviewBusMessage[] = [];
  private listeners = new Set<(m: ReviewBusMessage) => void>();
  post(m: ReviewBusMessage): void {
    this.sent.push(m);
  }
  listen(fn: (m: ReviewBusMessage) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  emit(m: ReviewBusMessage): void {
    for (const fn of this.listeners) fn(m);
  }
  close(): void {}
}

const blobs = {
  main: new Blob(['main'], { type: 'video/mp4' }),
  sign: new Blob(['sign'], { type: 'video/mp4' }),
};

function readyStore(): ProofStore {
  const store = new ProofStore();
  store.loadMedia({ name: 'main.mp4', url: 'blob:main', width: 1920, height: 1080, duration: 12 });
  store.setSignVideo('sign.mp4', 'blob:sign', false);
  return store;
}

describe('送审前置条件 reviewBlockReason', () => {
  it('原片 / 手语参考片 / 排法缺一不可', () => {
    const store = new ProofStore();
    expect(reviewBlockReason(store.state)).toContain('原片');

    store.loadMedia({ name: 'm.mp4', url: 'blob:m', width: 1920, height: 1080, duration: 12 });
    expect(reviewBlockReason(store.state)).toContain('手语');

    store.setSignVideo('s.mp4', 'blob:s', false);
    expect(reviewBlockReason(store.state)).toBeNull();

    // 制造无解：全屏保留区
    const shot = store.state.shots[0];
    store.setPreserveRect(shot.id, { x: 0, y: 0, w: 1920, h: 1080 });
    expect(store.state.plan).toBeNull();
    expect(reviewBlockReason(store.state)).toContain('无解');
  });
});

describe('送审快照 buildReviewSubmission', () => {
  it('带上当时的排法（每镜头角/档）与两段 MP4 引用', () => {
    const store = readyStore();
    store.splitShotAt(store.state.shots[0].id, 4);
    store.splitShotAt(store.state.shots[1].id, 8);
    const sub = buildReviewSubmission(store.state, blobs, 1, new Date('2026-12-04T10:00:00Z'));

    expect(sub.version).toBe(1);
    expect(sub.mainName).toBe('main.mp4');
    expect(sub.signName).toBe('sign.mp4');
    expect(sub.mainBlob).toBe(blobs.main);
    expect(sub.signBlob).toBe(blobs.sign);
    expect(sub.layout.shots.length).toBe(3);
    expect(sub.layout.frameWidth).toBe(1920);
    expect(sub.layout.adjustments).toBe(store.state.plan!.adjustments);
    // 每个镜头的快照角/档与当时排法一致
    store.state.plan!.assignments.forEach((a, i) => {
      expect(sub.layout.shots[i].corner).toBe(a.corner);
      expect(sub.layout.shots[i].tier).toBe(a.tier);
    });
  });

  it('快照是自包含深拷贝：之后改排/改规格/换片都不影响已送出版本', () => {
    const store = readyStore();
    store.splitShotAt(store.state.shots[0].id, 4);
    const sub = buildReviewSubmission(store.state, blobs, 1);
    const snapshotJson = JSON.stringify(sub.layout);
    const firstShotId = sub.layout.shots[0].id;

    // 剪辑窗继续操作：改档尺寸、改保留区、锁定、再切分、甚至换新片
    store.setTierSize(0, 'width', 300);
    store.setPreserveRect(firstShotId, { x: 0, y: 900, w: 1920, h: 180 });
    store.setLockedChoice(firstShotId, { corner: 'br', tier: 1 });
    store.splitShotAt(store.state.shots[1].id, 6);
    store.loadMedia({ name: 'other.mp4', url: 'blob:other', width: 1280, height: 720, duration: 5 });

    expect(JSON.stringify(sub.layout)).toBe(snapshotJson);
    expect(sub.mainName).toBe('main.mp4');
    expect(sub.layout.shots.length).toBe(2);
  });
});

describe('送审会话 ReviewShareSession', () => {
  it('版本号从 1 递增，每次送审都发出 submission 消息', () => {
    const bus = new RecordingBus();
    const session = new ReviewShareSession({ bus, now: () => new Date('2026-12-04T10:00:00Z') });
    const store = readyStore();

    const s1 = session.send(store.state, blobs);
    const s2 = session.send(store.state, blobs);
    expect(s1.version).toBe(1);
    expect(s2.version).toBe(2);
    expect(s1.id).not.toBe(s2.id);
    expect(bus.sent.filter((m) => m.type === 'submission').length).toBe(2);
    expect(session.lastSent).toBe(s2);
    session.destroy();
  });

  it('复核窗广播 review-ready 时补发最近一版；未送过则不补发', () => {
    const bus = new RecordingBus();
    const session = new ReviewShareSession({ bus });
    const store = readyStore();

    bus.emit({ type: 'review-ready' });
    expect(bus.sent.length).toBe(0);

    const s1 = session.send(store.state, blobs);
    expect(bus.sent.length).toBe(1);

    bus.emit({ type: 'review-ready' });
    expect(bus.sent.length).toBe(2);
    const last = bus.sent[1];
    expect(last.type).toBe('submission');
    if (last.type === 'submission') expect(last.payload.id).toBe(s1.id);
    session.destroy();
  });

  it('前置条件不满足时拒绝送审', () => {
    const bus = new RecordingBus();
    const session = new ReviewShareSession({ bus });
    const store = new ProofStore();
    expect(() => session.send(store.state, blobs)).toThrow();
    expect(bus.sent.length).toBe(0);
    session.destroy();
  });
});
