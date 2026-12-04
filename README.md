# 手语小窗校样台（Sign PiP Proof）

给短片加手语小窗前的**位置校样页**：用 Vite + TypeScript 实现。打开本地 MP4，录入各镜头的切点与必须保留的矩形（字幕、人物等），按**原片像素**设定小窗宽高的**两档**尺寸；每个镜头在 **4 个角 × 2 档**中选一种，整段不得压住该镜头保留区；相邻镜头角或档不同记 **1 次调整**，全片次数不得超过设定上限。剪辑师可锁定已审镜头的角/档；改保留区或锁定后立即重排。无解时**保留全部锁定、撤下旧排法**，并指出**最早排不下去的镜头**；有解时绿色小窗随播放与拖动进度在原片上实时预览。

所有视频文件只在本机浏览器内读取/解码，不上传任何服务器。

## 快速启动（Docker Compose，推荐交付方式）

```bash
docker compose up --build
# 浏览器打开 http://localhost:8080
```

- 镜像为多阶段构建：`node:22-alpine` 内执行 `npm ci → npm run test → npm run build`，再由 `nginx:1.27-alpine` 托管 `dist/`。
- 容器内 nginx 监听 80，宿主机映射 **8080**；带 healthcheck。
- 停止：`docker compose down`。

> 若 8080 被占用，可改 `docker-compose.yml` 左侧端口，例如 `"18080:80"`。

## 本地开发（不用 Docker）

```bash
npm install
npm run dev        # http://localhost:5173 （已绑定 0.0.0.0）
npm test           # Vitest：25 个用例（含 120 组 DP/穷举对拍、锁定无解、happy-dom 整页冒烟）
npm run typecheck  # tsc --noEmit
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 本地预览构建产物 http://localhost:4173
```

## 操作流程

1. **打开 MP4**：顶栏「打开本地 MP4」、中央空状态按钮，或把 `.mp4` 拖进窗口；也可点侧栏「载入内置示例短片」（仓库 `public/sample.mp4`，若随包提供）。
2. **录入切点**：播放/拖动进度到切点，点播放条「✂ 在播放头切分镜头」；也可在每张镜头卡片直接改入点/出点（秒，两位小数），或「＋ 新增镜头」、删除镜头（时间区间自动并入相邻镜头）。进度条上的琥珀色刻度是各镜头入点。仓库内置 `public/sample.mp4`（12s、1280×720、三段各 4s，画面含左/中/右人物框与底部字幕带），可直接点「载入内置示例短片」练习 4s/8s 切分；该素材可用 `FFMPEG_BIN=/path/to/ffmpeg bash scripts/generate-sample.sh` 重新生成。
3. **录入保留区**：选中镜头卡片（或点卡片头部跳到该镜头）后，在原片画面上：
   - 空白处按下拖出矩形 = 新建保留区；
   - 框内拖动 = 移动；
   - 拖四个红色手柄 = 缩放；
   - 卡片里的 X/Y/宽/高数值框可精确按原片像素填写。
4. **设定小窗两档**：侧栏「① 小窗规格」直接填档一/档二的宽、高（原片像素；载入视频后按分辨率给出 16:9 比例的默认值），并设贴边留白、与保留区的避让间隙、全片调整次数上限。
5. **看排法与预览**：成功时顶部绿色横幅给出镜头数与调整次数/上限及分界清单；画面上绿色小窗按当前播放时间所属镜头的排法定位，播放跨切点或拖动进度都会即时切换；小窗标签显示镜头号、角位、档位与像素尺寸。可选「载入手语画面」把真实手语视频放进小窗并跟随主片播放/暂停/拖动同步。
6. **锁定已审镜头**：确认某镜头位置后点卡片「🔒 锁定当前排法」，其角/档成为硬约束，系统围绕锁定重新排其余镜头；锁定后卡片上的角/档分段按钮可直接改选（等同改锁定，立即重排），再点锁定按钮可解锁。
7. **无解处理**：红色横幅与对应镜头卡片标出「最早排不下去的镜头」（含时间码与原因），旧小窗预览立即撤下；所有锁定保留。横幅提供快捷动作：
   - 预算型失败：「预算提高到 N 次」（N 为忽略预算时的最少调整次数）；
   - 锁定几何冲突：「解锁该镜头」；
   - 任意失败：「定位最早失败镜头」（跳转并暂停到该镜头入点、高亮其保留框）。

