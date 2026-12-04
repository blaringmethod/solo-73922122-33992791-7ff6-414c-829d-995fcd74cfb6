/**
 * 右侧栏：小窗两档规格 / 调整预算仪表 / 镜头卡片列表 / 算法自检。
 * 镜头卡片只在镜头增删时重建；状态刷新走 update() 定向更新，
 * 因此在时间、保留区数值框里输入不会丢焦点。
 */
import { ProofStore, type AppState } from './store';
import {
  CORNERS,
  assignmentLabel,
  isPlacementFeasible,
  type CornerId,
  type LockChoice,
  type Rect,
  type SolveConfig,
  type TierId,
} from './solver';
import { formatClock, formatClockShort } from './format';
import { el, numberInput, syncInput } from './dom';
import { runSelfCheckSummary, type SelfCheckResult } from './selftest';

export interface SidebarHandlers {
  onLoadSample: () => void;
  onPickSignFile: (file: File) => void;
  onClearSign: () => void;
  onLocateShot: (id: string) => void;
}

function buildCfg(state: AppState): SolveConfig {
  return {
    frameWidth: state.frameWidth,
    frameHeight: state.frameHeight,
    tiers: state.tiers,
    maxAdjustments: state.maxAdjustments,
    edgeMargin: state.edgeMargin,
    clearance: state.clearance,
  };
}

class ShotCard {
  readonly el: HTMLElement;
  private store: ProofStore;
  private handlers: SidebarHandlers;
  private id: string;

  private indexEl: HTMLElement;
  private timeEl: HTMLElement;
  private startInput: HTMLInputElement;
  private endInput: HTMLInputElement;
  private rectInputs: Record<keyof Rect, HTMLInputElement>;
  private cornerBtns = new Map<CornerId, HTMLButtonElement>();
  private tierBtns = new Map<TierId, HTMLButtonElement>();
  private tierSizeEls = new Map<TierId, HTMLElement>();
  private lockBtn: HTMLButtonElement;
  private statusEl: HTMLElement;
  private errorEl: HTMLElement;

