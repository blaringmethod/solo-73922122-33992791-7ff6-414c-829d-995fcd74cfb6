// @vitest-environment happy-dom
/**
 * 复核窗页面（review.html 入口 reviewMain.ts）的 DOM 冒烟：
 * 用记录型假总线与可控假探测器走一遍——
 * 首版自动上屏 → 新版挂起 → 接收切换 → 失败指出哪一片且旧版继续 → 前一份作废。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mountReviewPage, type Prober, type ReviewPageHandle } from '../src/reviewMain';
import type { ReviewBus, ReviewBusMessage, ReviewSubmission } from '../src/reviewProtocol';

class FakeBus implements ReviewBus {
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

let seq = 0;
function makeSub(version: number, over: Partial<ReviewSubmission> = {}): ReviewSubmission {
  seq += 1;
  return {
    id: `ui-sub-${version}-${seq}`,
    version,
    sentAt: new Date(2026, 11, 4, 10, 30, version).toISOString(),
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
        { id: `s${version}-1`, start: 0, end: 4, corner: 'tl', tier: 0 },
        { id: `s${version}-2`, start: 4, end: 8, corner: 'br', tier: 1 },
      ],
    },
    ...over,
  };
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

type RecordingProber = Prober & { calls: ReviewSubmission[] };

function okProber(): RecordingProber {
  const calls: ReviewSubmission[] = [];
  const fn = (async (sub: ReviewSubmission) => {
    calls.push(sub);
    return { ok: true as const, mainUrl: `blob:main-v${sub.version}`, signUrl: `blob:sign-v${sub.version}` };
  }) as RecordingProber;
  fn.calls = calls;
  return fn;
}

describe('复核窗页面（happy-dom）', () => {
  let bus: FakeBus;
  let probe: RecordingProber;
  let root: HTMLDivElement;
  let handle: ReviewPageHandle | null;

  const $ = (id: string) => root.querySelector(`#${id}`) as HTMLElement;

  function mountWith(p: Prober): void {
    handle?.destroy();
    document.body.innerHTML = '<div id="app"></div>';
    root = document.getElementById('app') as HTMLDivElement;
    bus = new FakeBus();
    handle = mountReviewPage(root, { bus, probe: p });
  }

  beforeEach(() => {
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as unknown as typeof cancelAnimationFrame;
    handle = null;
    probe = okProber();
    mountWith(probe);
  });

  afterEach(() => {
    handle?.destroy();
    handle = null;
  });

  it('挂载后广播 review-ready，空状态与说明就绪', () => {
    expect(bus.sent.some((m) => m.type === 'review-ready')).toBe(true);
    expect(($('rvEmpty') as HTMLElement).hidden).toBe(false);
    expect($('rvVersionBox').textContent).toContain('尚未接收');
    expect(($('rvPending') as HTMLElement).hidden).toBe(true);
  });

  it('第一版自动上屏：版本信息、两段视频源、小窗排法一起就位', async () => {
    bus.emit({ type: 'submission', payload: makeSub(1) });
    await flush();

    expect(probe.calls.length).toBe(1);
    expect(handle!.session.current?.version).toBe(1);
    expect(($('rvEmpty') as HTMLElement).hidden).toBe(true);
    expect($('rvVersionBadge').textContent).toBe('v1');
    expect($('rvVersionBox').textContent).toContain('main-v1.mp4');
    expect($('rvVersionBox').textContent).toContain('sign-v1.mp4');
    expect(handle!.video.getAttribute('src')).toBe('blob:main-v1');
    expect(handle!.signVideo.getAttribute('src')).toBe('blob:sign-v1');

    // 元数据到达后：切到片头、进度条/刻度/小窗按排法就位
    Object.defineProperty(handle!.video, 'duration', { configurable: true, value: 8 });
    handle!.video.dispatchEvent(new Event('loadedmetadata'));
    expect(handle!.video.currentTime).toBe(0);
    expect(($('rvRange') as HTMLInputElement).max).toBe('8');
    expect($('rvTicks').children.length).toBe(1);

    const pip = $('rvPipBox') as HTMLElement;
    expect(pip.hidden).toBe(false);
    expect(pip.dataset.corner).toBe('tl');
    expect(parseFloat(pip.style.width)).toBeCloseTo((461 / 1920) * 100, 2);
    expect($('rvShotInfo').textContent).toContain('镜头 1/2');

    // 复核员自行拖进度到第二镜头：小窗切到该镜头的角/档
    handle!.video.currentTime = 5;
    ($('rvRange') as HTMLInputElement).value = '5';
    $('rvRange').dispatchEvent(new Event('input'));
    expect(pip.dataset.corner).toBe('br');
    expect(pip.dataset.tier).toBe('1');
  });

  it('再送一版：挂起提示，当前版本照常；点接收且首帧探测通过才切到新版片头', async () => {
    bus.emit({ type: 'submission', payload: makeSub(1) });
    await flush();
    handle!.video.currentTime = 3.2;

    bus.emit({ type: 'submission', payload: makeSub(2) });
    await flush();

    // 新版挂起：不触发探测，当前版本与播放位置不变
    expect(probe.calls.length).toBe(1);
    expect(handle!.session.current?.version).toBe(1);
    expect(handle!.video.getAttribute('src')).toBe('blob:main-v1');
    expect(handle!.video.currentTime).toBe(3.2);
    expect(($('rvPending') as HTMLElement).hidden).toBe(false);
    expect($('rvPendingTitle').textContent).toContain('收到新版 v2');
    expect($('rvPendingDetail').textContent).toContain('v1');
    const acceptBtn = $('rvAcceptBtn') as HTMLButtonElement;
    expect(acceptBtn.disabled).toBe(false);
    expect(acceptBtn.textContent).toContain('接收并切换到 v2');

    // 点接收：探测通过后切到新版片头
    acceptBtn.click();
    await flush();
    expect(probe.calls.length).toBe(2);
    expect(probe.calls[1].version).toBe(2);
    expect(handle!.session.current?.version).toBe(2);
    expect(handle!.video.getAttribute('src')).toBe('blob:main-v2');
    expect(handle!.signVideo.getAttribute('src')).toBe('blob:sign-v2');
    expect(($('rvPending') as HTMLElement).hidden).toBe(true);
    expect($('rvVersionBadge').textContent).toBe('v2');
    Object.defineProperty(handle!.video, 'duration', { configurable: true, value: 8 });
    handle!.video.dispatchEvent(new Event('loadedmetadata'));
    expect(handle!.video.currentTime).toBe(0); // 切到新版片头
  });

  it('第一版就读不出：指出是哪一片，并提示没有可回退的旧版', async () => {
    mountWith(async () => ({ ok: false, failed: ['sign'] }));
    bus.emit({ type: 'submission', payload: makeSub(1) });
    await flush();

    expect(($('rvError') as HTMLElement).hidden).toBe(false);
    expect($('rvErrorTitle').textContent).toContain('手语参考片（sign-v1.mp4）');
    expect($('rvErrorDetail').textContent).toContain('没有可回退');
    expect(handle!.session.current).toBeNull();
    expect(($('rvEmpty') as HTMLElement).hidden).toBe(false);
  });

  it('换版时原片读不出：指出是原片，旧版按原来的播放状态继续', async () => {
    const mixed: RecordingProber = (async (sub: ReviewSubmission) => {
      (mixed.calls ||= []).push(sub);
      if (sub.version === 2) return { ok: false as const, failed: ['main' as const] };
      return { ok: true as const, mainUrl: 'blob:main-v1', signUrl: 'blob:sign-v1' };
    }) as RecordingProber;
    mixed.calls = [];
    mountWith(mixed);

    bus.emit({ type: 'submission', payload: makeSub(1) });
    await flush();
    await handle!.video.play(); // 复核员正在播放旧版
    expect(handle!.video.paused).toBe(false);

    bus.emit({ type: 'submission', payload: makeSub(2) });
    await flush();
    ($('rvAcceptBtn') as HTMLButtonElement).click();
    await flush();

    expect($('rvErrorTitle').textContent).toContain('原片（main-v2.mp4）');
    expect($('rvErrorDetail').textContent).toContain('继续播放 v1');
    expect(handle!.session.current?.version).toBe(1);
    // 旧版元素未被触碰：源不变、播放状态不变
    expect(handle!.video.getAttribute('src')).toBe('blob:main-v1');
    expect(handle!.video.paused).toBe(false);
    expect(($('rvPending') as HTMLElement).hidden).toBe(true);
  });

  it('等换版时又收到送审：前一份作废，接收的是最新一份', async () => {
    bus.emit({ type: 'submission', payload: makeSub(1) });
    await flush();

    bus.emit({ type: 'submission', payload: makeSub(2) });
    await flush();
    bus.emit({ type: 'submission', payload: makeSub(3) });
    await flush();

    expect(handle!.session.pending?.version).toBe(3);
    expect($('rvPendingTitle').textContent).toContain('v3');

    ($('rvAcceptBtn') as HTMLButtonElement).click();
    await flush();
    expect(probe.calls[probe.calls.length - 1].version).toBe(3);
    expect(handle!.session.current?.version).toBe(3);
  });

  it('重复投递同一版（补发）被忽略，不会重复探测', async () => {
    const v1 = makeSub(1);
    bus.emit({ type: 'submission', payload: v1 });
    await flush();
    bus.emit({ type: 'submission', payload: v1 });
    await flush();
    expect(probe.calls.length).toBe(1);
    expect(handle!.session.current?.version).toBe(1);
  });
});
