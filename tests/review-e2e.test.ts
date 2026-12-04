// @vitest-environment happy-dom
/**
 * 送审 → 复核 → 换版 的端到端走查（同一浏览器两个窗口的等效模拟）：
 * 同一文档挂载剪辑窗（main.ts）与复核窗（reviewMain.ts），
 * 用回环总线连接，验证任务要求的完整链路：
 * 齐备后送审 → 复核窗自动上屏 → 剪辑窗改排后再送 → 复核窗挂起 →
 * 点接收切到新版片头 → 剪辑窗换片后复核窗已接收版本不受影响。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mountApp, type AppHandle } from '../src/main';
import { mountReviewPage, type ReviewPageHandle } from '../src/reviewMain';
import { loopbackBusPair } from '../src/reviewProtocol';

function makeCtxMock(): CanvasRenderingContext2D {
  return {
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    fillRect: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    arcTo: vi.fn(),
    closePath: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 120 })),
    setLineDash: vi.fn(),
  } as unknown as CanvasRenderingContext2D;
}

const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('送审与换版端到端（剪辑窗 + 复核窗）', () => {
  let editor: AppHandle;
  let review: ReviewPageHandle;
  let openedWindows: number;

  const rv$ = (id: string) => document.querySelector(`#reviewApp #${id}`) as HTMLElement;

  beforeEach(() => {
    HTMLCanvasElement.prototype.getContext = (() => makeCtxMock()) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    class ResizeObserverMock {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as unknown as typeof cancelAnimationFrame;

    document.body.innerHTML = '<div id="editorApp"></div><div id="reviewApp"></div>';
    const [editorBus, reviewBus] = loopbackBusPair();
    openedWindows = 0;

    editor = mountApp(document.getElementById('editorApp') as HTMLElement, {
      reviewBus: editorBus,
      openReviewWindow: () => {
        openedWindows += 1;
        return true;
      },
      resolveBlobs: async () => ({
        main: new Blob(['main-bytes'], { type: 'video/mp4' }),
        sign: new Blob(['sign-bytes'], { type: 'video/mp4' }),
      }),
    });
    review = mountReviewPage(document.getElementById('reviewApp') as HTMLElement, {
      bus: reviewBus,
      probe: async (sub) => ({
        ok: true,
        mainUrl: `blob:review-main-v${sub.version}`,
        signUrl: `blob:review-sign-v${sub.version}`,
      }),
    });
  });

  afterEach(() => {
    review.destroy();
  });

  function loadSampleInEditor(): void {
    const video = editor.player.video;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
    Object.defineProperty(video, 'duration', { configurable: true, value: 12 });
    (document.getElementById('emptySampleBtn') as HTMLButtonElement).click();
    video.dispatchEvent(new Event('loadedmetadata'));
  }

  it('齐备才放行送审；送审后复核窗自动上屏', async () => {
    const sendBtn = document.getElementById('sendReviewBtn') as HTMLButtonElement;
    expect(sendBtn.disabled).toBe(true); // 原片未开

    loadSampleInEditor();
    expect(sendBtn.disabled).toBe(true); // 手语参考片未载
    expect(sendBtn.title).toContain('手语');

    editor.store.setSignVideo('sign.mp4', 'blob:sign', false);
    expect(sendBtn.disabled).toBe(false); // 原片+手语片+排法齐备

    sendBtn.click();
    await flush();

    expect(openedWindows).toBe(1); // 复核窗被打开/聚焦
    expect(review.session.current?.version).toBe(1);
    expect((rv$('rvEmpty') as HTMLElement).hidden).toBe(true);
    expect(rv$('rvVersionBadge').textContent).toBe('v1');
    expect(rv$('rvVersionBox').textContent).toContain('sign.mp4');
    expect(review.video.getAttribute('src')).toBe('blob:review-main-v1');
    expect(review.signVideo.getAttribute('src')).toBe('blob:review-sign-v1');
    // 复核窗收到的快照与剪辑窗当时排法一致
    expect(review.session.current?.layout.shots.length).toBe(1);
    expect(review.session.current?.layout.frameWidth).toBe(1920);
  });

  it('改排后再送：复核窗挂起新版，点接收才连同排法切到新版片头', async () => {
    loadSampleInEditor();
    editor.store.setSignVideo('sign.mp4', 'blob:sign', false);
    (document.getElementById('sendReviewBtn') as HTMLButtonElement).click();
    await flush();
    expect(review.session.current?.version).toBe(1);

    // 剪辑窗改排：切出两个镜头并锁定不同角（底部通栏字幕带会挡住下两角，故锁上两角）
    const first = editor.store.state.shots[0];
    editor.store.splitShotAt(first.id, 4);
    editor.store.setLockedChoice(editor.store.state.shots[0].id, { corner: 'tl', tier: 0 });
    editor.store.setLockedChoice(editor.store.state.shots[1].id, { corner: 'tr', tier: 1 });

    (document.getElementById('sendReviewBtn') as HTMLButtonElement).click();
    await flush();

    // 复核窗：v2 挂起，v1 照常
    expect(review.session.current?.version).toBe(1);
    expect(review.session.pending?.version).toBe(2);
    expect((rv$('rvPending') as HTMLElement).hidden).toBe(false);
    expect(rv$('rvPendingTitle').textContent).toContain('v2');
    expect(review.video.getAttribute('src')).toBe('blob:review-main-v1');

    // 点接收：切到新版，排法是两个镜头的新版
    (rv$('rvAcceptBtn') as HTMLButtonElement).click();
    await flush();
    expect(review.session.current?.version).toBe(2);
    expect(review.session.current?.layout.shots.length).toBe(2);
    expect(review.session.current?.layout.shots[1].corner).toBe('tr');
    expect(review.video.getAttribute('src')).toBe('blob:review-main-v2');
    Object.defineProperty(review.video, 'duration', { configurable: true, value: 12 });
    review.video.dispatchEvent(new Event('loadedmetadata'));
    expect(review.video.currentTime).toBe(0); // 新版片头
    expect(rv$('rvVersionBadge').textContent).toBe('v2');
    expect(rv$('rvVersionBox').querySelectorAll('.review-shot-list li').length).toBe(2);
  });

  it('剪辑窗换片/改排后，复核窗已接收的版本不受影响', async () => {
    loadSampleInEditor();
    editor.store.setSignVideo('sign.mp4', 'blob:sign', false);
    (document.getElementById('sendReviewBtn') as HTMLButtonElement).click();
    await flush();
    const receivedLayout = JSON.stringify(review.session.current!.layout);
    const receivedSrc = review.video.getAttribute('src');

    // 剪辑窗继续大改：改规格、切镜头、最后直接换一部片子
    editor.store.setTierSize(0, 'width', 300);
    editor.store.splitShotAt(editor.store.state.shots[0].id, 4);
    editor.store.loadMedia({ name: 'other.mp4', url: 'blob:other', width: 1280, height: 720, duration: 5 });

    // 复核窗已接收的 v1 原样保留
    expect(JSON.stringify(review.session.current!.layout)).toBe(receivedLayout);
    expect(review.video.getAttribute('src')).toBe(receivedSrc);
    expect(review.session.current?.layout.frameWidth).toBe(1920);
    expect(rv$('rvVersionBadge').textContent).toBe('v1');
  });
});
