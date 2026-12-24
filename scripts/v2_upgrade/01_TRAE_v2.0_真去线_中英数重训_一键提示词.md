# TRAE 一键执行提示词 · WBreeze v2.0（真去横格线 + 真实学习英文数字 + 纯矢量重构重训）

> 直接把下面整段发给 TRAE 执行。这是**从源头重来**的正道方案：彻底抛弃被横格线污染且 0 英数样本的 `v129_ckpt`，重新做「整页去横格线 + 同时收割中文/英文/数字真迹 + 从官方干净权重联合重训 LoRA + 光滑矢量重构重烘」。

---

你是写清风（WBreeze）项目的全栈与深度学习工程专家。实查确认：此前 `v1.30~v1.33` 反复出现“字底残留横线 + 英文数字仍是计算机字体 + 汇报和截图对不上”，根本原因只有两个：
1. `v129_ckpt/w4/lora_latest.pt` 训练集带横格线，且 **0 个英文/数字样本**；
2. 前端在报告里说切回干净底座，但实际渲染截图 `v1.33-zh.png` 与 `v1.32-zh.png` 仅有 1.2% 像素差异，**旧的带横线字形根本没有去掉**。

请严格按以下 4 步执行 **WBreeze v2.0 纯净重训与验证**（每一步必须输出真实文件与像素验证，严禁空口汇报）：

### 第 0 步：备份当前版本
将 `src/assets/fonts/WBreeze-W4-*` 与 `docs/competition_evidence/写清风-WBreeze-v1.33-离线体验版.html` 备份到 `handing/_corpus_cache/v133_safe_backup/`。

### 第 1 步：真去横格线 + 同时收割【中文 + 英文 + 数字】
在项目根目录运行：
- `python scripts/v20_clean_retrain/step1_clean_deline_and_harvest_all.py --writer w4`

完成后**必须先打开并核验两张目检拼图**：
1. `handing/_corpus_cache/_preview/v20-clean-cjk-w4.png`（确认 **0 条底部/顶部横格线残影**）
2. `handing/_corpus_cache/_preview/v20-clean-latin-w4.png`（确认确实收割到了本人真实手写的 `A-Z / a-z / 0-9`，且无横格线）

> 若某页拍照光线特殊导致仍有极少数横线残影，请先调严 `has_residual_horizontal_line` 并重跑 Step 1，**绝不允许带横线的图进入 Step 2！**

### 第 2 步：从官方干净底座联合重训 LoRA（中文 + 英文 + 数字）
在项目根目录运行（脚本内置 `WeightedRandomSampler`，自动对英文/数字做 4× 均衡过采样）：
- `python scripts/v20_clean_retrain/step2_retrain_clean_lora_cjk_latin.py --writer w4 --steps 2400 --latin-oversample 4.0`

**红线**：严禁加载旧的 `handing/_corpus_cache/v129_ckpt/w4/lora_latest.pt`！必须从 `fontdiffuser/FontDiffuser/ckpt/` 官方干净权重起步。

### 第 3 步：纯净重烘全字库 + 光滑矢量重构 + 残线零容忍审计
运行：
- `python scripts/v20_clean_retrain/step3_bake_and_vector_reconstruct.py --writer w4 --batch-size 8`

核验 `handing/_corpus_cache/_preview/v20-audit-cjk.png` 与 `v20-audit-latin.png`：
1. 输出 JSON 中 `residual_horizontal_line_glyphs` 必须为 **`0`**；
2. 英文与数字不再是计算机字体，也不是崩坏的 `e→z / 0,1 碎点`，而是清晰可读、带个人笔锋的手写体；
3. 汉字「清、馆、静、能、听、整、理、声、三、年」**0 底部虚线横杠**。

### 第 4 步：前端真正接通新字库并做像素级防假验证
1. 在前端主画布上确认**真正渲染的是新编译的 `WBreeze-W4-Personal.woff`（v2.0）**（同时覆盖中文、英文、数字），删除所有指向旧版/空壳的混淆开关，保证 `v2.0-zh.png` 和 `v2.0-mixed.png` 直观体现新字形。
2. 同步 `package.json` / `package-lock.json` 到 `2.0.0`，运行 `npx vitest run`、`npm run build`、`npm run build:single`。
3. 重新截图输出 `v2.0-zh.png`、`v2.0-mixed.png`、`v2.0-ui-desktop-1440.png`、`v2.0-vs-v1.33-compare.png`，并用 Python 脚本计算 `v2.0-zh.png` 与 `v1.33-zh.png` 的**实际像素变化率**（写入封箱报告，证明画面确实发生了实质重绘而非旧图复用）。
4. 打包 `WBreeze-v2.0-deliverables.zip`（严禁包含原始照片、`.pt/.pth` 权重或含本机绝对路径的内部 JSON）。