  constructor(store: ProofStore, id: string, handlers: SidebarHandlers) {
    this.store = store;
    this.handlers = handlers;
    this.id = id;

    this.el = el<HTMLElement>('article', 'shot-card');
    this.el.dataset.id = id;

    // 头部：序号 + 时间区间 + 删除
    const head = el('header', 'shot-card-head');
    const locateBtn = el<HTMLButtonElement>('button', 'shot-locate');
    locateBtn.type = 'button';
    locateBtn.title = '跳到该镜头并在画面上编辑其保留区';
    this.indexEl = el('span', 'shot-index', '#1');
    this.timeEl = el('span', 'shot-time-range', '00:00–00:00');
    locateBtn.append(this.indexEl, this.timeEl);
    locateBtn.addEventListener('click', () => this.handlers.onLocateShot(this.id));

    const deleteBtn = el<HTMLButtonElement>('button', 'icon-btn danger', '🗑');
    deleteBtn.type = 'button';
    deleteBtn.title = '删除该镜头（时间区间并入相邻镜头）';
    deleteBtn.addEventListener('click', () => {
      const i = this.store.shotIndex(this.id);
      if (i < 0) return;
      if (this.store.state.shots.length <= 1) {
        window.alert('至少要保留一个镜头。');
        return;
      }
      if (window.confirm(`删除镜头 ${i + 1}？其时间区间会并入相邻镜头，锁定也会一并删除。`)) {
        this.store.deleteShot(this.id);
      }
    });
    head.append(locateBtn, deleteBtn);

    // 时间入点/出点
    const timeGrid = el('div', 'field-grid time-grid');
    this.startInput = numberInput(0, '0.01', 0);
    this.endInput = numberInput(0, '0.01', 0);
    timeGrid.append(
      this.labeled('入点(秒)', this.startInput),
      this.labeled('出点(秒)', this.endInput),
    );
    this.startInput.addEventListener('change', () =>
      this.store.commitShotTime(this.id, 'start', this.startInput.value),
    );
    this.endInput.addEventListener('change', () =>
      this.store.commitShotTime(this.id, 'end', this.endInput.value),
    );

    // 保留区四元组
    const rectGrid = el('div', 'field-grid rect-grid');
    const fields: [keyof Rect, string][] = [
      ['x', 'X'],
      ['y', 'Y'],
      ['w', '宽'],
      ['h', '高'],
    ];
    this.rectInputs = {} as Record<keyof Rect, HTMLInputElement>;
    for (const [field, label] of fields) {
      const input = numberInput(0, '1', 0);
      input.dataset.field = field;
      this.rectInputs[field] = input;
      const wrap = this.labeled(label, input, 'rect-field');
      rectGrid.append(wrap);
      input.addEventListener('change', () =>
        this.store.commitPreserveField(this.id, field, input.value),
      );
    }
    const rectCaption = el('div', 'rect-caption', '保留矩形（原片像素，也可直接在画面上拖框）');

    // 角位分段按钮
    const cornerRow = el('div', 'choice-row');
    cornerRow.append(el('span', 'choice-label', '角位'));
    const cornerSeg = el('div', 'seg');
    cornerSeg.setAttribute('role', 'radiogroup');
    cornerSeg.setAttribute('aria-label', '小窗角位');
    for (const c of CORNERS) {
      const btn = el<HTMLButtonElement>('button', 'seg-btn', c.short);
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.dataset.corner = c.id;
      btn.addEventListener('click', () => {
        const shot = this.store.getShot(this.id);
        if (!shot?.lock) return;
        const choice: LockChoice = { corner: c.id, tier: shot.lock.tier };
        this.store.setLockedChoice(this.id, choice);
      });
      this.cornerBtns.set(c.id, btn);
      cornerSeg.append(btn);
    }
    cornerRow.append(cornerSeg);

    // 档位分段按钮
    const tierRow = el('div', 'choice-row');
    tierRow.append(el('span', 'choice-label', '档位'));
    const tierSeg = el('div', 'seg');
    tierSeg.setAttribute('role', 'radiogroup');
    tierSeg.setAttribute('aria-label', '小窗尺寸档');
    for (const t of [0, 1] as TierId[]) {
      const btn = el<HTMLButtonElement>('button', 'seg-btn tier-btn');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      const name = el('span', 'seg-name', t === 0 ? '档一' : '档二');
      const size = el('em', 'seg-size', '—');
      btn.append(name, size);
      this.tierSizeEls.set(t, size);
      this.tierBtns.set(t, btn);
      btn.addEventListener('click', () => {
        const shot = this.store.getShot(this.id);
        if (!shot?.lock) return;
        const choice: LockChoice = { corner: shot.lock.corner, tier: t };
        this.store.setLockedChoice(this.id, choice);
      });
      tierSeg.append(btn);
    }
    tierRow.append(tierSeg);

    // 底部锁定 + 状态
    const footer = el('footer', 'shot-card-footer');
    this.lockBtn = el<HTMLButtonElement>('button', 'btn btn-small lock-btn', '🔒 锁定当前排法');
    this.lockBtn.type = 'button';
    this.lockBtn.addEventListener('click', () => {
      const shot = this.store.getShot(this.id);
      if (!shot) return;
      if (shot.lock) this.store.unlockShot(this.id);
      else this.store.lockCurrentAssignment(this.id);
    });
    this.statusEl = el('span', 'card-status', '');
    footer.append(this.lockBtn, this.statusEl);

    this.errorEl = el('div', 'card-error', '');
    this.errorEl.hidden = true;

    this.el.append(head, timeGrid, rectCaption, rectGrid, cornerRow, tierRow, footer, this.errorEl);
  }

  private labeled(text: string, input: HTMLInputElement, extraCls = ''): HTMLLabelElement {
    const label = el<HTMLLabelElement>('label', `num-field ${extraCls}`.trim());
    const span = el('span', 'num-field-label', text);
    label.append(span, input);
    return label;
  }

