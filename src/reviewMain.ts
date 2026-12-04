/**
 * 复核窗入口（review.html）：同一浏览器里的独立复核页面。
 *
 * - 接收剪辑窗送审的自包含快照（两段 MP4 + 小窗排法），复核员自行播放/暂停/拖进度；
 * - 第一版自动上屏；之后每版先挂起，点「接收」才开始切换；
 * - 切换前用隐藏 video 预读两路首帧，都读到才把画面与排法一起切到新版片头；
 *   任一路读不出就指出是哪一片，旧版按原来的播放/暂停状态继续；
 * - 剪辑窗改排、换片或关闭后，本窗已接收的版本照常可看。
 */
import './style.css';
import {
  defaultBus,
  type ReviewBus,
  type ReviewLayout,
  type ReviewSubmission,
} from './reviewProtocol';
import { ReviewSession } from './reviewSession';
import { pipRectFor, cornerLabel, type SolveConfig } from './solver';
import { formatClock, formatClockShort, clamp } from './format';
import { el } from './dom';

export interface ProbeSuccess {
  ok: true;
  mainUrl: string;
  signUrl: string;
}
export interface ProbeFailure {
  ok: false;
  failed: Array<'main' | 'sign'>;
}
export type ProbeResult = ProbeSuccess | ProbeFailure;
export type Prober = (sub: ReviewSubmission) => Promise<ProbeResult>;

/** 首帧探测超时：读不出一律按该路失败处理，避免换版永远卡住 */
const PROBE_TIMEOUT_MS = 20000;

function safeRevoke(url: string): void {
  try {
    URL.revokeObjectURL(url);
  } catch {
    /* 测试环境可能没有 revokeObjectURL */
  }
}

/**
 * 用隐藏 video 元素预读两路首帧（loadeddata）。
 * 成功返回已创建的 object URL（交给播放元素继续使用）；
 * 失败回收 URL 并指出是哪一片读不出。
 */
export async function probeFirstFrames(
  sub: ReviewSubmission,
  timeoutMs: number = PROBE_TIMEOUT_MS,
): Promise<ProbeResult> {
  const mainUrl = URL.createObjectURL(sub.mainBlob);
  const signUrl = URL.createObjectURL(sub.signBlob);

  const probeOne = (url: string): Promise<boolean> =>
    new Promise((resolve) => {
      const v = document.createElement('video');
      v.preload = 'auto';
      v.muted = true;
      const finish = (ok: boolean): void => {
        clearTimeout(timer);
        v.removeEventListener('loadeddata', onOk);
        v.removeEventListener('error', onErr);
        v.removeAttribute('src');
        resolve(ok);
      };
      const onOk = (): void => finish(true);
      const onErr = (): void => finish(false);
      const timer = setTimeout(() => finish(false), timeoutMs);
      v.addEventListener('loadeddata', onOk);
      v.addEventListener('error', onErr);
      v.src = url;
    });

  const [mainOk, signOk] = await Promise.all([probeOne(mainUrl), probeOne(signUrl)]);
  if (mainOk && signOk) return { ok: true, mainUrl, signUrl };
  safeRevoke(mainUrl);
  safeRevoke(signUrl);
  const failed: Array<'main' | 'sign'> = [];
  if (!mainOk) failed.push('main');
  if (!signOk) failed.push('sign');
  return { ok: false, failed };
}

export interface ReviewPageDeps {
  bus?: ReviewBus;
  probe?: Prober;
}

export interface ReviewPageHandle {
  session: ReviewSession;
  video: HTMLVideoElement;
  signVideo: HTMLVideoElement;
  destroy(): void;
}

/** 按播放时间找到所属镜头（左闭右开，边界外取最近镜头兜底） */
function shotAt(layout: ReviewLayout, time: number): { index: number; shot: ReviewLayout['shots'][number] } | null {
  const shots = layout.shots;
  if (shots.length === 0) return null;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (time >= s.start - 1e-6 && time < s.end - 1e-6) return { index: i, shot: s };
  }
  let best = 0;
  let bestDist = Infinity;
  shots.forEach((s, i) => {
    const d = time < s.start ? s.start - time : time > s.end ? time - s.end : 0;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  });
  return { index: best, shot: shots[best] };
}

function formatSentAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

