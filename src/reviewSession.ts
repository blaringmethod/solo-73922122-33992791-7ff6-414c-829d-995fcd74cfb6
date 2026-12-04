/**
 * 复核窗的版本状态机（纯逻辑，无 DOM，可单测）。
 *
 * 语义：
 * - 第一版直接开始切换（仍须两路首帧都读到才上屏）；
 * - 之后每版先挂起为「待接收」，复核员照常看旧版，想换版再点「接收」；
 * - 等待接收期间又收到送审：前一份作废，新的一份仍要点接收；
 * - 切换（读取两路首帧）期间旧版照常播放；任一路读不出则放弃该版、
 *   旧版按原来的播放/暂停状态继续（由 UI 层保证不去动旧版元素）。
 */
import type { ReviewSubmission } from './reviewProtocol';

export type ReceiveResult =
  | { kind: 'duplicate' }
  | { kind: 'auto-switch'; submission: ReviewSubmission }
  | { kind: 'pending'; submission: ReviewSubmission; replaced: ReviewSubmission | null };

export class ReviewSession {
  /** 正在复核窗播放的版本 */
  current: ReviewSubmission | null = null;
  /** 已收到、等待复核员点「接收」的版本 */
  pending: ReviewSubmission | null = null;
  /** 已点接收（或首版自动）、正在读取两路首帧的版本 */
  switching: ReviewSubmission | null = null;

  receive(sub: ReviewSubmission): ReceiveResult {
    if (this.isKnown(sub)) return { kind: 'duplicate' };
    if (!this.current && !this.switching) {
      // 第一版：直接切换（首帧探测由调用方执行，失败会走 failSwitch）
      this.switching = sub;
      return { kind: 'auto-switch', submission: sub };
    }
    // 等换版时又收到送审：前一份作废，新的一份仍要点接收
    const replaced = this.pending;
    this.pending = sub;
    return { kind: 'pending', submission: sub, replaced };
  }

  /** 复核员点「接收」：待接收版本进入切换并返回它；没有待接收或正在切换则返回 null */
  accept(): ReviewSubmission | null {
    if (!this.pending || this.switching) return null;
    const sub = this.pending;
    this.pending = null;
    this.switching = sub;
    return sub;
  }

  /** 两路首帧都读到：提交切换。返回 false 表示该份已不是在切版本（调用方应丢弃结果） */
  commitSwitch(sub: ReviewSubmission): boolean {
    if (this.switching !== sub) return false;
    this.switching = null;
    this.current = sub;
    return true;
  }

  /** 任一路读不出：放弃这份，旧版（若有）保持原样继续 */
  failSwitch(sub: ReviewSubmission): boolean {
    if (this.switching !== sub) return false;
    this.switching = null;
    return true;
  }

  private isKnown(sub: ReviewSubmission): boolean {
    return [this.current, this.pending, this.switching].some((s) => s?.id === sub.id);
  }
}
