// @vitest-environment happy-dom
/**
 * 整页 DOM 冒烟：真实挂载 main.ts（含样式导入、所有视图接线），
 * 在 happy-dom 中走一遍任务核心交互：
 * 载入 MP4 元数据 -> 卡片渲染排法 -> 锁定 -> 制造锁定冲突 ->
 * 横幅/卡片指出最早镜头、PiP 撤下 -> 定位 -> 解锁/提预算恢复。
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { mountApp, type AppHandle } from '../src/main';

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

describe('校样页整页挂载与核心交互（happy-dom）', () => {
  let handle: AppHandle;
  let root: HTMLDivElement;

  beforeAll(() => {
    // happy-dom 没有真实布局/Canvas/RAF，打桩到“可挂载、可接线”即可
    HTMLCanvasElement.prototype.getContext = (() => makeCtxMock()) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    class ResizeObserverMock {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    globalThis.requestAnimationFrame = (() => 1) as unknown as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = (() => {}) as unknown as typeof cancelAnimationFrame;

    document.body.innerHTML = '<div id="app"></div>';
    root = document.getElementById('app') as HTMLDivElement;
    handle = mountApp(root);
  });

  it('骨架、顶栏、自检面板（6 项全过）与空状态正确渲染', () => {
    expect(document.querySelector('.brand-text h1')?.textContent).toContain('手语小窗校样台');
    expect(document.querySelectorAll('.selfcheck-item.pass').length).toBe(6);
    expect(document.querySelectorAll('.selfcheck-item.fail').length).toBe(0);
    expect(document.getElementById('statusTitle')?.textContent).toBe('等待打开短片');
    expect(document.getElementById('shotList')?.children.length).toBe(0);
    expect(document.getElementById('emptyState')?.hasAttribute('hidden')).toBe(false);
  });

  it('载入媒体后渲染镜头卡片、规格值、成功横幅与 PiP 位置', () => {
    // 走真实接线：点「载入内置示例」-> 设置 video.src -> 模拟浏览器 loadedmetadata
    const video = handle.player.video;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
    Object.defineProperty(video, 'duration', { configurable: true, value: 12 });
    (document.getElementById('emptySampleBtn') as HTMLButtonElement).click();
    video.dispatchEvent(new Event('loadedmetadata'));

    expect(handle.store.state.hasVideo).toBe(true);
    expect(handle.store.state.videoName).toContain('sample');
    expect(document.getElementById('emptyState')?.hasAttribute('hidden')).toBe(true);
    expect(document.querySelectorAll('.shot-card').length).toBe(1);
    expect((document.getElementById('tierW0') as HTMLInputElement).value).toBe('461');
    expect((document.getElementById('tierH1') as HTMLInputElement).value).toBe('162');

    const banner = document.getElementById('statusBanner')!;
    expect(banner.classList.contains('status-ok')).toBe(true);
    expect(document.getElementById('statusTitle')?.textContent).toContain('可排：1 个镜头');

    const pipBox = document.getElementById('pipBox') as HTMLElement;
    expect(pipBox.hidden).toBe(false);
    expect(parseFloat(pipBox.style.width)).toBeCloseTo((461 / 1920) * 100, 2);
    expect(pipBox.dataset.corner).toBe('tl');
  });

  it('点击卡片锁定按钮会捕获当前排法并标记已锁定', () => {
    const card = document.querySelector('.shot-card') as HTMLElement;
    const lockBtn = card.querySelector('.lock-btn') as HTMLButtonElement;
    lockBtn.click();

    expect(handle.store.state.shots[0].lock).toEqual({ corner: 'tl', tier: 0 });
    expect(card.dataset.locked).toBe('true');
    expect(lockBtn.textContent).toContain('已锁定');
    // 锁定后的角位分段按钮变为可点且反映锁定值
    const tlBtn = card.querySelector('.seg-btn[data-corner="tl"]') as HTMLButtonElement;
    expect(tlBtn.disabled).toBe(false);
    expect(tlBtn.classList.contains('is-pressed')).toBe(true);
  });

  it('锁定冲突无解：横幅与最早镜头卡片报错、PiP 撤下；定位与解锁恢复可用', () => {
    const store = handle.store;
    const [first] = store.state.shots;
    store.splitShotAt(first.id, 4);
    store.splitShotAt(store.state.shots[1].id, 8);
    const ids = store.state.shots.map((s) => s.id);
    for (const s of store.state.shots) {
      store.setPreserveRect(s.id, { x: 900, y: 500, w: 120, h: 80 });
    }
    store.setMaxAdjustments(0);
    store.setLockedChoice(ids[0], { corner: 'tl', tier: 0 });
    store.setLockedChoice(ids[2], { corner: 'br', tier: 1 });

    // 状态层
    expect(store.state.plan).toBeNull();
    expect(store.state.diagnosis?.earliestShotIndex).toBe(2);
    expect(store.state.shots[0].lock).not.toBeNull();
    expect(store.state.shots[2].lock).not.toBeNull();

    // 横幅
    const banner = document.getElementById('statusBanner')!;
    expect(banner.classList.contains('status-bad')).toBe(true);
    expect(document.getElementById('statusTitle')?.textContent).toContain('镜头 3');
    const locateBtn = document.getElementById('locateFailBtn') as HTMLButtonElement;
    expect(locateBtn.hidden).toBe(false);
    const raiseBtn = document.getElementById('raiseBudgetBtn') as HTMLButtonElement;
    expect(raiseBtn.hidden).toBe(false);
    expect(raiseBtn.textContent).toContain('1 次');

    // 最早镜头卡片高亮 + 错误文案
    const earliestCard = document.querySelector('.shot-card[data-earliest="true"]') as HTMLElement;
    expect(earliestCard?.dataset.id).toBe(ids[2]);
    const errorEl = earliestCard.querySelector('.card-error') as HTMLElement;
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toContain('最早排不下去');

    // PiP 预览已撤下
    expect((document.getElementById('pipBox') as HTMLElement).hidden).toBe(true);

    // 点「定位最早失败镜头」：选中并跳到该镜头入点 8s、暂停
    locateBtn.click();
    expect(store.state.activeShotId).toBe(ids[2]);
    expect(handle.player.video.currentTime).toBeCloseTo(8, 2);
    expect(handle.player.video.paused).toBe(true);

    // 在最早镜头卡片上点锁定按钮（已锁定 -> 解锁），排法恢复、PiP 回来
    const card3 = document.querySelectorAll('.shot-card')[2] as HTMLElement;
    (card3.querySelector('.lock-btn') as HTMLButtonElement).click();
    expect(store.state.diagnosis).toBeNull();
    expect(store.state.plan).not.toBeNull();
    expect(banner.classList.contains('status-ok')).toBe(true);
    expect((document.getElementById('pipBox') as HTMLElement).hidden).toBe(false);
  });

  it('横幅「提高预算」按钮把上限提到最少需要值并恢复排法', () => {
    const store = handle.store;
    const ids = store.state.shots.map((s) => s.id);
    store.setMaxAdjustments(0);
    store.setLockedChoice(ids[2], { corner: 'br', tier: 1 });
    // ids[0] 仍锁定 tl·档0；ids[2] 重新锁定为 br·档1，预算 0 无解
    expect(store.state.diagnosis?.earliestShotIndex).toBe(2);

    const raiseBtn = document.getElementById('raiseBudgetBtn') as HTMLButtonElement;
    raiseBtn.click();
    expect(store.state.maxAdjustments).toBe(1);
    expect(store.state.plan).not.toBeNull();
    expect((document.getElementById('budgetInput') as HTMLInputElement).value).toBe('1');
    expect(document.getElementById('statusBanner')?.classList.contains('status-ok')).toBe(true);
  });
});
