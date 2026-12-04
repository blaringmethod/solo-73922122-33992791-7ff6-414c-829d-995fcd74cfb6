/**
 * 剪辑窗一侧的送审：把当前原片 / 手语参考片 / 排法打成自包含快照发到复核窗。
 *
 * - 快照里的排法是深拷贝，剪辑窗之后的改排、换片不影响已送出的版本；
 * - 版本号在本会话内从 1 递增；另配全局唯一 id 供复核窗去重；
 * - 复核窗打开或刷新后会广播 review-ready，本会话补发最近一版，
 *   因此「先点送审、复核窗随后才加载完」也不会丢件。
 */
import type { AppState } from './store';
import type { SizeTier } from './solver';
import { uid } from './format';
import {
  defaultBus,
  type ReviewBus,
  type ReviewLayout,
  type ReviewSubmission,
} from './reviewProtocol';

/** 送审前置条件：原片、手语参考片、排法三者齐备；返回 null 表示可送审，否则是原因 */
export function reviewBlockReason(state: AppState): string | null {
  if (!state.hasVideo) return '请先打开原片 MP4';
  if (!state.signName) return '请先在侧栏载入手语参考片';
  if (!state.plan) return '当前排法无解，请先解除冲突再送审';
  return null;
}

export interface ReviewBlobs {
  main: Blob;
  sign: Blob;
}

/** 把当前状态打成一次送审快照（排法深拷贝，之后的改动不影响这份快照） */
export function buildReviewSubmission(
  state: AppState,
  blobs: ReviewBlobs,
  version: number,
  sentAt: Date = new Date(),
): ReviewSubmission {
  const plan = state.plan;
  if (!plan) throw new Error('没有可送审的排法');
  const layout: ReviewLayout = {
    frameWidth: state.frameWidth,
    frameHeight: state.frameHeight,
    edgeMargin: state.edgeMargin,
    tiers: state.tiers.map((t) => ({ ...t })) as [SizeTier, SizeTier],
    adjustments: plan.adjustments,
    maxAdjustments: state.maxAdjustments,
    shots: state.shots.map((s, i) => ({
      id: s.id,
      start: s.start,
      end: s.end,
      corner: plan.assignments[i].corner,
      tier: plan.assignments[i].tier,
    })),
  };
  return {
    id: uid('review'),
    version,
    sentAt: sentAt.toISOString(),
    mainName: state.videoName ?? '原片',
    signName: state.signName ?? '手语参考片',
    mainBlob: blobs.main,
    signBlob: blobs.sign,
    layout,
  };
}

export interface ReviewShareDeps {
  bus?: ReviewBus;
  now?: () => Date;
}

export class ReviewShareSession {
  private bus: ReviewBus;
  private now: () => Date;
  private unlisten: () => void;
  private versionCounter = 0;
  /** 最近一次送出的快照；复核窗 review-ready 时补发 */
  lastSent: ReviewSubmission | null = null;

  constructor(deps: ReviewShareDeps = {}) {
    this.bus = deps.bus ?? defaultBus();
    this.now = deps.now ?? (() => new Date());
    this.unlisten = this.bus.listen((msg) => {
      if (msg.type === 'review-ready' && this.lastSent) {
        this.bus.post({ type: 'submission', payload: this.lastSent });
      }
    });
  }

  /** 生成并发送一版快照；前置条件不满足时抛错（调用方应先查 reviewBlockReason） */
  send(state: AppState, blobs: ReviewBlobs): ReviewSubmission {
    const reason = reviewBlockReason(state);
    if (reason) throw new Error(reason);
    this.versionCounter += 1;
    const sub = buildReviewSubmission(state, blobs, this.versionCounter, this.now());
    this.lastSent = sub;
    this.bus.post({ type: 'submission', payload: sub });
    return sub;
  }

  destroy(): void {
    this.unlisten();
    this.bus.close();
  }
}