  update(index: number, state: AppState): void {
    const shot = state.shots[index];
    if (!shot) return;
    const cfg = buildCfg(state);

    this.el.dataset.active = String(state.activeShotId === shot.id);
    this.el.dataset.locked = String(shot.lock !== null);
    const isEarliest = state.diagnosis?.earliestShotId === shot.id;
    this.el.dataset.earliest = String(isEarliest);

    this.indexEl.textContent = `镜头 ${index + 1}`;
    this.timeEl.textContent = `${formatClockShort(shot.start)} – ${formatClockShort(shot.end)}`;
    syncInput(this.startInput, shot.start.toFixed(2));
    syncInput(this.endInput, shot.end.toFixed(2));
    (Object.keys(this.rectInputs) as (keyof Rect)[]).forEach((f) => {
      syncInput(this.rectInputs[f], Math.round(shot.preserve[f]));
    });

    for (const t of [0, 1] as TierId[]) {
      const tier = state.tiers[t];
      this.tierSizeEls.get(t)!.textContent = `${Math.round(tier.width)}×${Math.round(tier.height)}`;
    }

    const assignment = shot.lock ?? state.plan?.assignments[index] ?? null;
    for (const c of CORNERS) {
      const btn = this.cornerBtns.get(c.id)!;
      const pressed = assignment?.corner === c.id;
      btn.classList.toggle('is-pressed', pressed);
      btn.setAttribute('aria-checked', String(pressed));
      btn.disabled = !shot.lock;
      btn.title = shot.lock
        ? `已锁定，点击改选为「${c.label}」`
        : state.plan
          ? '当前为排法结果；点击「锁定」后可手动改选'
          : '当前无解，旧排法已撤下';
    }
    for (const t of [0, 1] as TierId[]) {
      const btn = this.tierBtns.get(t)!;
      const pressed = assignment?.tier === t;
      btn.classList.toggle('is-pressed', pressed);
      btn.setAttribute('aria-checked', String(pressed));
      btn.disabled = !shot.lock;
      btn.title = shot.lock ? `已锁定，点击改选为档${t + 1}` : '当前为排法结果；锁定后可改选';
    }

    if (shot.lock) {
      this.lockBtn.textContent = '🔓 已锁定 · 点击解锁';
      this.lockBtn.classList.add('is-locked');
      this.lockBtn.disabled = false;
    } else {
      this.lockBtn.classList.remove('is-locked');
      this.lockBtn.disabled = state.plan === null;
      this.lockBtn.textContent = state.plan ? '🔒 锁定当前排法' : '🔒 暂无可锁排法';
    }

    // 诊断 / 状态行
    this.errorEl.hidden = true;
    this.errorEl.textContent = '';
    if (isEarliest && state.diagnosis) {
      this.errorEl.hidden = false;
      this.errorEl.textContent = `最早排不下去：${state.diagnosis.reason}`;
      this.setStatus('✗ 最早排不下去的镜头', 'status-bad');
    } else if (shot.lock && !isPlacementFeasible(shot.lock, { ...shot, index }, cfg)) {
      this.setStatus('⚠ 锁定项与保留区冲突', 'status-warn');
    } else if (shot.lock && assignment) {
      this.setStatus(`🔒 ${assignmentLabel(assignment, cfg)}`, 'status-locked');
    } else if (state.plan && assignment) {
      const changedHere = index > 0 && state.plan.changedBoundaries.includes(index - 1);
      this.setStatus(
        changedHere ? `排法 ${assignmentLabel(assignment)} · ↔ 调整点` : `排法 ${assignmentLabel(assignment)}`,
        'status-ok',
      );
    } else {
      this.setStatus('旧排法已撤下，等待重新排', 'status-muted');
    }
  }

  private setStatus(text: string, cls: string): void {
    this.statusEl.textContent = text;
    this.statusEl.className = `card-status ${cls}`;
  }
}

export class SidebarView {
  private root: HTMLElement;
  private store: ProofStore;
  private handlers: SidebarHandlers;
  private cards = new Map<string, ShotCard>();
  private unsubscribe: () => void;

  private tierW: HTMLInputElement[] = [];
  private tierH: HTMLInputElement[] = [];
  private marginInput: HTMLInputElement;
  private clearanceInput: HTMLInputElement;
  private budgetInput: HTMLInputElement;
  private budgetFill: HTMLElement;
  private budgetText: HTMLElement;
  private changeList: HTMLElement;
  private mediaInfo: HTMLElement;
  private signInfo: HTMLElement;
  private signInput: HTMLInputElement;
  private selfCheckList: HTMLElement;
  private selfCheckSummary: HTMLElement;

