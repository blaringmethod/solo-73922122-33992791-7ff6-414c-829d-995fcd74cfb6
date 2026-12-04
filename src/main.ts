/**
 * 手语小窗校样台 —— 应用入口。
 * 负责页面骨架、本地 MP4 / 示例 / 可选手语视频的载入，
 * 以及把 store、播放器、保留区画布、侧栏面板接线起来。
 */
import './style.css';
import { ProofStore } from './store';
import { PlayerController } from './player';
import { PreserveOverlay } from './overlay';
import { SidebarView } from './shotPanel';
import { formatClock } from './format';
import { ReviewShareSession, reviewBlockReason, type ReviewBlobs } from './reviewShare';
import { REVIEW_PAGE_URL, REVIEW_WINDOW_NAME, type ReviewBus } from './reviewProtocol';

export interface AppDeps {
  /** 送审总线；默认 BroadcastChannel（测试注入回环假总线） */
  reviewBus?: ReviewBus;
  /** 打开/聚焦复核窗；默认 window.open（测试可注入假实现） */
  openReviewWindow?: () => boolean;
  /** 取当前两段 MP4 的 Blob；默认用打开时的 File / fetch 示例片 */
  resolveBlobs?: () => Promise<ReviewBlobs | null>;
}

export interface AppHandle {
  store: ProofStore;
  player: PlayerController;
  overlay: PreserveOverlay;
  sidebar: SidebarView;
  share: ReviewShareSession;
}

