# TRAE 一键执行提示词 · WBreeze v2.1（真·笔画中轴矢量重构 + 彻底取消英数楷体斜切）

> 直接发给 TRAE 执行即可。本升级**零重新训练**，直接基于你 v2.0 已经学好的中英数数据，把「粗糙位图外轮廓描边」升级为**真正的「1px 笔画中轴骨架 → 剪毛刺 → 样条平滑 → 0.5mm 变宽笔锋重新写出」**，并彻底移除前端对英文/数字的 `KaiTi + skewX(-0.085)` 假手写逻辑！全程约 3~5 分钟。

---

你是写清风（WBreeze）项目的图形与全栈工程专家。实查 `v2.0` 发现两处关键症结：
1. `v2.0` 前端代码在 `vectorFontDirect` 分支中，对英文字母和数字仍执行了 `h && e.transform(1,0,-.085,1,0,0)` 并继续走系统楷体——**根本没有使用 v2.0 新学到的真实手写英数字形！**
2. `v2.0` 的 `step3` 用的是 `cv2.findContours` 外轮廓描边（把 96px 模糊位图原封不动描边），不是真正的**笔画中轴矢量重构**。

请严格按以下 4 步升级至 **WBreeze v2.1（真·笔画中轴矢量重构版）**：

### 第 0 步：备份 v2.0
将 `src/assets/fonts/WBreeze-W4-*` 与 `docs/competition_evidence/写清风-WBreeze-v2.0-离线体验版.html` 备份到 `handing/_corpus_cache/v20_safe_backup/`。

### 第 1 步：运行真·笔画中轴骨架矢量重构引擎（零重训）
在项目根目录运行：
- `python scripts/v21_stroke_reconstruct/v21_stroke_reconstruct.py --writer w4`

完成后打开 `handing/_corpus_cache/_preview/v21-before-after-reconstruction.png` 核查：
- 上行：原始 96px 学习图；
- 下行：**中轴骨架剪毛刺 + 样条平滑 + 0.5mm 变宽笔锋重构后的光滑矢量轮廓**（无崎岖锯齿、无横格线残影、中文和英数笔粗完全统一）。

### 第 2 步：彻底移除前端「英数楷体斜切」假手写，全部直绘重构字库！
检查前端 `drawHighResGlyph` 的 `vectorFontDirect` 分支：
1. **彻底删除对英数施加的 `skewX(-0.085)` 与 `KaiTi` 分支**：中文字、英文字母（`A-Z a-z`）、数字（`0-9`）**统一直接调用刚重构生成的 `WBreeze-W4-Personal.woff`** 进行高清矢量直绘！
2. 确认标点符号继续保持克制的超细矢量路径与左下角贴底锚定。
3. 同步版本号至 `2.1.0`（`package.json`、`package-lock.json` 与演示文案 `WBreeze v2.1`）。

### 第 3 步：全量验收与像素对比证明
1. 运行 `npx vitest run`、`npm run build`、`npm run build:single`（生成 `docs/competition_evidence/写清风-WBreeze-v2.1-离线体验版.html`）。
2. 输出 `v2.1-zh.png`、`v2.1-mixed.png`、`v2.1-ui-desktop-1440.png`、`v2.1-vs-v2.0-compare.png` 到 `docs/SCREENSHOTS/`。
3. 用 Python 计算 `v2.1-mixed.png` 与 `v2.0-mixed.png` 的**实际像素变化率**（证明英数已真正告别 `KaiTi` 计算机字体、中文已完成光滑中轴重构）。
4. 写入封箱报告，更新 `DEV_LOG.md`，打包 `WBreeze-v2.1-deliverables.zip`（严禁包含原始照片、`.pt/.pth` 权重或含本机绝对路径的内部 JSON）。