export function mountReviewPage(app: HTMLElement, deps: ReviewPageDeps = {}): ReviewPageHandle {
  app.innerHTML = `
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true">
        <svg viewBox="0 0 32 32" width="30" height="30">
          <rect x="2" y="5" width="28" height="19" rx="3" fill="none" stroke="#2dd4bf" stroke-width="2"/>
          <rect x="18" y="15" width="11" height="9" rx="2" fill="#2dd4bf"/>
          <path d="M6 20h8" stroke="#2dd4bf" stroke-width="2" stroke-linecap="round"/>
        </svg>
      </span>
      <div class="brand-text">
        <h1>手语小窗复核窗</h1>
        <p>独立复核 · 每版自包含 · 剪辑窗改排/换片/关闭不影响已接收版本</p>
      </div>
    </div>
    <div class="topbar-actions">
      <span id="rvChannel" class="review-channel">通道就绪，等待送审…</span>
    </div>
  </header>

  <main class="workspace">
    <section class="stage-col">
      <div id="rvPending" class="status-banner status-warn" role="status" hidden>
        <span class="status-dot"></span>
        <div class="status-body">
          <div id="rvPendingTitle" class="status-title"></div>
          <div id="rvPendingDetail" class="status-detail"></div>
        </div>
        <div class="banner-actions">
          <button id="rvAcceptBtn" class="btn btn-small btn-warn" type="button">接收并切换</button>
        </div>
      </div>

      <div id="rvError" class="status-banner status-bad" role="alert" hidden>
        <span class="status-dot"></span>
        <div class="status-body">
          <div id="rvErrorTitle" class="status-title"></div>
          <div id="rvErrorDetail" class="status-detail"></div>
        </div>
        <div class="banner-actions">
          <button id="rvErrorDismiss" class="btn btn-small btn-ghost" type="button">知道了</button>
        </div>
      </div>

      <div class="stage-viewport">
        <div class="stage" id="rvStage" style="--ar: 16 / 9;">
          <video id="rvVideo" playsinline preload="auto"></video>
          <div class="pip-layer">
            <div id="rvPipBox" class="pip-box" hidden>
              <video id="rvSignVideo" class="pip-sign" muted playsinline preload="auto"></video>
              <div id="rvPipTag" class="pip-tag"></div>
            </div>
          </div>
          <div id="rvEmpty" class="empty-state">
            <div class="empty-card">
              <div class="empty-icon">📮</div>
              <h2>等待剪辑窗送审</h2>
              <p>请回到剪辑窗，确认原片、手语参考片与排法齐备后，点击顶栏「📮 送审到复核窗」。<br/>收到的每一版都自包含：剪辑窗之后改排、换片或关闭，都不影响这里已接收的版本。</p>
            </div>
          </div>
        </div>
      </div>

      <div class="player-bar">
        <div class="player-controls">
          <button id="rvPlayBtn" class="play-btn" type="button" aria-label="播放">▶</button>
          <button id="rvRestartBtn" class="icon-btn" type="button" title="回到开头" aria-label="回到开头">⏮</button>
          <span id="rvTime" class="time-label">00:00.00</span>
          <span class="time-sep">/</span>
          <span id="rvDuration" class="time-label time-muted">00:00.00</span>
        </div>
        <div class="timeline-wrap">
          <div class="timeline">
            <input id="rvRange" type="range" min="0" max="0" step="0.01" value="0" aria-label="播放进度" />
            <div id="rvTicks" class="timeline-ticks"></div>
          </div>
        </div>
        <div class="player-actions">
          <span id="rvShotInfo" class="review-shot-info"></span>
        </div>
      </div>
    </section>

    <aside class="side-col" aria-label="版本信息">
      <section class="panel">
        <div class="panel-title"><span>当前版本</span><span id="rvVersionBadge" class="review-badge" hidden></span></div>
        <div id="rvVersionBox" class="review-version">尚未接收任何版本。</div>
      </section>
      <section class="panel">
        <div class="panel-title"><span>复核说明</span></div>
        <ol class="help-list review-help">
          <li>播放、暂停、拖进度都由你自行控制，与剪辑窗互不影响。</li>
          <li>每次送审是一份自包含快照：当时的原片、手语参考片和小窗排法。</li>
          <li>收到新版时上方出现提示，当前版本照常播放；想换版点「接收并切换」。</li>
          <li>两路画面都读到首帧才会连同排法切到新版片头；任一路读不出会指出是哪一片，旧版继续。</li>
          <li>等待换版期间又收到送审，前一份自动作废，以最新一份为准。</li>
        </ol>
        <div id="rvEditorNote" class="review-editor-note" hidden>剪辑窗已关闭——已接收的版本仍可正常复核；再次送审需剪辑窗重新打开。</div>
      </section>
    </aside>
  </main>
`;

  // ---- DOM 引用 ----
  const $ = <T extends HTMLElement>(id: string): T => {
    const node = app.querySelector<T>(`#${id}`);
    if (!node) throw new Error(`缺少元素 #${id}`);
    return node;
  };
  const video = $<HTMLVideoElement>('rvVideo');
  const signVideo = $<HTMLVideoElement>('rvSignVideo');
  const stage = $('rvStage');
  const pipBox = $('rvPipBox');
  const pipTag = $('rvPipTag');
  const emptyState = $('rvEmpty');
  const playBtn = $<HTMLButtonElement>('rvPlayBtn');
  const restartBtn = $<HTMLButtonElement>('rvRestartBtn');
  const timeLabel = $('rvTime');
  const durationLabel = $('rvDuration');
  const range = $<HTMLInputElement>('rvRange');
  const ticks = $('rvTicks');
  const shotInfo = $('rvShotInfo');
  const channelEl = $('rvChannel');
  const pendingBanner = $('rvPending');
  const pendingTitle = $('rvPendingTitle');
  const pendingDetail = $('rvPendingDetail');
  const acceptBtn = $<HTMLButtonElement>('rvAcceptBtn');
  const errorBanner = $('rvError');
  const errorTitle = $('rvErrorTitle');
  const errorDetail = $('rvErrorDetail');
  const errorDismiss = $<HTMLButtonElement>('rvErrorDismiss');
  const versionBox = $('rvVersionBox');
  const versionBadge = $('rvVersionBadge');
  const editorNote = $('rvEditorNote');

  // ---- 状态 ----
  const session = new ReviewSession();
  const prober: Prober = deps.probe ?? ((sub) => probeFirstFrames(sub));
  let currentLayout: ReviewLayout | null = null;
  let currentUrls: { main: string; sign: string } | null = null;
  let scrubbing = false;
  let lastShotId: string | null = null;
  let raf = 0;

  function layoutCfg(layout: ReviewLayout): SolveConfig {
    return {
      frameWidth: layout.frameWidth,
      frameHeight: layout.frameHeight,
      tiers: layout.tiers,
      maxAdjustments: layout.maxAdjustments,
      edgeMargin: layout.edgeMargin,
      clearance: 0,
    };
  }

  // ---- 小窗与播放信息 ----
  function renderPip(): void {
    if (!currentLayout) {
      pipBox.hidden = true;
      shotInfo.textContent = '';
      return;
    }
    const found = shotAt(currentLayout, video.currentTime || 0);
    if (!found || currentLayout.frameWidth <= 0 || currentLayout.frameHeight <= 0) {
      pipBox.hidden = true;
      shotInfo.textContent = '';
      return;
    }
    const { index, shot } = found;
    const r = pipRectFor({ corner: shot.corner, tier: shot.tier }, layoutCfg(currentLayout));
    pipBox.hidden = false;
    pipBox.style.left = `${(r.x / currentLayout.frameWidth) * 100}%`;
    pipBox.style.top = `${(r.y / currentLayout.frameHeight) * 100}%`;
    pipBox.style.width = `${(r.w / currentLayout.frameWidth) * 100}%`;
    pipBox.style.height = `${(r.h / currentLayout.frameHeight) * 100}%`;
    pipBox.dataset.corner = shot.corner;
    pipBox.dataset.tier = String(shot.tier);
    pipTag.textContent = `手语小窗 · 镜头 ${index + 1} · ${cornerLabel(shot.corner)} · 档${shot.tier + 1}`;
    shotInfo.textContent = `镜头 ${index + 1}/${currentLayout.shots.length} · ${cornerLabel(shot.corner)} · 档${shot.tier + 1}`;
  }

  function renderTicks(): void {
    ticks.innerHTML = '';
    if (!currentLayout) return;
    const total = video.duration || currentLayout.shots[currentLayout.shots.length - 1]?.end || 0;
    if (total <= 0) return;
    currentLayout.shots.forEach((s, i) => {
      if (i === 0) return;
      const tick = document.createElement('span');
      tick.className = 'timeline-tick';
      tick.style.left = `${clamp((s.start / total) * 100, 0, 100)}%`;
      tick.title = `镜头 ${i + 1} 入点 ${formatClock(s.start)}`;
      ticks.appendChild(tick);
    });
  }

  const loop = (): void => {
    const t = video.currentTime || 0;
    timeLabel.textContent = formatClock(t);
    if (!scrubbing) range.value = String(t);
    const found = currentLayout ? shotAt(currentLayout, t) : null;
    const shotId = found?.shot.id ?? null;
    if (shotId !== lastShotId) {
      lastShotId = shotId;
      renderPip();
    }
    // 手语参考片轻量同步
    if (signVideo.src && signVideo.readyState >= 2 && !video.paused) {
      if (Math.abs(signVideo.currentTime - t) > 0.35) {
        signVideo.currentTime = clamp(t, 0, signVideo.duration || t);
      }
    }
    raf = requestAnimationFrame(loop);
  };

  // ---- 版本信息侧栏 ----
  function renderVersionBox(): void {
    const cur = session.current;
    versionBox.innerHTML = '';
    if (!cur) {
      versionBox.textContent = '尚未接收任何版本。';
      versionBadge.hidden = true;
      return;
    }
    versionBadge.hidden = false;
    versionBadge.textContent = `v${cur.version}`;
    const L = cur.layout;
    const list = el('ul', 'review-shot-list');
    L.shots.forEach((s, i) => {
      const li = el('li');
      li.textContent = `镜头 ${i + 1} · ${formatClockShort(s.start)}–${formatClockShort(s.end)} · ${cornerLabel(s.corner)} · 档${s.tier + 1}`;
      list.appendChild(li);
    });
    const meta = el('div', 'review-version-meta');
    const rows: Array<[string, string]> = [
      ['送审时间', formatSentAt(cur.sentAt)],
      ['原片', cur.mainName],
      ['手语参考片', cur.signName],
      ['排法', `${L.shots.length} 个镜头 · 调整 ${L.adjustments} 次（上限 ${L.maxAdjustments}）· ${L.frameWidth}×${L.frameHeight}`],
    ];
    for (const [k, v] of rows) {
      const row = el('div', 'review-version-row');
      row.append(el('span', 'review-version-key', k), el('span', 'review-version-val', v));
      meta.appendChild(row);
    }
    versionBox.append(meta, list);
  }

  // ---- 横幅刷新 ----
  function refresh(): void {
    const cur = session.current;
    emptyState.hidden = cur !== null;
    channelEl.textContent = cur
      ? `已接收 v${cur.version} · 可独立复核`
      : session.switching
        ? `正在读取 v${session.switching.version} 的首帧…`
        : '通道就绪，等待送审…';

    const p = session.pending;
    if (p) {
      pendingBanner.hidden = false;
      pendingTitle.textContent = `收到新版 v${p.version}（${formatSentAt(p.sentAt)} 送审）`;
      pendingDetail.textContent = cur
        ? `当前仍在播放 v${cur.version}。点「接收并切换」后，两路首帧都读到才会切到新版片头。`
        : '点「接收并切换」开始读取新版。';
      acceptBtn.disabled = session.switching !== null;
      acceptBtn.textContent = session.switching ? '正在读取首帧…' : `接收并切换到 v${p.version}`;
    } else if (session.switching && cur) {
      pendingBanner.hidden = false;
      pendingTitle.textContent = `正在读取 v${session.switching.version} 的两路首帧…`;
      pendingDetail.textContent = '读取完成后自动切到新版片头；当前版本照常播放。';
      acceptBtn.disabled = true;
      acceptBtn.textContent = '切换中…';
    } else {
      pendingBanner.hidden = true;
    }
    renderVersionBox();
  }

  function showSwitchError(sub: ReviewSubmission, failed: Array<'main' | 'sign'>): void {
    const names = failed
      .map((f) => (f === 'main' ? `原片（${sub.mainName}）` : `手语参考片（${sub.signName}）`))
      .join('、');
    errorTitle.textContent = `v${sub.version} 切换失败：${names}读不出首帧`;
    const cur = session.current;
    errorDetail.textContent = cur
      ? `已继续播放 v${cur.version}（保持原来的播放/暂停状态）。可请剪辑窗修正后重新送审。`
      : '当前没有可回退的旧版，请剪辑窗修正后重新送审。';
    errorBanner.hidden = false;
  }

  // ---- 换版 ----
  function applyVersion(sub: ReviewSubmission, urls: { mainUrl: string; signUrl: string }): void {
    const wasPlaying = !video.paused && !video.ended;
    const old = currentUrls;
    currentLayout = sub.layout;
    currentUrls = { main: urls.mainUrl, sign: urls.signUrl };
    lastShotId = null;

    stage.style.setProperty('--ar', `${sub.layout.frameWidth} / ${sub.layout.frameHeight}`);
    video.addEventListener('loadedmetadata', function onMeta(): void {
      video.removeEventListener('loadedmetadata', onMeta);
      // 切到新版片头
      video.currentTime = 0;
      const d = video.duration;
      if (Number.isFinite(d) && d > 0) {
        range.max = String(d);
        durationLabel.textContent = formatClock(d);
      }
      renderTicks();
      renderPip();
    });
    video.src = urls.mainUrl;
    video.load();
    signVideo.src = urls.signUrl;
    signVideo.load();
    if (wasPlaying) void video.play().catch(() => {});
    if (old) {
      safeRevoke(old.main);
      safeRevoke(old.sign);
    }
    errorBanner.hidden = true;
  }

  async function runSwitch(sub: ReviewSubmission): Promise<void> {
    let res: ProbeResult;
    try {
      res = await prober(sub);
    } catch {
      // 探测本身异常（如 object URL 创建失败）：按两路都读不出处理
      res = { ok: false, failed: ['main', 'sign'] };
    }
    if (res.ok) {
      if (session.commitSwitch(sub)) applyVersion(sub, res);
      else {
        // 这份已不是在切版本（理论上不会并发），回收探测 URL
        safeRevoke(res.mainUrl);
        safeRevoke(res.signUrl);
      }
    } else if (session.failSwitch(sub)) {
      showSwitchError(sub, res.failed);
    }
    refresh();
  }

  // ---- 事件接线 ----
  playBtn.addEventListener('click', () => {
    if (!video.src) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  });
  restartBtn.addEventListener('click', () => {
    if (!video.src) return;
    video.currentTime = 0;
    renderPip();
  });
  video.addEventListener('play', () => {
    playBtn.textContent = '⏸';
    playBtn.setAttribute('aria-label', '暂停');
    if (signVideo.src) void signVideo.play().catch(() => {});
  });
  video.addEventListener('pause', () => {
    playBtn.textContent = '▶';
    playBtn.setAttribute('aria-label', '播放');
    signVideo.pause();
  });
  video.addEventListener('loadedmetadata', () => {
    const d = video.duration;
    if (Number.isFinite(d) && d > 0) {
      range.max = String(d);
      durationLabel.textContent = formatClock(d);
    }
    renderTicks();
  });
  range.addEventListener('pointerdown', () => {
    scrubbing = true;
  });
  window.addEventListener('pointerup', () => {
    scrubbing = false;
  });
  range.addEventListener('input', () => {
    const t = Number.parseFloat(range.value);
    if (Number.isFinite(t)) video.currentTime = t;
    renderPip();
  });
  acceptBtn.addEventListener('click', () => {
    const sub = session.accept();
    if (sub) void runSwitch(sub);
    refresh();
  });
  errorDismiss.addEventListener('click', () => {
    errorBanner.hidden = true;
  });

  // ---- 总线 ----
  const bus = deps.bus ?? defaultBus();
  const unlisten = bus.listen((msg) => {
    if (msg.type !== 'submission') return;
    const r = session.receive(msg.payload);
    if (r.kind === 'auto-switch') void runSwitch(r.submission);
    refresh();
  });
  bus.post({ type: 'review-ready' });

  // ---- 剪辑窗关闭提示（不影响已接收版本） ----
  let openerTimer = 0;
  try {
    if (window.opener) {
      openerTimer = window.setInterval(() => {
        let closed = false;
        try {
          closed = Boolean(window.opener?.closed);
        } catch {
          closed = false;
        }
        editorNote.hidden = !closed;
      }, 1000);
    }
  } catch {
    /* 无 opener 概念的环境忽略 */
  }

  loop();
  refresh();

  return {
    session,
    video,
    signVideo,
    destroy(): void {
      cancelAnimationFrame(raf);
      unlisten();
      bus.close();
      if (openerTimer) clearInterval(openerTimer);
    },
  };
}

// 浏览器直接加载（Vite 入口）时自动挂载；Vitest 中由测试显式调用 mountReviewPage
if (import.meta.env.MODE !== 'test') {
  const root = document.getElementById('app');
  if (root) mountReviewPage(root);
}