/** 挂载整个校样台；浏览器入口与 DOM 冒烟测试共用 */
export function mountApp(app: HTMLElement, deps: AppDeps = {}): AppHandle {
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
        <h1>手语小窗校样台</h1>
        <p>Vite + TypeScript · 原片像素定档 · 四角避让保留区 · 调整预算求解</p>
      </div>
    </div>
    <div class="topbar-actions">
      <span id="topMediaName" class="top-media-name"></span>
      <button id="sendReviewBtn" class="btn btn-accent" type="button" disabled>📮 送审到复核窗</button>
      <button id="openMp4Btn" class="btn btn-primary" type="button">📁 打开本地 MP4</button>
      <input id="mp4Input" type="file" accept="video/mp4,.mp4,video/mp4" hidden>
    </div>
  </header>

  <main class="workspace">
    <section class="stage-col">
      <div id="statusBanner" class="status-banner status-idle" role="status" aria-live="polite">
        <span class="status-dot"></span>
        <div class="status-body">
          <div id="statusTitle" class="status-title">等待打开短片</div>
          <div id="statusDetail" class="status-detail">打开本地 MP4 后，录入各镜头切点与保留矩形，即可排演手语小窗位置。</div>
        </div>
        <div class="banner-actions">
          <button id="raiseBudgetBtn" class="btn btn-small btn-warn" type="button" hidden>提高预算</button>
          <button id="unlockEarliestBtn" class="btn btn-small btn-ghost" type="button" hidden>解锁该镜头</button>
          <button id="locateFailBtn" class="btn btn-small btn-danger" type="button" hidden>定位最早失败镜头</button>
        </div>
      </div>

      <div class="stage-viewport">
        <div class="stage" id="stage" style="--ar: 16 / 9;">
          <video id="video" playsinline preload="metadata"></video>
          <canvas id="drawLayer" class="draw-layer"></canvas>
          <div class="pip-layer">
            <div id="pipBox" class="pip-box" hidden>
              <video id="signVideo" class="pip-sign" muted playsinline preload="metadata" hidden></video>
              <div id="pipPlaceholder" class="pip-placeholder">
                <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
                  <rect x="3" y="5" width="18" height="14" rx="2"/>
                  <rect x="12" y="11" width="7" height="6" rx="1.2" fill="currentColor" stroke="none"/>
                </svg>
                <span class="pip-placeholder-title">手语小窗（位置预览）</span>
                <span id="pipSize" class="pip-size"></span>
              </div>
              <div id="pipTag" class="pip-tag"></div>
            </div>
          </div>
          <div id="emptyState" class="empty-state">
            <div class="empty-card">
              <div class="empty-icon">🎬</div>
              <h2>打开本地 MP4 开始校样</h2>
              <p>文件只在本机浏览器内读取与解码，不会上传。<br/>也可以把 MP4 文件直接拖到本窗口。</p>
              <div class="empty-actions">
                <button id="emptyOpenBtn" class="btn btn-primary" type="button">选择 MP4 文件</button>
                <button id="emptySampleBtn" class="btn btn-ghost" type="button">载入内置示例短片</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="player-bar">
        <div class="player-controls">
          <button id="playBtn" class="play-btn" type="button" aria-label="播放">▶</button>
          <button id="restartBtn" class="icon-btn" type="button" title="回到开头" aria-label="回到开头">⏮</button>
          <button id="nudgeBackBtn" class="icon-btn nudge-btn" type="button" title="后退 0.1 秒">−0.1s</button>
          <button id="nudgeFwdBtn" class="icon-btn nudge-btn" type="button" title="前进 0.1 秒">+0.1s</button>
          <span id="timeLabel" class="time-label">00:00.00</span>
          <span class="time-sep">/</span>
          <span id="durationLabel" class="time-label time-muted">00:00.00</span>
        </div>
        <div class="timeline-wrap">
          <div class="timeline">
            <input id="range" type="range" min="0" max="0" step="0.01" value="0" aria-label="播放进度" />
            <div id="ticks" class="timeline-ticks"></div>
          </div>
        </div>
        <div class="player-actions">
          <button id="splitBtn" class="btn btn-accent" type="button">✂ 在播放头切分镜头</button>
        </div>
      </div>
    </section>

    <aside id="sideCol" class="side-col" aria-label="校样参数与镜头列表"></aside>
  </main>

  <div id="dropOverlay" class="drop-overlay" hidden>
    <div class="drop-card">松开鼠标，打开 MP4</div>
  </div>
  <div id="toast" class="toast" hidden></div>
`;

// ---- DOM 引用 ----
const video = document.getElementById('video') as HTMLVideoElement;
const stage = document.getElementById('stage') as HTMLElement;
const emptyState = document.getElementById('emptyState') as HTMLElement;
const mp4Input = document.getElementById('mp4Input') as HTMLInputElement;
const openMp4Btn = document.getElementById('openMp4Btn') as HTMLButtonElement;
const emptyOpenBtn = document.getElementById('emptyOpenBtn') as HTMLButtonElement;
const emptySampleBtn = document.getElementById('emptySampleBtn') as HTMLButtonElement;
const splitBtn = document.getElementById('splitBtn') as HTMLButtonElement;
const nudgeBackBtn = document.getElementById('nudgeBackBtn') as HTMLButtonElement;
const nudgeFwdBtn = document.getElementById('nudgeFwdBtn') as HTMLButtonElement;
const statusBanner = document.getElementById('statusBanner') as HTMLElement;
const statusTitle = document.getElementById('statusTitle') as HTMLElement;
const statusDetail = document.getElementById('statusDetail') as HTMLElement;
const topMediaName = document.getElementById('topMediaName') as HTMLElement;
const locateFailBtn = document.getElementById('locateFailBtn') as HTMLButtonElement;
const raiseBudgetBtn = document.getElementById('raiseBudgetBtn') as HTMLButtonElement;
const unlockEarliestBtn = document.getElementById('unlockEarliestBtn') as HTMLButtonElement;
const dropOverlay = document.getElementById('dropOverlay') as HTMLElement;
const toastEl = document.getElementById('toast') as HTMLElement;
const sendReviewBtn = document.getElementById('sendReviewBtn') as HTMLButtonElement;

// ---- 全局状态与控制器 ----
const store = new ProofStore();
const player = new PlayerController(store, {
  video,
  playBtn: document.getElementById('playBtn') as HTMLButtonElement,
  restartBtn: document.getElementById('restartBtn') as HTMLButtonElement,
  timeLabel: document.getElementById('timeLabel') as HTMLElement,
  durationLabel: document.getElementById('durationLabel') as HTMLElement,
  range: document.getElementById('range') as HTMLInputElement,
  ticks: document.getElementById('ticks') as HTMLElement,
  pipBox: document.getElementById('pipBox') as HTMLElement,
  pipTag: document.getElementById('pipTag') as HTMLElement,
  pipSize: document.getElementById('pipSize') as HTMLElement,
  pipPlaceholder: document.getElementById('pipPlaceholder') as HTMLElement,
  signVideo: document.getElementById('signVideo') as HTMLVideoElement,
});
const overlay = new PreserveOverlay(document.getElementById('drawLayer') as HTMLCanvasElement, store);

// ---- 送审会话与素材 Blob 跟踪 ----
// 送审快照要带上「当时的两段 MP4」，因此跟踪打开文件时的 File/Blob；
// 内置示例片没有 File，送审时按 URL 现取一次并缓存。
const share = new ReviewShareSession({ bus: deps.reviewBus });
let mainBlob: Blob | null = null;
let signBlob: Blob | null = null;
let reviewWin: Window | null = null;

function defaultOpenReviewWindow(): boolean {
  try {
    if (reviewWin && !reviewWin.closed) {
      reviewWin.focus();
      return true;
    }
    reviewWin = window.open(REVIEW_PAGE_URL, REVIEW_WINDOW_NAME);
    if (reviewWin) {
      reviewWin.focus();
      return true;
    }
  } catch {
    /* 弹窗被拦截或环境不支持 */
  }
  return false;
}
const openReviewWindow = deps.openReviewWindow ?? defaultOpenReviewWindow;

async function defaultResolveBlobs(): Promise<ReviewBlobs | null> {
  const s = store.state;
  if (!s.hasVideo || !s.signName) return null;
  try {
    if (!mainBlob) {
      if (!s.videoUrl) return null;
      const resp = await fetch(s.videoUrl);
      if (!resp.ok) return null;
      mainBlob = await resp.blob();
    }
    if (!signBlob) return null;
    return { main: mainBlob, sign: signBlob };
  } catch {
    return null;
  }
}
const resolveBlobs = deps.resolveBlobs ?? defaultResolveBlobs;

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(message: string): void {
  toastEl.textContent = message;
  toastEl.hidden = false;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.hidden = true;
  }, 3400);
}

function locateShot(id: string): void {
  store.selectShot(id);
  const shot = store.getShot(id);
  if (shot) {
    player.seek(shot.start);
    video.pause();
  }
}

const sidebar = new SidebarView(document.getElementById('sideCol') as HTMLElement, store, {
  onLoadSample: () => void loadSample(),
  onPickSignFile: (file) => {
    const url = URL.createObjectURL(file);
    signBlob = file;
    store.setSignVideo(file.name, url, true);
    player.loadSign(url);
    toast(`已载入手语画面：${file.name}`);
  },
  onClearSign: () => {
    signBlob = null;
    store.clearSignVideo();
    player.clearSign();
  },
  onLocateShot: (id) => locateShot(id),
});

// ---- MP4 载入 ----
function bindVideoMetadata(name: string, url: string, revoke: boolean): void {
  const onMeta = (): void => {
    video.removeEventListener('loadedmetadata', onMeta);
    const w = video.videoWidth;
    const h = video.videoHeight;
    const d = video.duration;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w === 0 || h === 0) {
      toast('无法读取视频分辨率，该文件可能不是受支持的 MP4 编码');
      return;
    }
    stage.style.setProperty('--ar', `${w} / ${h}`);
    emptyState.hidden = true;
    store.loadMedia({ name, url, width: w, height: h, duration: Number.isFinite(d) ? d : 0, revokeUrl: revoke });
    // 新原片会重置镜头与手语参考片（store.loadMedia 已清空 sign），同步本地 Blob 跟踪
    signBlob = null;
    player.renderTicks();
  };
  video.addEventListener('loadedmetadata', onMeta);
}

function openFilePicker(): void {
  mp4Input.click();
}
openMp4Btn.addEventListener('click', openFilePicker);
emptyOpenBtn.addEventListener('click', openFilePicker);
mp4Input.addEventListener('change', () => {
  const file = mp4Input.files?.[0];
  if (file) void openMp4File(file);
  mp4Input.value = '';
});

async function openMp4File(file: File): Promise<void> {
  if (!/\.mp4$/i.test(file.name) && file.type !== 'video/mp4') {
    toast('请选择 .mp4 文件（当前文件不是 MP4）');
    return;
  }
  mainBlob = file;
  const url = URL.createObjectURL(file);
  bindVideoMetadata(file.name, url, true);
  video.src = url;
  video.load();
  toast(`已打开：${file.name}`);
}

async function loadSample(): Promise<void> {
  const name = 'sample.mp4';
  mainBlob = null; // 示例片没有 File，送审时按 URL 现取
  bindVideoMetadata('内置示例短片 sample.mp4', name, false);
  video.src = name;
  video.load();
  toast('正在载入内置示例短片…');
}
emptySampleBtn.addEventListener('click', () => void loadSample());

video.addEventListener('error', () => {
  if (video.error && video.error.code !== MediaError.MEDIA_ERR_ABORTED && video.getAttribute('src')) {
    toast('视频加载失败：浏览器可能不支持该 MP4 的编码（建议 H.264 + AAC）');
  }
});

// ---- 拖放打开 ----
let dragDepth = 0;
const hasFiles = (e: DragEvent): boolean => Array.from(e.dataTransfer?.types ?? []).includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth += 1;
  dropOverlay.hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  e.dataTransfer!.dropEffect = 'copy';
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropOverlay.hidden = true;
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dropOverlay.hidden = true;
  const file = Array.from(e.dataTransfer?.files ?? []).find(
    (f) => /\.mp4$/i.test(f.name) || f.type === 'video/mp4',
  ) ?? e.dataTransfer?.files?.[0];
  if (file) void openMp4File(file);
});

// ---- 播放条操作 ----
nudgeBackBtn.addEventListener('click', () => player.nudge(-0.1));
nudgeFwdBtn.addEventListener('click', () => player.nudge(0.1));
splitBtn.addEventListener('click', () => {
  const shot = player.currentShot();
  if (!shot) {
    toast('请先打开 MP4 并把播放头移到要切分的位置');
    return;
  }
  const t = video.currentTime || 0;
  const id = store.splitShotAt(shot.id, t);
  if (!id) {
    toast('播放头距该镜头端点不足 0.2 秒，无法在此切分；请稍微移动播放头');
    return;
  }
  toast(`已在 ${formatClock(t)} 切出新镜头，可在右侧编辑其保留区`);
});

// 键盘快捷键：空格播放/暂停，方向键微调 0.1s（输入控件内不拦截）
window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement | null;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON') return;
  if (e.code === 'Space') {
    e.preventDefault();
    player.togglePlay();
  } else if (e.code === 'ArrowLeft') {
    e.preventDefault();
    player.nudge(-0.1);
  } else if (e.code === 'ArrowRight') {
    e.preventDefault();
    player.nudge(0.1);
  }
});

// ---- 送审到复核窗 ----
sendReviewBtn.addEventListener('click', () => {
  void (async () => {
    const reason = reviewBlockReason(store.state);
    if (reason) {
      toast(reason);
      return;
    }
    const blobs = await resolveBlobs();
    if (!blobs) {
      toast('读取本地视频数据失败，无法送审；请重新打开原片或手语参考片');
      return;
    }
    const opened = openReviewWindow();
    const sub = share.send(store.state, blobs);
    toast(
      opened
        ? `已送审 v${sub.version}：复核窗收到后可独立播放复核`
        : `已送审 v${sub.version}；复核窗未能自动弹出，请允许弹窗或手动打开 ${REVIEW_PAGE_URL}（会自动补发最近一版）`,
    );
  })();
});

// ---- 无解横幅动作 ----
locateFailBtn.addEventListener('click', () => {
  const d = store.state.diagnosis;
  if (d) locateShot(d.earliestShotId);
});
raiseBudgetBtn.addEventListener('click', () => {
  const d = store.state.diagnosis;
  if (d && d.neededAdjustmentsTotal !== null) {
    store.setMaxAdjustments(d.neededAdjustmentsTotal);
    toast(`已把调整上限提高到 ${d.neededAdjustmentsTotal} 次并重新排演`);
  }
});
unlockEarliestBtn.addEventListener('click', () => {
  const d = store.state.diagnosis;
  if (d) {
    store.unlockShot(d.earliestShotId);
    toast('已解除最早失败镜头的锁定，正在重新排演');
  }
});

// ---- 顶部/横幅状态同步 ----
function syncStatus(): void {
  const s = store.state;
  topMediaName.textContent = s.hasVideo ? s.videoName ?? '' : '';

  // 送审按钮：原片、手语参考片、排法三者齐备才可用，标题说明缺哪一项
  const blockReason = reviewBlockReason(s);
  sendReviewBtn.disabled = blockReason !== null;
  sendReviewBtn.title =
    blockReason ?? '把当前原片 + 手语参考片 + 排法打成自包含快照，送到同一浏览器的独立复核窗';

  if (!s.hasVideo) {
    statusBanner.className = 'status-banner status-idle';
    statusTitle.textContent = '等待打开短片';
    statusDetail.textContent = '打开本地 MP4 后，录入各镜头切点与保留矩形，即可排演手语小窗位置。';
    locateFailBtn.hidden = true;
    raiseBudgetBtn.hidden = true;
    unlockEarliestBtn.hidden = true;
    return;
  }

  const d = s.diagnosis;
  if (s.plan) {
    statusBanner.className = 'status-banner status-ok';
    statusTitle.textContent = `可排：${s.shots.length} 个镜头 · 全片调整 ${s.plan.adjustments} 次（上限 ${s.maxAdjustments}）`;
    statusDetail.textContent =
      s.plan.changedBoundaries.length > 0
        ? `调整分界：${s.plan.changedBoundaries.map((b) => `镜头${b + 1}→${b + 2}`).join('、')}。绿色小窗正随播放/拖动预览。`
        : '所有镜头同角同档，全程无需调整。绿色小窗正随播放/拖动预览。';
    locateFailBtn.hidden = true;
    raiseBudgetBtn.hidden = true;
    unlockEarliestBtn.hidden = true;
    return;
  }

  if (d) {
    const shot = s.shots[d.earliestShotIndex];
    statusBanner.className = 'status-banner status-bad';
    statusTitle.textContent = `无解：最早排不下去的是镜头 ${d.earliestShotIndex + 1}${shot ? `（${formatClock(shot.start)}–${formatClock(shot.end)}）` : ''}`;
    statusDetail.textContent = d.reason;
    locateFailBtn.hidden = false;
    const canRaise = d.kind === 'budget' && d.neededAdjustmentsTotal !== null && d.neededAdjustmentsTotal > s.maxAdjustments;
    raiseBudgetBtn.hidden = !canRaise;
    raiseBudgetBtn.textContent = `预算提高到 ${d.neededAdjustmentsTotal} 次`;
    const earliestLocked = Boolean(s.shots[d.earliestShotIndex]?.lock);
    unlockEarliestBtn.hidden = !(d.kind === 'geometry' && earliestLocked);
  }
}
store.subscribe(syncStatus);
syncStatus();

// 卸载清理（本页为单页，主要服务于测试性与未来热更新）
window.addEventListener('beforeunload', () => {
  share.destroy();
  sidebar.destroy();
  overlay.destroy();
  player.destroy();
});

  return { store, player, overlay, sidebar, share };
}

// 浏览器直接加载（Vite 入口）时自动挂载；Vitest 中由冒烟测试显式调用 mountApp
if (import.meta.env.MODE !== 'test') {
  const root = document.getElementById('app');
  if (root) mountApp(root);
}