  constructor(root: HTMLElement, store: ProofStore, handlers: SidebarHandlers) {
    this.root = root;
    this.store = store;
    this.handlers = handlers;
    root.innerHTML = '';
    root.append(this.buildSkeleton());

    // 规格输入绑定
    this.tierW = [this.byId<HTMLInputElement>('tierW0'), this.byId<HTMLInputElement>('tierW1')];
    this.tierH = [this.byId<HTMLInputElement>('tierH0'), this.byId<HTMLInputElement>('tierH1')];
    this.tierW.forEach((input, i) => input.addEventListener('change', () => this.commitTier(i as 0 | 1, 'width', input)));
    this.tierH.forEach((input, i) => input.addEventListener('change', () => this.commitTier(i as 0 | 1, 'height', input)));

    this.marginInput = this.byId<HTMLInputElement>('marginInput');
    this.clearanceInput = this.byId<HTMLInputElement>('clearanceInput');
    this.budgetInput = this.byId<HTMLInputElement>('budgetInput');
    this.budgetFill = this.byId('budgetFill');
    this.budgetText = this.byId('budgetText');
    this.changeList = this.byId('changeList');
    this.mediaInfo = this.byId('mediaInfo');
    this.signInfo = this.byId('signInfo');
    this.signInput = this.byId<HTMLInputElement>('signInput');
    this.selfCheckList = this.byId('selfCheckList');
    this.selfCheckSummary = this.byId('selfCheckSummary');

    this.marginInput.addEventListener('change', () => this.store.setEdgeMargin(Number.parseFloat(this.marginInput.value)));
    this.clearanceInput.addEventListener('change', () => this.store.setClearance(Number.parseFloat(this.clearanceInput.value)));
    this.budgetInput.addEventListener('change', () => this.store.setMaxAdjustments(Number.parseFloat(this.budgetInput.value)));

    this.byId('sampleBtn').addEventListener('click', () => this.handlers.onLoadSample());
    this.byId('signBtn').addEventListener('click', () => this.signInput.click());
    this.signInput.addEventListener('change', () => {
      const file = this.signInput.files?.[0];
      if (file) this.handlers.onPickSignFile(file);
      this.signInput.value = '';
    });
    this.byId('signClearBtn').addEventListener('click', () => this.handlers.onClearSign());
    this.byId('addShotBtn').addEventListener('click', () => {
      const id = this.store.addShot();
      requestAnimationFrame(() => this.cards.get(id)?.el.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
    });
    this.byId('selfCheckBtn').addEventListener('click', () => this.runSelfCheck());

    this.unsubscribe = store.subscribe(() => this.sync());
    this.runSelfCheck();
    this.sync();
  }

  destroy(): void {
    this.unsubscribe();
  }

  private byId<T extends HTMLElement = HTMLElement>(id: string): T {
    const node = this.root.querySelector<T>(`#${id}`);
    if (!node) throw new Error(`缺少元素 #${id}`);
    return node;
  }

  private commitTier(i: 0 | 1, field: 'width' | 'height', input: HTMLInputElement): void {
    const v = Number.parseFloat(input.value);
    if (Number.isFinite(v)) this.store.setTierSize(i, field, v);
    this.sync();
  }

  private runSelfCheck(): void {
    const summary = runSelfCheckSummary();
    this.selfCheckSummary.textContent = `通过 ${summary.passed}/${summary.total} 项`;
    this.selfCheckSummary.className = `selfcheck-summary ${summary.passed === summary.total ? 'all-pass' : 'has-fail'}`;
    this.selfCheckList.innerHTML = '';
    for (const r of summary.results) {
      this.selfCheckList.append(this.renderCheck(r));
    }
  }

  private renderCheck(r: SelfCheckResult): HTMLLIElement {
    const li = el<HTMLLIElement>('li', `selfcheck-item ${r.passed ? 'pass' : 'fail'}`);
    const head = el('div', 'selfcheck-head');
    head.append(el('span', 'selfcheck-icon', r.passed ? '✓' : '✗'), el('span', 'selfcheck-name', r.name));
    const detail = el('div', 'selfcheck-detail', r.detail);
    li.append(head, detail);
    return li;
  }

  private buildSkeleton(): DocumentFragment {
    const frag = document.createDocumentFragment();

    // ① 规格
    const spec = el('section', 'panel');
    spec.innerHTML = `
      <div class="panel-title">
        <span>① 小窗规格与调整预算</span>
        <span class="panel-hint">尺寸按原片像素</span>
      </div>
      <div class="tier-grid">
        <div class="tier-card" data-tier="0">
          <div class="tier-name">档一 · 大窗</div>
          <div class="tier-inputs">
            <label class="num-field"><span class="num-field-label">宽</span><input id="tierW0" class="num-input" type="number" min="1" step="1"></label>
            <span class="cross">×</span>
            <label class="num-field"><span class="num-field-label">高</span><input id="tierH0" class="num-input" type="number" min="1" step="1"></label>
            <span class="px-unit">px</span>
          </div>
        </div>
        <div class="tier-card" data-tier="1">
          <div class="tier-name">档二 · 小窗</div>
          <div class="tier-inputs">
            <label class="num-field"><span class="num-field-label">宽</span><input id="tierW1" class="num-input" type="number" min="1" step="1"></label>
            <span class="cross">×</span>
            <label class="num-field"><span class="num-field-label">高</span><input id="tierH1" class="num-input" type="number" min="1" step="1"></label>
            <span class="px-unit">px</span>
          </div>
        </div>
      </div>
      <div class="param-row">
        <label class="num-field grow"><span class="num-field-label">贴边留白</span><input id="marginInput" class="num-input" type="number" min="0" step="1"><span class="px-unit">px</span></label>
        <label class="num-field grow"><span class="num-field-label">避让间隙</span><input id="clearanceInput" class="num-input" type="number" min="0" step="1"><span class="px-unit">px</span></label>
      </div>
      <div class="budget-box">
        <div class="budget-head">
          <span>全片调整次数上限</span>
          <label class="budget-set"><input id="budgetInput" class="num-input budget-input" type="number" min="0" step="1"><span>次</span></label>
        </div>
        <div class="budget-meter">
          <div class="budget-bar"><div id="budgetFill" class="budget-fill"></div></div>
          <span id="budgetText" class="budget-text">0 / 3</span>
        </div>
        <div id="changeList" class="change-list"></div>
      </div>
      <div class="media-box">
        <div id="mediaInfo" class="media-info">尚未打开本地 MP4</div>
        <div class="media-actions">
          <button id="sampleBtn" class="btn btn-ghost" type="button">载入内置示例短片</button>
          <button id="signBtn" class="btn btn-ghost" type="button">载入手语画面（可选）</button>
          <input id="signInput" type="file" accept="video/mp4,video/*" hidden>
        </div>
        <div id="signInfo" class="sign-info" hidden>
          <span id="signName"></span>
          <button id="signClearBtn" class="link-btn" type="button">移除</button>
        </div>
      </div>
    `;

    // ② 镜头
    const shots = el('section', 'panel');
    shots.innerHTML = `
      <div class="panel-title">
        <span>② 镜头切点与保留区</span>
        <button id="addShotBtn" class="btn btn-small" type="button">＋ 新增镜头</button>
      </div>
      <p class="panel-tip">在左侧原片上拖动即可框选/调整该镜头保留区；用播放条上的「✂ 在播放头切分」录入切点。每个镜头只能选一个角、一档尺寸，整段都不得压住保留区。</p>
      <div id="shotList" class="shot-list"></div>
    `;

    // ③ 自检
    const check = el('section', 'panel');
    check.innerHTML = `
      <div class="panel-title">
        <span>③ 算法自检</span>
        <span id="selfCheckSummary" class="selfcheck-summary"></span>
        <button id="selfCheckBtn" class="btn btn-small" type="button">重新运行</button>
      </div>
      <ul id="selfCheckList" class="selfcheck-list"></ul>
    `;

    // ④ 说明
    const help = el('section', 'panel');
    help.innerHTML = `
      <details class="help-details" open>
        <summary>操作说明与排法规则</summary>
        <ol class="help-list">
          <li>顶栏「打开 MP4」选择本地短片（文件只在本机浏览器内处理，不会上传）；也可拖入窗口或载入内置示例。</li>
          <li>在播放条上把播放头移到切点，点「✂ 切分镜头」；也可直接改每张卡片的入点/出点，或「＋ 新增镜头」。</li>
          <li>选中镜头卡片后，在原片画面上拖框录入要保留的矩形（字幕、人物等）；框可拖动、四角可缩放，数值也可精确填写。</li>
          <li>用原片像素设定档一/档二的宽高，并设定全片调整次数上限与贴边留白。</li>
          <li>排法成功后，画面上的绿色小窗随播放与拖动进度自动切换位置；相邻镜头角或档不同即计 1 次调整。</li>
          <li>审完某镜头后点「🔒 锁定当前排法」；锁定值可在卡片上直接改选。改保留区或锁定都会立即重新排。</li>
          <li>无解时会保留全部锁定、撤下旧小窗预览，并在红色横幅与对应镜头卡片指出最早排不下去的镜头及原因。</li>
          <li>原片、手语参考片与排法齐备后，点顶栏「📮 送审到复核窗」把当前快照送到独立复核窗；复核员自行播放/暂停/拖进度，再送一版时对方点「接收」才切换，本窗改排、换片或关闭都不影响已送出的版本。</li>
        </ol>
      </details>
    `;

    frag.append(spec, shots, check, help);
    return frag;
  }

  private sync(): void {
    const s = this.store.state;

    syncInput(this.tierW[0], Math.round(s.tiers[0].width));
    syncInput(this.tierH[0], Math.round(s.tiers[0].height));
    syncInput(this.tierW[1], Math.round(s.tiers[1].width));
    syncInput(this.tierH[1], Math.round(s.tiers[1].height));
    syncInput(this.marginInput, s.edgeMargin);
    syncInput(this.clearanceInput, s.clearance);
    syncInput(this.budgetInput, s.maxAdjustments);

    this.mediaInfo.textContent = s.hasVideo
      ? `${s.videoName ?? '本地视频'} · ${s.frameWidth}×${s.frameHeight} px · 时长 ${formatClock(s.duration)}`
      : '尚未打开本地 MP4';

    if (s.signName) {
      this.signInfo.hidden = false;
      this.byId<HTMLElement>('signName').textContent = `手语画面：${s.signName}`;
    } else {
      this.signInfo.hidden = true;
    }

    // 镜头卡片对账
    const alive = new Set(s.shots.map((x) => x.id));
    for (const [id, card] of this.cards) {
      if (!alive.has(id)) {
        card.el.remove();
        this.cards.delete(id);
      }
    }
    s.shots.forEach((shot, i) => {
      let card = this.cards.get(shot.id);
      if (!card) {
        card = new ShotCard(this.store, shot.id, this.handlers);
        this.cards.set(shot.id, card);
        this.byId<HTMLElement>('shotList').appendChild(card.el);
      }
      card.update(i, s);
    });

    // 预算仪表
    const k = s.maxAdjustments;
    const used = s.plan?.adjustments ?? 0;
    const failed = s.diagnosis !== null;
    this.budgetText.textContent = failed ? `上限 ${k} · 无解` : `${used} / ${k} 次`;
    this.budgetText.classList.toggle('is-over', failed || used > k);
    const pct = k > 0 ? Math.min(100, (used / k) * 100) : used > 0 ? 100 : 0;
    this.budgetFill.style.width = `${failed ? 100 : pct}%`;
    this.budgetFill.classList.toggle('is-over', failed || used > k);

    // 调整分界清单
    this.changeList.innerHTML = '';
    if (s.plan && s.plan.changedBoundaries.length > 0) {
      for (const b of s.plan.changedBoundaries) {
        const a = s.plan.assignments[b];
        const c = s.plan.assignments[b + 1];
        const chip = el('span', 'change-chip');
        chip.textContent = `镜头 ${b + 1}→${b + 2}：${CORNERS.find((x) => x.id === a.corner)!.short}·档${a.tier + 1} → ${CORNERS.find((x) => x.id === c.corner)!.short}·档${c.tier + 1}`;
        this.changeList.append(chip);
      }
    } else if (s.plan) {
      this.changeList.append(el('span', 'change-empty', '当前排法全程无调整（所有镜头同角同档）。'));
    } else {
      this.changeList.append(el('span', 'change-empty', '无解：旧排法已撤下，解除冲突或放宽条件后在此列出调整点。'));
    }
  }
}