侧栏「③ 算法自检」会在页面加载时运行 6 个确定性场景（含任务要求的**锁定后无解**），可点「重新运行」查看结果。

## 实现结构

```
index.html               Vite 入口（zh-CN）
src/
  main.ts                页面骨架、文件/拖放/示例/快捷键、横幅动作、mountApp() 组装
  solver.ts              纯函数求解器：几何避让 + 带预算 DP + 最早失败诊断（无 DOM 依赖）
  store.ts                应用状态仓库：镜头/保留区/锁定/排法；改动即 recompute；
                         无解时 plan=null（撤旧排法）而 locks 保留；shotAtTime()
  overlay.ts             Canvas 保留区编辑层：拖框/移动/四角缩放，源像素↔显示像素换算
  player.ts              播放器、进度条刻度、时间码、PiP 百分比定位与可选手语视频同步
  shotPanel.ts           右侧栏：规格/预算仪表/调整分界、镜头卡片、自检面板、说明
  selftest.ts            6 个确定性自检场景（页面面板与 Vitest 共用）
  dom.ts format.ts style.css
scripts/
  generate-sample.sh     用 ffmpeg 重新生成 public/sample.mp4（三段不同人物框/字幕带/镜头标注）
tests/
  solver.test.ts         几何规则、计数语义、预算/锁定、120 组随机 DP↔8^n 穷举对拍
  store.test.ts          状态语义：切分/删除/锁定捕获/锁定无解撤排/恢复
  selftest.test.ts       应用内自检场景必须全过
  ui-smoke.test.ts       happy-dom 整页挂载 + 真实按钮链路（锁定→无解→定位→解锁/提预算）
Dockerfile               多阶段：node:22-alpine 跑测试与构建 → nginx:1.27-alpine 托管
nginx.conf               SPA 回退、assets 长缓存、gzip、MP4 缓存
docker-compose.yml       8080:80 + healthcheck
```

### 算法要点

- 候选集 = 4 角 × 2 档 = 8；`pipRectFor()` 用原片像素与 `edgeMargin` 锚定四角；`isPlacementFeasible()` 校验尺寸有效、含边距不越界、与保留区（外扩 `clearance`）严格不相交（共边不算遮挡）。
- DP 层 = 镜头；状态 key = `角:档`，节点保存到达该状态的**最少调整次数**与父指针。转移代价 = 相邻选择角不同或档不同时 1（同时变化仍为 1）。只保留 `cost ≤ maxAdjustments` 的状态；同一 key 仅留最小代价（低代价路径支配高代价路径）。
- 某一层第一次没有可达状态时，该层下标即**最早排不下去的镜头**——它是从片首起在同一预算下第一个不存在任何合法前缀排法的镜头，定义可被穷举预言机逐前缀验证。
- 失败时另跑一次不限预算 DP，给出「排到该镜头最少需要几次」与「全片最少需要几次」，用于横幅量化提示和一键提预算；并区分 `geometry`（该镜头 8 种候选全灭，或锁定值本身与保留区冲突）与 `budget`（候选存在但调整预算/锁定链不可行）。
- 成功解取末层代价最小状态并沿父指针还原，因此给出的就是满足预算的**调整次数最少**排法；成功后 `changedBoundaries` 驱动横幅与卡片「↔ 调整点」标记。

## 实测记录（本仓库交付前）

