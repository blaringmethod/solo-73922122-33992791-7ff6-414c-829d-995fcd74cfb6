/**
 * 送审/复核协议：剪辑窗与复核窗在同一浏览器内通过 BroadcastChannel 通信。
 *
 * 每次送审把「当时的两段 MP4 + 小窗排法」打成一份自包含快照：
 * 两段视频以 Blob 随消息结构化克隆传递，复核窗收到后自行创建 object URL，
 * 因此剪辑窗之后改排、换片甚至关闭，都不影响复核窗已接收的版本。
 */
import type { CornerId, SizeTier, TierId } from './solver';

export const REVIEW_CHANNEL = 'sign-pip-review-v1';
export const REVIEW_WINDOW_NAME = 'sign-pip-review';
export const REVIEW_PAGE_URL = 'review.html';

/** 送审快照里单个镜头的排法结论（复核窗只读展示用） */
export interface ReviewShotLayout {
  id: string;
  start: number;
  end: number;
  corner: CornerId;
  tier: TierId;
}

/** 小窗排法快照：复核窗按它在原片画面上摆放手语小窗 */
export interface ReviewLayout {
  frameWidth: number;
  frameHeight: number;
  edgeMargin: number;
  tiers: [SizeTier, SizeTier];
  adjustments: number;
  maxAdjustments: number;
  shots: ReviewShotLayout[];
}

/** 一次送审的完整载荷：当时的两段 MP4 + 当时的小窗排法 */
export interface ReviewSubmission {
  /** 全局唯一 id（去重用；剪辑窗重载后版本号会重新计数，id 不会撞） */
  id: string;
  /** 剪辑窗本次会话内的送审序号，从 1 开始 */
  version: number;
  /** 送审时刻（ISO 字符串） */
  sentAt: string;
  mainName: string;
  signName: string;
  mainBlob: Blob;
  signBlob: Blob;
  layout: ReviewLayout;
}

export type ReviewBusMessage =
  | { type: 'review-ready' }
  | { type: 'submission'; payload: ReviewSubmission };

/** 消息总线抽象：浏览器里是 BroadcastChannel，测试里是回环假总线 */
export interface ReviewBus {
  post(msg: ReviewBusMessage): void;
  listen(fn: (msg: ReviewBusMessage) => void): () => void;
  close(): void;
}

/** 真实 BroadcastChannel 总线（浏览器入口使用） */
export function broadcastBus(channelName: string = REVIEW_CHANNEL): ReviewBus {
  const ch = new BroadcastChannel(channelName);
  return {
    post: (msg) => ch.postMessage(msg),
    listen: (fn) => {
      const handler = (e: MessageEvent) => fn(e.data as ReviewBusMessage);
      ch.addEventListener('message', handler);
      return () => ch.removeEventListener('message', handler);
    },
    close: () => ch.close(),
  };
}

/** 环境不支持 BroadcastChannel 时的空总线（发收都静默丢弃，保证页面可用） */
export function nullBus(): ReviewBus {
  return {
    post: () => {},
    listen: () => () => {},
    close: () => {},
  };
}

/** 优先真实 BroadcastChannel，构造失败（如测试环境）退回空总线 */
export function defaultBus(): ReviewBus {
  try {
    if (typeof BroadcastChannel !== 'undefined') return broadcastBus(REVIEW_CHANNEL);
  } catch {
    /* 落到空总线 */
  }
  return nullBus();
}

/**
 * 测试/演示用：一对互通的回环总线。
 * 投递走微任务（与真实 BroadcastChannel 的异步语义一致），
 * 发送方收不到自己发的消息。
 */
export function loopbackBusPair(): [ReviewBus, ReviewBus] {
  type Listener = (msg: ReviewBusMessage) => void;
  const aListeners = new Set<Listener>();
  const bListeners = new Set<Listener>();
  const deliver = (targets: Set<Listener>, msg: ReviewBusMessage): void => {
    queueMicrotask(() => {
      for (const fn of targets) fn(msg);
    });
  };
  const make = (mine: Set<Listener>, theirs: Set<Listener>): ReviewBus => ({
    post: (msg) => deliver(theirs, msg),
    listen: (fn) => {
      mine.add(fn);
      return () => mine.delete(fn);
    },
    close: () => mine.clear(),
  });
  return [make(aListeners, bListeners), make(bListeners, aListeners)];
}