- `npm run typecheck`：通过（strict + noUnusedLocals/Parameters）。
- `npm test`：**4 个测试文件 / 25 个用例全部通过，退出码 0**。其中：
  - `solver.test.ts` 11 个：几何坐标/共边/字幕带封角/尺寸越界/间隙、计数语义、预算 0 冲突最早镜头、锁定几何死路、约束满足，以及 **120 个确定性随机小实例与 8^n 暴力穷举在可行性与最早失败镜头上完全一致**；
  - `store.test.ts` 8 个：媒体初始化默认值、切分/删除合并、锁定捕获、**锁定冲突无解时 `plan=null`、diagnosis 指向镜头 3、两个 lock 保留、解锁即恢复**、改保留区触发 geometry；
  - `selftest.test.ts`：页面自检 6 场景全过，关键输出：
    - `[selfcheck] PASS 锁定后无解：保留锁定 / 撤下旧排法 / 指出最早镜头 / 解锁恢复 — 无锁定基线可排=true；锁定保留=true；旧排法已撤下=true；最早排不下去=镜头 3；解锁后恢复=true`
    - `[selfcheck] PASS 预算诊断：冲突链最少 2 次调整，上限 1 时指出镜头 4 并给出量化结论`
  - `ui-smoke.test.ts` 5 个（happy-dom 挂载真实 `main.ts`）：骨架与自检面板渲染、经「示例按钮 + loadedmetadata」链路载入后卡片/规格/横幅/PiP 百分比位置正确、卡片锁定按钮接线、冲突后红横幅/`data-earliest` 卡片/错误文案/PiP 撤下、「定位」跳转 8s 并暂停、卡片解锁恢复、横幅「提高预算」把上限改为 1 并恢复。
- `npm run build`：通过；产物 `dist/index.html` + `assets/index-*.css (≈19.5KB)` + `assets/index-*.js (≈49KB，gzip ≈17.5KB)`。
- `vite preview` 后 `curl` 核对：`/` 200、JS/CSS 资源 200 且 `content-type` 正确、标题正确。
- `docker-compose.yml` 结构按 Compose 规范编写（build/ports/healthcheck/restart），`Dockerfile` 内的测试与构建命令与本地一致。

## 已知限制与余项

- 仓库自带 `public/sample.mp4`（12s、1280×720、H.264/yuv420p/30fps、约 5.5MB；三段各 4s，含 SHOT 1/2/3 标注、左/中/右黄色人物框与底部字幕带），已用 ffprobe 校验流信息、抽取 2/6/10 秒三帧肉眼确认、并经 dev/preview 服务器 `HEAD /sample.mp4` 返回 200 与正确 `video/mp4` 长度。可用 `scripts/generate-sample.sh` 重新生成（需要带 libx264 + drawtext/freetype 的 ffmpeg）。
- **本沙箱没有 Docker daemon（也无 docker CLI / 无 root），因此未能在本机实际 `docker compose up --build`**；已用与镜像内相同的 Node 22 工具链完成依赖安装、`npm test`（25 用例）、`npm run build` 与静态服务 HTTP 核对，Dockerfile 内的测试/构建命令与本地一致。请在有 Docker 的环境执行一次 `docker compose up --build` 做最终验收（镜像构建会再跑一遍测试）。
- 沙箱无 Chromium/系统图形库，未做真实浏览器像素级 E2E（如肉眼核对拖框手感、视频解码与 PiP 画面同步）；DOM 接线由 happy-dom 冒烟覆盖，几何与排法由单测/穷举覆盖，示例片已抽帧确认。建议在浏览器里用真实 MP4 走一遍拖框与锁定流程。
- 时间录入以秒为单位（0.01s 步进），未做帧号/帧率换算；切点区间允许手工编辑出重叠/空隙，预览按时间最近镜头兜底，求解只依赖镜头顺序与各自保留区。
- 小窗内容目前是位置占位框（可选载入同源时长的手语视频做同步参考）；最终合成（ffmpeg/剪辑软件）不在本页范围内，本页交付的是**位置与排法校样结论**。
- 求解目标是「满足约束的最少调整解」；角/档之间暂无剪辑偏好权重（例如偏好右上），如需要可在 DP 代价中加入偏好或在锁定之外增加「建议但不锁定」的软偏好。
