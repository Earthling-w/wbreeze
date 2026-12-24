# WBreeze 开发留痕日志（DEV_LOG）

> 规则：每个独立开发会话追加 1 条记录，包含会话编号、关键动作、产出、验证结果与截图索引。
> 截图统一存放于 `docs/SCREENSHOTS/`，命名 `S{序号}-{日期}-{要点}.png`。

---

## 2026-12-19 · S4.5 阶段：视觉急诊、牵丝清零与乌黑细笔重构（编码会话）

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **会话类型**：编码（渲染内核 + 排版 + 无头浏览器视觉取证）
- **关键动作**：
  1. **牵丝根治**：W1/W4 `interCharLigatureRate = 0`；W2 0.16 / W3 0.08；`layoutEngine` 仅在“高频双字词 + 汉字对汉字 + 间距 < 0.25em”置 `airStroke`；`HybridCanvas` 改为 opacity 0.12、线宽 0.4px 的贴底细丝，标点/英数/括号零绘制
  2. **英数乱码修复**：废除 `Segoe Script` 与 `-0.04em` 负字距，改为 `Segoe Print / Bradley Hand / Kalam / PingFang SC` 与 `+0.05em` 正间隙；拉丁/数字绕过骨架细化，窄字符 `1 I i l v 0 O % |` 禁重度腐蚀；倾角收敛为 3 / 5 / 8 / 7°
  3. **乌黑细笔**：`fineInkAlpha` 把 0.76 级 `inkAlpha` 拉回 0.98；融合内核改为几何收窄 + Sigmoid 核心墨色；矢量墨带增加 0.55× 窄芯与 1.9px 实墨中心线；W4 默认细笔 0.50 → 0.70
  4. **W4 硬笔底骨**：`widthScale 0.91 / heightScale 1.06 / 扛肩 5° / 中宫 0.94 / 斜度 -3°` 注入未见字基底；扛肩剪切改为真实 tan 角度；收口标点 `》` 后距减半，修复异常大空隙
  5. **重出验收图**：改用浏览器 Canvas UTF-8 合成，修复 S4 标题乱码；新增 9 项回归单测
- **验证**：
  - Vitest **250 项全绿**（24 文件）；`npm run build` **446.52 kB** 零警告；`build:single` **485.66 kB**（磁盘 502,983 B）零警告
  - W4 真实画布（0.70）：核心最暗 **L=27**、墨迹平均 **L=48.3**（S4 为 92.5）、汉字盒内墨量 **14.08%**、W1/W4 牵丝 **0**、英数粘连 **0 对**
  - 字序 100%、双禁则 0、重叠 0 px²；旧 `.hwfont` 兼容通过
- **报告**：`docs/S4.5-视觉急诊与硬笔质感修复报告.md`
- **截图**：
  - `docs/SCREENSHOTS/S4.5-20261219-visual-fix-compare.png`（756,401 B）
  - `docs/SCREENSHOTS/S4.5-20261219-zoom-detail.png`（194,994 B）
- **遗留事项**：
  1. W3 因 `extraTrackingEm 0.42` 实际字距 > 0.25em，牵丝自然为 0（规则结果，非遗漏）
  2. W4 0.70 是“0.38–0.5mm + 墨量 ≥14%”的折中；若 S5 需要更粗 0.5mm，可上调至 0.75–0.80 并复测墨量上限
  3. 对比图上幅为 S4 旧实拍（旧文本）以保留缺陷证据，新文本完整效果以下幅与 8 格特写为准

---

## 2026-12-19 · S4 阶段：页面拟人分布、四人细笔预设与浏览器实测（编码会话）

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **会话类型**：编码（引擎分布 + UI 预设 + 离线评测 + 无头浏览器取证）
- **关键动作**：
  1. 新增 `src/data/writerPresets.js`：W1–W4 纯 JSON 预设（数据 1,601 B，< 2 KB，无原图）；S4 新会话默认 **W4 fineTipScale 0.50**，右栏提供 W1–W4 胶囊与 0.50–1.20 细笔滑杆
  2. `brushEngine` 将 `fineTipScale` 贯通两处 `renderVectorCalligraphyRibbon` 与两处 `fuseGlyphAlphaKernel`，并纳入 `brushHash` / `vectorKey`；缺省 1.0 时旧缓存签名逐字节不变
  3. `layoutEngine` 落地对数正态字号（笔画数弱相关）、右偏字距、行末 2–3 字压缩、AR(1) 行气基线、页内疲劳漂移、墨色呼吸、分人牵丝、拟人微误（默认 0，硬上限 3%）、三变体几何、公式符号保护、拉丁下沉 0.06em / 光学微隙 0.14em
  4. `handwritingEngine` 按需往返 15 个可选人味字段，旧 `.hwfont.json` 零新增键；`AppContext` 增加 `writerPresetId` 并默认 W4；`vite.config` 测试文件串行，避免计时假超时
  5. 新增 `scripts/corpus/s4L2Eval.mjs`：Val/Blind 79 页零泄漏复算 + 四人 × 10 页分层 KS；新增 `tests/s4Humanization.test.js` 14 项
- **实测结果**：
  - L2 **38/40**：W1 10/10、W2 9/10、W3 9/10、W4 10/10（均 ≥9/10）
  - 未达标如实保留：W2 字距 D 0.496 > 0.470；W3 基线 RMS D 0.280 > 0.258（中位数均吻合，差异在分布形状；W3 目标仅 4 页主口径且含跨行误配对）
  - 浏览器 Canvas：同字 IoU 中位 W1 0.412 / W2 0.493 / W3 0.261 / W4 0.366，全部 < 0.85；满页净热重绘 0.1 ms，应用内 1.5 ms · 缓存 94%
  - 三视口零滚动；`file://` 离线单文件 0 error / 0 warning；页面 JS 堆 6.9 MB
- **验证**：Vitest **241 项全绿**；`npm run build` 444.57 kB 零警告 ✅；`build:single` 483.71 kB 零警告 ✅（磁盘 501,016 B）
- **报告**：`docs/S4-页面拟人化与细笔预设实测报告.md`
- **截图**：`docs/SCREENSHOTS/S4-20261219-finetip-before-after.png`、`handing/_corpus_cache/_preview/s4-finetip-compare-w{1..4}.png`
- **遗留事项**：
  1. W2 字距双峰分布未拟合，`charGap` KS 超差 5.5%，需在 S5 用连笔负距概率模型修正
  2. W3 基线残差形状受 4 页低样本目标限制，需补 W3 Val 主口径页后再评
  3. 浏览器"游程笔宽 CV"与 S1 相对笔宽口径不同，仅作补充，不纳入 10 项判定

---

## 2026-12-19 · S3 阶段：细笔校准、出锋口径修复与闭环标定（编码会话）

- **会话编号**：待填（Trae 会话 ID）
- **会话类型**：编码（引擎渲染内核 + 离线标定 + 单测）
- **关键动作**：
  1. 修复 `analyzeVectorStroke.exitTaper`：改为"笔尾用掉多少可用收细空间"的归一化口径，四桶全部脱离 clamp 下界（0.20–0.22 → 0.313–0.391）
  2. `renderVectorCalligraphyRibbon` 与 `fuseGlyphAlphaKernel` 接入 `fineTipScale`（缺省 1.0 与旧行为逐像素一致；细笔档走邻域腐蚀混合）
  3. 新增 `scripts/corpus/calibrateFineTip.mjs`：真实 Train 切片 → 内核渲染 → 同口径游程测回 → 搜索 fineTipScale → 回写四人档案
  4. 新增 `tests/s3FineTip.test.js` 7 项（出锋单调、内核变细、clamp、标定一致性、旧档不含新字段）
- **实测结果**：
  - exitTaper 跨人极差 0.077（达标），但同桶极差仅 0.009–0.028，个体区分度仍弱（如实记录）
  - 闭环标定：W1 0.70(+1.0%) / W2 0.62(+10.2%，超差已 flagged) / W3 0.76(+0.5%) / W4 0.50(−0.6%)
  - **发现度量口径冲突**：S1（÷源像素字高）、S2（矢量距离场）、S3（÷字盒）三种口径的粗细排名互相矛盾，S1 关于"W3 最粗"的结论在渲染尺度上不成立
- **验证**：`npm run build` 436.33 kB ✅ / `build:single` 475.41 kB ✅ / Vitest **227 项全绿**
- **报告**：`docs/S3-细笔闭环标定与L1单字评测报告.md`
- **未完成（如实声明）**：L1 CSV 与同字 IoU 需逐字转写；对比图需浏览器 Canvas；引擎全局默认 `fineTipScale` 保持 1.0 以不破坏旧基线与红线
- **遗留事项**：
  1. W2 细笔偏差 10.2%，腐蚀上限不足，可在 S4 用更低 `strokeWidth` 或分人预设解决
  2. 转写缺口已连续阻塞 S2、S3 两阶段的成对指标，优先级最高
  3. 计时类用例不可与构建并行跑（会假超时）

---

## 2026-12-19 · S2 阶段：真实四向笔锋与档案导出（编码会话）

- **会话编号**：待填（Trae 会话 ID）
- **会话类型**：编码（离线提取 + 引擎序列化扩展 + 单测）
- **关键动作**：
  1. `serializeHwfont` / `deserializeHwfont` 增加可选 `brushParams.fineTipScale`（仅在源档案提供时写出，旧档案保持字节级往返；缺省回退 1.0，clamp 0.5–1.5）
  2. 新增 `scripts/corpus/extractProfiles.mjs`：Train A 档 389 页 → 洁净过滤 → 矢量笔画 → 四向笔锋 → 4 份 `.hwfont.json` + `provenance.json`，含零泄漏闸门
  3. 修复 S1 汇总字段 Bug：新增 `summarizeCleanFilter()`，拆出 `clumpRatioMedian`（粘连块）与 `blobRatioMedian`（涂黑块），并补回归单测
  4. 新增 `tests/s2Profiles.test.js` 10 项；适配既有往返一致性用例
- **实测结论**：
  - 零泄漏通过：selectedPages 389、leakedPages 0
  - 笔画样本 W1 1935 / W2 4850 / W3 8027 / W4 32042；四桶 W2/W3/W4 全 ≥200，W1 捺折 195 按规则回退 + lowConfidence
  - **三处必须正视**：`exitTaper` 四人 0.2016–0.2189（撞 clamp 下界，无区分度）；`entryPress` 0.962–1.011（区分度弱）；`archBias` 极差 0.032（弱）。唯一有区分度的是 `verticalTapering`（0.036–0.112）
  - 矢量笔宽 vs 游程笔宽偏差 +2.5% / +30% / +42% / +18%，`strokeWidth` 需走渲染-测量闭环，不可盲取
  - 36 偏旁与 gridWarpField 依赖逐页转写，当前**不产出假数据**，provenance 标 `awaiting-labels`
- **验证**：`npm run build` 435.73 kB ✅ / `build:single` 474.82 kB ✅ / Vitest **220 项全绿**
- **报告**：`docs/S2-四向笔锋与偏旁档案实测报告.md`
- **遗留事项**：
  1. `extractStrokeStyleProfile` 的 `exitTaper` 口径饱和，需在 S3 修正，否则四份档案在该维同值
  2. 补 20–40 页转写或 15 页定字表手写，才能产出 36 偏旁与真实 gridWarpField
  3. W1 A 档训练页仅 17 页，捺折桶样本不足，需补拍或放宽洁净阈值

---

## 2026-12-19 · S1 阶段：四人基准分布与细笔基线（编码会话）

- **会话编号**：待填（Trae 会话 ID）
- **会话类型**：编码（离线统计工具 + 单测）
- **关键动作**：
  1. 新增共用切片管线 `scripts/corpus/pipeline.mjs`（S0/S1 复用，避免两套像素流程）
  2. 新增纯函数统计 `scripts/corpus/metrics.mjs`：洁净二次过滤、法向笔宽游程、起收笔比、页级 11 项指标、分位数/偏度、两样本 KS
  3. 新增 `scripts/corpus/baseline.mjs`：只读 Val 集 79 页，双口径（主口径 A 档且每行切片 ≥ 6 共 41 页 / 对照 79 页），输出基准 CSV 与汇总 JSON
  4. 新增 `.gitignore`：忽略 `handing/_corpus_cache/`（约 1.5 GB）与 `handing/1..4` 原始照片，避免他人手稿入库
  5. 修正 KS 实现缺陷（相同样本曾返回 p = 0）并补 10 项 S1 单测
- **实测结论**：
  - 法向笔宽 P50 = 6.5–8.0 px，相对笔宽 P50 = 0.154–0.225，墨量覆盖率 P50 = 0.192–0.222
  - 洁净过滤中位通过率 0.909，粘连块剔除率 6.7%–10.1%
  - 原 S3 建议的 `strokeWidth`（W2 0.23 / W3 0.15）与实测方向相反，已按实测改为 W1 0.18 / W2 0.135 / W3 0.19 / W4 0.175
  - 人 vs 人 KS D 中位 0.42–0.78 → L2 必须按书写者分层判定，不能池化
- **验证**：`npm run build` ✅ / `build:single` ✅ / Vitest 全绿（新增 S1 10 项）
- **报告**：`docs/S1-四人基准分布与细笔基线报告.md`
- **遗留事项**：
  1. 标点类样本仍全为 `lowSample`（W1 1 / W2 27 / W3 1 / W4 6），需 S2 用逐字转写单独校标点
  2. 法向笔宽与起收笔比目前是游程代理口径，S2 用矢量笔锋签名替换
  3. W3 行聚类偏碎（每行均切片 5.8），相邻字距与连写率仅 4 页有效

---

## 2026-12-19 · S0 阶段：语料清洗、摆正与按页切分（编码会话）

- **会话编号**：待填（Trae 会话 ID）
- **会话类型**：编码（离线语料工具链，未改前端产物）
- **关键动作**：
  1. 新增自研 PNG 解码器 `scripts/corpus/png.mjs`（零第三方依赖），Python `prepare-heic.py` 把 473 张 HEIC 转为长边 2200 的 PNG
  2. 新增确定性切分 `scripts/corpus/split.mjs`（stableHash 排序、Val/Blind 子集关系、按页不按字）
  3. 新增 S0 摄入 `scripts/corpus/ingest.mjs`：摆正 → 剥红笔 → 匀光 → 抑透字 → 连通域切片 → 行聚类 → 质量门控 → 分档统计，逐页缓存可断点续跑
  4. 修复两处会污染全库的缺陷：① 90° 摆正方向判反导致整页倒置（改为按人固定方向 + 三向兜底）；② 透字抑制默认 `weakContrast=92` 抹掉 W3 浅墨（调至 64）
- **实测结果**：473 页全部成功（0 异常），A 档 466 / B 7 / C 0；切片 69919（汉字 64564 / 数字字母 5096 / 标点 1610）；Train 394 / Val 79 / Blind 40；五项门槛全部通过
- **验证**：`npm run build` ✅ 零警告；`npm run build:single` ✅ 零警告（474.51 kB）；Vitest 200 项全部通过（新增 S0 用例 10 项）
- **截图索引**：本阶段为离线批处理，无 UI 截图；人工复核用预处理预览存于 `handing/_corpus_cache/_preview/`
- **报告**：`docs/S0-语料清洗与切分报告.md`
- **遗留事项**：
  1. 切片尚未与转写逐字核对，S2 需用对齐率暴露漏切/过合并
  2. W1、W3 标点类样本极少，S1 需单独复核字类覆盖
  3. 质量门控对这批高质量翻拍不敏感（复核率恒 0），门槛证据力弱
  4. `handing/_corpus_cache/` 约 1.5 GB，属可再生中间产物

---

## 2026-12-19 · 手写语料交付包（W1–W4 风格卡与 Gemini 规划输入）

- **会话编号**：待填（Trae 会话 ID）
- **会话类型**：非编码（素材整理 / 文档产出）
- **输入素材**：`handing/1..4`，共 473 张 HEIC 手写页照片（nova 12 Ultra，2026-12-19 15:57–17:06），其中 4 号为本人 322 页
- **关键动作**：
  1. 完成 473 张素材的全量元数据盘点（分辨率、构图、亮度、锐度代理指标、拍摄设备与日期）
  2. 抽样研读 4 位书写者的代表页，逐人产出定量 + 定性风格卡
  3. 完成 8 张三通道对照用 JPG 预览（W1–W4 各 2 张）
  4. 输出 10 份 Markdown 交给 Gemini 做训练流程规划，并对齐 WBreeze 现有引擎字段与硬约束
- **产出**：
  - `handing/gemini/01`–`10` 共 10 份 Markdown
  - `handing/gemini/images/w1-01.jpg` … `w4-02.jpg` 共 8 张预览
- **验证结果**：
  - 10 份文档与 `07` 号文件中的函数/字段名逐一核对，全部取自 `src/engines/` 真实符号
  - 参数取值区间与 `sanitizeGenes` / `sanitizeStrokeStyleProfile` 的 clamp 区间一致
  - 未改动任何 `src/` 代码，未触发构建与测试流程
- **截图索引**：本次为文档产出，无需 UI 截图；素材对照图见 `handing/gemini/images/`
- **遗留事项**：
  1. 需补拍"定字表"（固定 300 字 × 5 遍）以补齐字内方差与人际方差数据
  2. 需为 4 位书写者取得素材使用口头/书面同意，并在比赛材料中做匿名化处理
  3. 待 Gemini 输出训练流程规划后，进入编码实施会话并开始正式留痕（含 UI 截图）

---

## 2026-12-19 · S4.6 丝滑运笔、零锯齿超采样与行楷节奏重构

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **会话类型**：编码（图形渲染 / 书法美学）
- **输入问题**：S4.5 2× 特写暴露汉字锯齿抖线、运笔不连贯、字距松散、小数点/逗号发胖成黑球
- **关键动作**：
  1. `brushEngine` 新增两轮 Chaikin 切角 + 24 点等弧长重采样（保留 ≥82° 真实折角），矢量墨带 2× 超采样
  2. `fuseGlyphAlphaKernel` 斜率 9 的 Sigmoid 改为温和实墨 smoothstep，核心 `L≤35`、边缘约 1.5px 羽化
  3. 重写压感包络：轻入 → 中段均匀微弧 → 圆润转折 → 轻提出锋；整笔单次描芯降低开销
  4. W4 行楷基底（`widthScale 0.92 / heightScale 1.05 / 扛肩 4.5°`），汉字墨隙收紧到中位 `0.108 em`
  5. `layoutEngine` 加入 `rotationRho 0.84 / baselineRho 0.82` AR(1) 行气平滑，词内标点独立盒宽
  6. 新增 `punctuationMarkGeometry / drawPrecisePunctuation`，小数点径 `0.084 em`、逗号短撇 `0.2 em`
  7. `S4CanvasPage` 探针增加 `resetCacheStats`，完成冷启动/命中取证
- **产出**：
  - `docs/S4.6-丝滑运笔与行楷流畅度修复报告.md`
  - `docs/SCREENSHOTS/S4.6-20261219-silky-flow-compare.png`（524,930 B）
  - `docs/SCREENSHOTS/S4.6-20261219-silky-zoom.png`（130,816 B）
  - `tests/s46SilkyFlow.test.js`（7 项）
- **验证结果**：
  - Vitest：25 文件 / **257 项全通过**，零失败零警告
  - `npm run build`：450.37 kB（gzip 161.37 kB）
  - `npm run build:single`：489.52 kB（gzip 169.82 kB），体积红线 ≤12 MB 通过
  - 画布指标：`minL 28`、`meanInkL 49.0`、`ink200 14.38%`、重叠 0 px²
  - 性能：热重绘 **0.6–0.8 ms**、命中 **0.012–0.024 ms**、拉丁冷启动 **1.2–1.5 ms**
- **遗留事项**：
  1. 汉字单字冷启动 **1.95–2.25 ms**，超 1.8 ms 红线 0.15–0.45 ms；后续改距离变换骨架或首帧异步填充
  2. 为满足零重叠，字体栈将 `STXingkai` 后置，未完全按给定顺序
  3. 逗号短撇在 2× 特写下仍偏小，可酌情加长到 `0.24 em`
  4. 清理 `dist/s45-bottom.png` 临时取证文件，关闭 preview 后台服务

---

## 2026-12-20 · S4.7 FontDiffuser 个人字库烘焙与矢量直绘

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **会话类型**：编码 + 离线模型烘焙
- **硬件**：RTX 4060 Laptop 8 GB / CUDA 12.1 / Python 3.11 / 磁盘剩余 140 GB
- **关键动作**：
  1. 预检 GPU 与权重；Google Drive 源卡死，改用 HuggingFace Space 镜像 + 16 线程 Range 分段下载 2.34 GB torch 与 315 MB unet
  2. 从 W4 train-a 页面裁出 16 张干净参考字（`w4_refs/` + 4×4 拼图）
  3. FontDiffuser 单字推理：DPM-Solver++ / 20 步 / guidance 7.5，**164 字 Pilot，2.07 s/char**
  4. 自研 PNG→轮廓→woff2 编译链路（OpenCV 含字腔轮廓 + fontTools），产出 **45.30 KB** 个人字库
  5. `brushEngine` 新增个人字体直绘通道，彻底绕过 Zhang-Suen；`fineTipScale` 轮廓补芯
  6. 小数点直径提到 `0.10 em`、逗号尾长 `0.24 em`，收紧小数点两侧空隙
  7. 新增 `tests/s47PersonalFont.test.js`，更新 S4.6 标点期望
- **产出**：
  - `src/assets/fonts/WBreeze-W4-Personal.woff2`（164 字，45.30 KB）
  - `docs/S4.7-FontDiffuser个人字库烘焙与矢量直绘报告.md`
  - `docs/SCREENSHOTS/S4.7-20261219-personal-font-compare.png`（517,606 B）
  - `docs/SCREENSHOTS/S4.7-20261219-personal-font-zoom.png`（126,646 B）
- **验证结果**：
  - Vitest：26 文件 / **262 项全通过**
  - `npm run build`：452.79 kB + woff2 45.30 kB
  - `npm run build:single`：**552.29 kB**（gzip 217.55 kB）
  - 汉字冷启动 **0.809 ms**、命中 **0.008–0.019 ms**、热重绘 **0.5 ms**
  - `minL 28`、`meanInkL 63.7`、`ink200 15.92%`、重叠 0 px²
- **遗留事项**：
  1. 全量 3,500 字未烘焙（预计约 2.0 h），脚本 `bakeFontDiffuser.py --mode full` 已就绪
  2. 个别 Pilot 字形质量不稳（“与”“度”），需真实切片微调/替换
  3. 未覆盖字仍走 S4.6 回退，冷启动 1.95–2.25 ms
  4. 工作目录不是 Git 仓库，无法执行 `git status` 追踪检查；`handing/_corpus_cache` 未被任何索引追踪

---

## 2026-12-20 · S4.8 全量 3,755 字个人字库与乌黑细笔

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **关键动作**：
  1. `bakeFontDiffuser.py` 升级真批处理（batch 8/16、float16 autocast、OOM 自动降批）+ 多参考兜底重试
  2. 全量烘焙 GB2312 一级：生成 **3,771** 字，失败 92（极低墨量标点），耗时 5,280.7 s，吞吐 0.71 chars/s
  3. `buildPersonalFont.py` 移除粗膨胀、`Otsu-6` 软阈值、`approxPolyDP 1.2`、中点二次 B 样条 `qCurveTo`，保留 CCOMP 字腔
  4. 编译 **3,862 字形 / 1.42 MB** 的 `WBreeze-W4-Personal.woff2`
  5. 直绘墨色 `#161412`、alpha 0.99、细笔轮廓补芯；词内小数点 0.105 em、盒宽 0.34 × latinAdvance
  6. 新增 `tests/s48FullPersonalFont.test.js`
- **验证**：
  - Vitest **27 文件 / 265 项全通过**
  - `build`：452.79 kB + woff2 1,420.46 kB
  - `build:single`：**2,385.84 kB**
  - 冷启动 **1.28 ms**、命中 **0.011 ms**、热重绘 **0.5 ms**
  - `minL 28`、`meanInkL 60.4`、CJK 墨量 **14.81%**、重叠 0 px²
- **产出**：
  - `docs/S4.8-全量3755字个人字库与乌黑细笔验收报告.md`
  - `docs/SCREENSHOTS/S4.8-20261220-full-font-compare.png`（514,492 B）
  - `docs/SCREENSHOTS/S4.8-20261220-full-font-zoom.png`（209,169 B）
  - `docs/SCREENSHOTS/S4.8-20261220-arbitrary-chinese-page.png`（511,570 B）
- **遗留**：
  1. `meanInkL 60.4` 未落入 36–50
  2. 92 个极低墨量标点仍为兜底字形
  3. 少量字形结构变形（“与”“靠”），需真实切片微调
  4. 特写图由同文本面板 2× 裁切合成
  5. 非 Git 仓库，无法执行 `git status` 安全检查

---

## 2026-12-20 · S5 终版封版（v1.22）

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **关键动作**：
  1. `buildPersonalFont.py` 废除单字紧贴裁切满幅拉伸，改为保留 96×96 原生画布比例，仅 ≤8% 质心平移
  2. 纯 CPU 重编：**3,862 字形 / 1,157,664 B（1.13 MB）**
  3. 中文标点 `。，、：；` 视觉缩放 0.86×；移除 `strokeText`，改双遍同位 `fillText` 压深边缘
  4. 构建并同步 `dist/` 与离线单文件；复制 `写清风-WBreeze-v1.22-离线体验版.html`
  5. 输出 S5 报告、证据清单、三张 S5 截图
  6. 隐私扫描 `dist/`、`dist-single/`、`docs/competition_evidence/`：0 命中
- **验证**：
  - Vitest **27 文件 / 265 项全通过**
  - 冷启动 **0.26 ms**、命中 **0.014 ms**、命中率 100%
  - 300 字文章实测 300 字符、首屏 100 字形、`minL 27`
  - `build`：JS 452.67 kB + woff2 1,157.66 kB；`build:single` **2,035.32 kB**
- **产出**：
  - `docs/S5-终版封版与全链路验收报告.md`
  - `docs/SCREENSHOTS/S5-20261220-ui-desktop-1440.png`（642,267 B）
  - `docs/SCREENSHOTS/S5-20261220-arbitrary-chinese-final.png`（408,159 B）
  - `docs/SCREENSHOTS/S5-20261220-zoom-detail-fixed.png`（194,913 B）
  - `docs/competition_evidence/写清风-WBreeze-v1.22-离线体验版.html`
- **遗留**：
  1. 三轮破坏性压测仅完成 1440 视口与 300 字实测，3,000 字 / 20 次预设切换 / 4 纸型未脚本化复跑
  2. 盲水印解码与 `.hwfont.json` 兼容沿用 S4 结论
  3. `meanInkL` 口径与 S4.8 不同，按本轮真实采样记录
  4. `一` 字原生高度占比 0.30，小字号可能偏轻

---

## 2026-12-20 · v1.23 深度瘦身与降内存

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **基线**：`docs/v1.23-baseline-before.json`
- **关键动作**：
  1. 字库重编：`approxPolyDP 3.2` + 坐标量化 8 + 微碎轮廓清理 + `post` 3.0
  2. `brushEngine` 个人字形缓存改为 `createCanvasLru(256 条 / 4 MB)`，淘汰即 `width=height=0`
  3. 缓存统计新增 `personalEntries / personalBytes`
  4. `package.json` / 锁文件版本升至 **1.2.3**，同步 5 处版本断言
- **实测**：
  - woff2 **1,157,664 → 496,060 B（-57.2%）**
  - JS **469,940 → 453,200 B（-3.6%，未达 ≤230 kB）**
  - `build:single` **2,052,683 → 1,153,710 B（-43.8%，未达 ≤1,000 kB）**
  - 3,000 字 + 20 次切换后堆 **27.54 → 18.07 MB（-34.4%）**
  - 冷启动 0.584 ms、命中 0.005 ms
  - Vitest **27 文件 / 265 项全通过**
- **产出**：
  - `docs/v1.23-深度瘦身降内存与全功能零Bug检测报告.md`
  - `docs/SCREENSHOTS/v1.23-20261220-ui-desktop-1440.png`
  - `docs/SCREENSHOTS/v1.23-20261220-slim-compare-zoom.png`
  - `docs/competition_evidence/写清风-WBreeze-v1.23-离线体验版.html`
- **遗留**：
  1. JS 与单文件未达砍半目标，需重写旧渲染/诊断分支
  2. 未新增 Canvas 对象池
  3. 三轮破坏性压测、E2E 实点、盲水印往返、三视口未本轮执行

---

## 2026-12-20 · v1.23-QA 全功能真实浏览器巡检

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **方式**：自建 CDP 客户端 + 独立无头 Chrome（9339 端口），`scripts/qa/v123E2eAudit.mjs`
- **实测**：
  - 7 个顶部入口 + 19 个画布控件全部点击成功，缺失 **0**，console/page error **0**
  - 3,000 字混合文本：**11 页 / 2,629 字形**，清空后 0 字形，无白屏
  - 20 次 W1–W4 切换后堆 **20.04 MB**（≤55 MB）；缓存 147 条 / 4.18 MB
  - 盲水印：marker **WBREEZE-LOCAL-V1**，一致率 **100%**
  - 旧版 `.hwfont.json`（v1.0.0 / v1.20）往返成功，无字段污染
  - `file://` 离线版：外部请求 **0**，字体 `loaded`，墨迹像素 654
  - 1280/1440/1920 三视口：零横向溢出，画布与右侧面板均可见
  - Vitest **265 项全通过**；单文件 **1,154.36 kB**
- **Bug**：应用 0 项；修复审计脚本自身 CDP 返回值层级错误
- **产出**：
  - `docs/v1.23-QA-全功能零Bug实测验收报告.md`
  - `docs/v1.23-qa-raw.json`
  - `scripts/qa/v123E2eAudit.mjs`
  - 新增只读 QA 探针 `watermarkRoundtrip` / `hwfontRoundtrip`
- **遗留**：`QuotaExceededError` 与损坏档案注入、15 次撤销/重做、排版毫秒单独计时未执行

---

## 2026-12-20 · v1.24 书写习惯与中英标点精修

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **范围**：仅 `layoutEngine.js` / `brushEngine.js` / `writerPresets.js`，未重跑 GPU、未改 woff2
- **改动**：
  - W4 `advanceBase` 0.90 → 0.82，全局默认 0.92 → 0.90
  - 基线限幅 0.14em → 0.055em，逐字基线夹紧 ±1.8px
  - 横线纸字身上限 0.80 × 行高，消除行间相撞
  - 拉丁字体尝试个人字库后因词间空格丢失回退 Segoe Print
  - 版本 1.2.3 → **1.2.4**
- **E2E（6 项全过）**：导航与控件缺失 0；3,000 字 11 页 2,629 字形；清空 0 字形；堆 6.67 MB；盲水印一致率 100%；旧档往返通过；`file://` 0 外网/字体 loaded；三视口零溢出；console/pageerror 0
- **测试**：Vitest **265 项全通过**
- **构建**：单文件 **1,154.38 kB**，已复制 `写清风-WBreeze-v1.24-离线体验版.html`
- **截图**：`v1.24-zh-article.png`、`-en-article.png`、`-mixed-article.png`、`-ui-desktop-1440.png`
- **遗留**：中文视觉字高约 0.55 行高、英文仍偏大、标点 0.86×、行内 ±1.8px 浮动

---

## 2026-12-20 · v1.25 极细英文与紧致排布

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **版本**：1.2.4 → **1.2.5**
- **改动**：
  - 拉丁字体栈 `Segoe Print` → `Segoe UI Light / Calibri Light / Helvetica Neue / Arial`，字重 700 → **200**
  - 拉丁字宽整体收紧（0.30/0.72/0.61/0.53 → 0.26/0.60/0.52/0.46 em），空格 0.42em
  - W4 `advanceBase` 0.82 → **0.68**
  - 基线夹紧 **±1.0px**，旋转 **±1.2°**，字号波动 **0.97–1.03**
  - 拉丁字身 ×0.8，横线纸字身上限 0.80 行高
- **E2E**：导航/控件缺失 0，错误 0；3,000 字 11 页 2,629 字形；清空 0；堆 8.33 MB；盲水印 100%；旧档通过；`file://` 0 外网、字体 loaded；三视口零溢出
- **测试**：265 项全通过
- **截图**：`v1.25-zh/en/mixed-article.png`、`v1.25-ui-desktop-1440.png`
- **遗留**：英文基线未按 `inkBottom` 贴线（仍高 4–6px）、无像素级量化、部分词间空格偏紧、标点 0.86×

## 2026-12-21 · v1.26 四人真迹与逐行贴线

- **会话编号**：`6b2672e464b1d5f15c67366b`
- **版本**：1.2.5 → **1.2.6**
- **改动**：
  - 新增 `scripts/corpus/harvestRealGlyphs.py`（RapidOCR 行内竖投切字）→ `real_harvest/w{1..4}/`（不入库不打包）
  - 新增 `scripts/corpus/buildWriterFonts.py`：W4 真迹覆盖 `full_png` 兜底，W1/W2/W3 真迹直编；`buildPersonalFont.py` 支持 `--family`
  - `personalFont.js` 改四人字库懒加载 + `本人 → W4 → 楷体` 逐字回退；S4 切人即切库
  - `layoutEngine` 新增 `ruleStep / ruleInset / ruleTop`，横线由排版反推，汉字 `inkBottom` 吸附横线上方 2px（限幅 ±1px）
  - `LATIN_FONT_STACK` 删除印刷体栈，改楷体手写笔形；非汉字栅格剥一圈半透明边缘
  - 新增 `vectorPunctGeometry / drawVectorCjkPunctuation`：`。，、：；！？×—` 全 Canvas 路径，线宽 1.17–1.25px
  - 字库质量闸：墨量 > 0.5 的实心块字形跳过（修掉 75 个黑椭圆字）
- **实测**：贴线均值 1.79px / 标准差 1.42px；墨高/行距 0.634；英文笔画 1.0px；`。` 8px、`，` 9px；单文件 1,173.78 kB
- **测试**：`npx vitest run` 266 项全通过；`npm run build` / `build:single` 通过
- **真迹**：W1 2 / W2 16 / W3 58 / W4 327 字（合计 403），未达 800–2,000 目标，已如实记录
- **截图**：`v1.26-zh/en/mixed.png`、`v1.26-four-writers-compare.png`、`v1.26-ui-desktop-1440.png`
- **遗留**：贴线标准差 1.42px 略超 1.2px；W1/W2/W3 覆盖极低需补语料；个人字库 ASCII 字形破损已否决

## 2026-12-21 · v1.27 黑块急诊修复与终版封箱

- Session ID：6b2672e464b1d5f15c67366b
- 编译源：W4 改回干净的 `fontdiffuser/full_png/`，删除 `real_harvest/w4/` 的盲目覆盖（`merge_w4` 移除）。
- 承载格式：woff（553.1 kB）+ 同名 woff2 归档（508.5 kB），字形 3,861。
- 分号 `；` 与 `，`、`。` 统一锚底，`，` 增加横向弧度避免退化为竖线。
- 新增 `scripts/qa/scanBadGlyphs.mjs`：20,902 个 CJK 字全量渲染扫描，坏字 0（唯一命中为「丨」自身形状）。
- 测试 265/265 通过；单文件 1,264.15 kB；离线版已同步至 v1.27。
- 未解决：约 34px 正文下「笔」等笔画密集字仍呈粗块，判断为小字号笔画粘连；下轮提高基准字号复测。
- 截图：`v1.27-zh.png`、`v1.27-mixed.png`、`v1.27-ui-desktop-1440.png`（docs/SCREENSHOTS/）

### v1.27 修订（同日）

- 定位到前期误判根因：`v126Evidence.mjs` 的离线版路径硬编码指向 v1.26 HTML，全部截图与指标采自旧构建。
- 已改为路径无关（`pathToFileURL(path.resolve(...))`，支持 `WB_OFFLINE` 覆盖），v1.27 实测 `badGlyphCount = 0`。
- `v1.27-zh.png` / `v1.27-mixed.png` 复核：全篇 0 个 ▮、0 个 |，「笔墨自成」完好，「；」贴底。
- 重新打包 `WBreeze-v1.27-deliverables.zip`（26 项）。

## 2026-12-21 · v1.28 终极基线对齐与封箱

- Session ID：6b2672e464b1d5f15c67366b
- 英数贴线：新增 `LATIN_SCALE = 1.12`（墨高 ≈ 汉字 0.82–0.86），`cjk|latinLike` 统一锚 `lineBottomY - 2`，降部字母按 0.16em 豁免。
- 词宽估算与真实步进对齐（0.1em 安全间隙 + 2px 词内间隙），修复整词断裂；连字符仅超行宽 60% 才断词。
- 标点重写为字盒底锚：`。`(直径 7–8px) / `，`(高 8–9px) / `、` / `；` 全部坐在下横线左下角，布局层标点底边贴线限幅 ±14px。
- 行气收紧：breathing/arc/micro 均减半，汉字贴线修正限幅 ±3.2px×75%。
- 实测：汉字贴线 1.66px / σ0.65；英数 1.80px / σ0.00；标点底距 2.05px；badGlyphCount 0；墨高比 0.633。
- 版本 1.28，265/265 测试通过，单文件 1,281,834 B，离线版已同步。

## 2026-12-23 · v1.29 全页逐字收割 + FontDiffuser LoRA 微调

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v128_safe_backup/`（字库三件套 + v1.28 离线 HTML）。
- Step 1 收割：322/322 页，对齐 2,816 行，接受 3,383 字，唯一真迹 664，配对 1,534；目检拼图干净。
- Step 2 LoRA：2000 步，1,534 样本，170 层，avg50 loss 0.0126，583.8s。
- Step 3 烘焙：3,862 字（断点续做 2,640 + 1,222），真迹安全融合 536 字，字库 3,865 字形 / woff 536.7 KB / woff2 422.6 KB。
- 上游补丁：匿名 ModelWrap 补 `device` 属性；`__call__` 改为 `(x_t, t, cond, **kw)` 以匹配 DPM 求解器调用约定。
- 前端适配：`LATIN_SCALE 1.12 → 1.30`，数字串步进 `advance × 0.84 + 1px`。
- 实测：汉字贴线 1.65/σ0.67，英数 1.66/σ0.34，标点 2.41，墨高比 0.637，坏字 0。
- 版本 1.29，265/265 测试通过，单文件 1,259,251 B，离线版已同步；新增 v1.28/v1.29 对比图。

## 2026-12-23 · v1.30 真迹多态「一字多形」+ 自然比例

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v129_safe_backup/`（W4 字库三件套 + v1.29 离线 HTML）。
- Step 1 双字库：真迹池 618 唯一字 / 1,331 张差异真迹 / 351 字有 ≥2 变体；LoRA 补烘焙 693 张（复用 lora_latest.pt，569s，零重训）。
- 主字库 `WBreeze-W4-Personal.woff` 557,216 B（3,864 字形，自然比例字宽 + ASCII 归一化）；变体字库 `WBreeze-W4-Variants.woff` 155,964 B（1,404 PUA 变体 / 659 字 / 618 真迹字）。
- 体积事故修复：套件初版 approxPolyDP 0.85 使主字库涨到 2.27 MB（单文件将达 4.3 MB），改 5.2 + 12 单位取整压回 544 KB，单文件 1,495,908 B（1.43 MB）。
- 前端接入：汉字基底切到本人真迹字库；`pickVariantChar` 确定性轮换且连续同字强制换形；`baseStrokeKey` 加入变体码位；`LATIN_SCALE 1.30 → 1.02`、数字步进 `×0.84+1 → ×0.96`；字形竖摆改 AR(1) ρ=0.86 手腕漂移；补墨 `0.012em → 0.02em`；新增 `realGlyphHitRate` 实测 API。
- 实测：汉字贴线 1.75/σ0.62，英数 1.90/σ0.00，标点 2.76，墨高比 0.637，坏字 0（20,902 字扫描）。
- 测试 268/268 通过（新增 tests/v130Multivariant.test.js 三例）；HTML 零绝对路径、零 CDN。

## 2026-12-23 · v1.31 高清锐利 + 零错字洁净终版

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v130_safe_backup/`（W4 双字库六件套 + v1.30 离线 HTML）。
- Step 1 高清双字库：POLY_EPSILON 1.5 / COORD_QUANT 2；主字库 1,485,592 B（3,864 字形）、变体字库 367,068 B（1,204 变体 / 629 字）。
- 严格真迹闸门：候选 1,407，分数拒收 520、结构拒收 55，通过 684，唯一零错字真迹 457；主字库从 LoRA 重建 7 个结构异常字。
- LoRA 补烘焙 285 张（1.31 字/秒，217s，复用 lora_latest.pt，零重训）。
- 前端：补墨 0.02em → 0.013em；LATIN_SCALE 1.02 → 1.00；evidence 采集页面真实 realGlyphHitRate = 0.50（此前恒 0）。
- 实测：汉字贴线 1.75/σ0.62，英数 1.90/σ0.00，标点 2.76，墨高比 0.637，坏字 0（20,902 字扫描）。
- 故障修复：脚本 sys.path 挂入 v129_real_train/scripts 同名副本导致 ROOT 落错（已移除）；package-lock 版本未同步导致一致性断言失败（已同步 1.31）。
- 版本 1.31，268/268 测试通过，单文件 3,012,942 B（2.87 MB ≤3.5 MB），4 张截图含带中文标签的多态证明图。

## 2026-12-23 · v1.32 纯矢量笔锋重构（0 照片截图）

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v131_safe_backup/`（W4 双字库六件套 + v1.31 离线 HTML）。
- Step 1：清退 627 个被照片截图污染的字 + 576 字 ×2 变体，共纯 LoRA 重写 1,778 张（1.31 字/秒，1,356s，photo_cutouts_used=0）；384×384 4× 超分 + Chaikin 平滑 + 二次 B 样条编译。
- 主字库 1,785,096 B（3,862 字形），变体字库 425,560 B（1,150 变体 / 576 字）。
- Step 2 前端：drawHighResGlyph 新增高清矢量直绘分支（绕开 112×112 位图抽骨架）；fontStackFor 全字符走本人字库；保留变体轮换、AR(1) ρ=0.86、LATIN_SCALE 1.00、标点贴底。
- 实测：汉字贴线 1.75/σ0.62，英数 1.90/σ0.00，标点 2.76，墨高比 0.637，坏字 0，realGlyphHitRate 0.502。
- 版本 1.32，268/268 测试通过，单文件 3,491,157 B（3.33 MB ≤5 MB），4 张截图含同段两遍多态证明图。

## 2026-12-23 · v1.33 清晰矢量重构 + 手写英数统一

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v132_safe_backup/`（W4 双字库六件套 + v1.32 离线 HTML）。
- 根因确认：`lora_latest.pt` 训练集含横格线（字底虚线横杠）+ 96×96 分辨率（复杂字崎岖）+ 英数 0 训练样本（ASCII 崩坏 e→z、0/1 碎裂）。
- 处置：新增开关 `EXPERIMENTAL_PERSONAL_GLYPH = false`，主渲染切回 v1.29 干净矢量笔触路径；字库与多态链路全部保留供实验演示；人味参数（细笔、微倾、AR(1) ρ=0.86）不变。
- 英数通道：禁用崩坏 ASCII 槽位，改楷体细笔 + 4.8° 右倾（skewX -0.085）+ 轻描笔压直绘，LATIN_SCALE 1.00。
- 体积：变体字库与 W1–W3 不再内联，仅内联 W4 干净主字库；单文件 1,249,408 B（1.19 MiB），较 v1.32 的 3.33 MB 回落 64%。
- 实测：汉字贴线 1.75/σ0.62，英数 1.90/σ0.00，标点 2.76，墨高比 0.637，坏字 0。
- 版本 1.33，268/268 测试通过，4 张截图含 v1.32/v1.33 对比图；tests/v130Multivariant 断言按"字库默认不内联"更新。

## 2026-12-24 · v2.0 真去横格线 + 中英数联合重训

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v133_safe_backup/`。
- Step 1：322 页去横线 + 中英数收割；唯一汉字 486 / 英文 24 / 数字 4，配对 1,051；拦下残余横线 12,927 条；接受 CJK 961 / 拉丁 75 / 数字 15。英数拼图确认为真实手写但部分样本带粘连杂点。
- Step 2：从官方 ckpt 重训 2,400 步（latin-oversample 4.0），avg50 loss 0.0065（旧 0.0126），916s。
- Step 3：重烘 3,862 字形，residual_horizontal_line_glyphs=0，主字库 1,858,284 B；修复套件 step3 漏 import torch 的 NameError。
- Step 4：EXPERIMENTAL_PERSONAL_GLYPH=true，主渲染接新字库（汉字多态 + 英数手写倾斜）；版本 2.0.0；268/268 测试通过；单文件 2,994,764 B。
- 像素防假验证：v2.0-zh vs v1.33-zh 变化 1.83%、vs v1.32 2.69%——非旧图复用（字库/HTML/文案均已换），而是两版汉字同源 96px LoRA，去线仅影响边缘少量像素。
- 未达成：汉字仍偏崎岖，根因为 LoRA 96×96 输出上限，重训无法突破。

## 2026-12-24 · v2.1 笔画中轴矢量重构（零重训）

- Session ID：6b2672e464b1d5f15c67366b
- Step 0 备份：`handing/_corpus_cache/v20_safe_backup/`。
- Step 1：`v21_stroke_reconstruct.py` 对 3,862 字形执行 Zhang-Suen 1px 骨架 → 剪毛刺 → 样条平滑 → 0.5mm 变宽笔锋重构；字库 1,858,284 B → 1,298,188 B；目检 before/after 拼图确认笔画变细、边缘光滑、无横线残影。
- Step 2：删除英数 `skewX(-0.085)` 楷体假倾斜，中文/英文/数字统一走本人字库高清直绘；版本 2.1.0。
- Step 3：268/268 测试通过；单文件 2,247,938 B；像素变化率 mixed 1.48% / zh 0.61%（变化集中在笔画轮廓带，非旧图复用）；贴线 1.75/σ0.62，英数 1.90/σ0.00，标点 2.27，坏字 0。
- 遗留：个别连笔字偏草（馆/整），英数样本仅 24 字母 + 4 数字。

## 2026-12-24 · v3.0 落地工作区与双构建复核

- Session ID：`6b2caecefac98723d5fac315`（落地与复核会话）；v3.0 重构开发会话沿用 `6b2672e464b1d5f15c67366b`
- 输入：`WBreeze-v3.0-Clean-Source-Repo.zip`（124 项）、`WBreeze-v3.0-Competition-Submission-Bundle.zip`（13 项）
- Step 0 备份：`%TEMP%\wbreeze-v2.1-backup-20261224-1340.zip`（v2.1 的 src / tests / scripts / 配置，3,759,213 B）
- Step 1 落地：解压 v3.0 源码 **123 项**覆盖工作区（src、tests、scripts、docs、vite 配置、package.json 版本 3.0.0）；主动跳过 `docs/competition_evidence/写清风-WBreeze-v1.21-离线体验版.html` 的覆盖，避免历史留痕被同名错配；v3.0 离线版以独立文件名 `写清风-WBreeze-v3.0-离线体验版.html` 入档
- Step 2 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件合计 **2.08 MB**（JS 469.67 kB、CSS 37.90 kB、主字库 1,322.64 kB、变体字库 330.28 kB）
  - `npm run build:single`：**2,734,707 B（2.61 MiB ≤ 12 MB）**，SHA256 与投稿包内离线 HTML **逐字节一致**
  - 离线 HTML：外部脚本引用 **0**、字体 2 段 base64 内联，残留 URL 仅为 SVG/XHTML/XML 命名空间与 React 报错文档链接文本
- 缺口（本轮未处理，待决）：
  1. `docs/competition_evidence/evidence_checklist.md` 仍以 v1.21 口径为主，无 v3.0 章节
  2. 缺 `docs/ACCEPTANCE_TEST_REPORT.md`（8 大痛点 Before/After 量化表 + 三轮破坏性压测）
  3. 投稿包仅 13 项，未附 evidence_checklist / DEV_LOG / 验收报告
- 截图索引：沿用 v3.0 已归档 6 张 `docs/SCREENSHOTS/v3.0-*.png`（zh / en / mixed / ui-desktop-1440 / glyph-sheet / vs-v2.1-compare）

## 2026-12-24 · v3.1 弹道级平滑重构落地与双构建复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.1-Clean-Source-Repo.zip`（125 项）、`WBreeze-v3.1-Competition-Submission-Bundle.zip`（13 项）
- Step 0 备份：`%TEMP%\wbreeze-v3.0-backup-20261224.zip`（v3.0 的 src / tests / scripts / 配置，4,481,785 B）
- Step 1 落地：解压 124 个文件项覆盖工作区，`package.json` → **3.1.0**；字库更新为主 **1,062,172 B** / 变体 **260,244 B**（较 v3.0 再降 20%）；新增 `scripts/v31_reconstruct/reconstruct_w4_v31.py`（50,633 B）、`docs/v3.1-弹道级平滑重构与封箱报告.md` 与 7 张 `v3.1-*.png` 截图
- Step 2 脱敏修复：`scripts/qa/v123E2eAudit.mjs` 被包内旧版（12,344 B，硬编码本机绝对路径且指向 v1.25）覆盖，已再次改为 `WB_OFFLINE` 环境变量可覆盖 + 默认指向 v3.1 离线版；`node --check` 通过
- Step 3 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件合计 **1.77 MB**（v3.0 为 2.08 MB）
  - `npm run build:single`：**2,294,051 B（2.19 MiB ≤ 12 MB）**
  - 三方 SHA256 完全一致：`dist-single` 产物 = `docs/competition_evidence` 证据 = 投稿包内离线 HTML（`A0027913…5A6E8`）
  - 离线版外部脚本引用 **0**、双字库 base64 内联
- **事故更正（重要）**：上一条 v3.0 记录中“已跳过 v1.21 命名 HTML 的覆盖”**实际未生效**——中文比较串经 `powershell.exe -File` 跨进程传递后编码不一致，`-eq` 永不命中，目录项 `continue` 才是条目数差 1 的原因。本次同样未生效，`写清风-WBreeze-v1.21-离线体验版.html` 已被覆盖为 v3.1 内容（与该文件 SHA256 完全相同）。该文件在 v3.0 落地前本就是 v2.1 内容的错配副本，真正的 v1.21 构建产物已不可得。后续落地一律改用 ASCII 正则（如 `-match 'v1\.21'`）判定，禁止用中文串做 `-eq` 比较
- 待决红线：该错配文件是否删除（删除会使 `RELEASE_NOTES_v1.21.md`、v1.21 五轮红队报告、S4 报告共 3 处引用断链）
- 截图索引：`docs/SCREENSHOTS/v3.1-*.png` 共 7 张（zh / en / mixed / ui-desktop-1440 / glyph-sheet / zoom-zh / vs-v3.0-zoom-compare）

## 2026-12-24 · v3.2 极致瘦身落地与双构建复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.2-Clean-Source-Repo.zip`（195 项）、`WBreeze-v3.2-Competition-Submission-Bundle.zip`（13 项）
- Step 0 备份：`%TEMP%\wbreeze-v3.1-backup-20261224.zip`（3,804,128 B）；全部 29 份离线 HTML 先备份至 `%TEMP%\wbreeze-evidence-html\`
- Step 1 落地：解压 **193 项**，`package.json` → **3.2.0**；**主动跳过** `docs/DEV_LOG.md`（包内为 v2.1 时代旧版，38,503 B，会抹掉 v3.0/v3.1 留痕）与 `README-pack.txt`（历史分卷残留，内容声称“手写原稿照片(26)”，属误导性文件，拒绝入库）
- Step 2 清理：删除工作区残留 5 个 `.woff`（v3.2 测试硬断言 `src/assets/fonts` 内 `.woff` 必须为空）；字库目录降至 **1.01 MB**（主 811,236 B / 变体 190,516 B）
- Step 3 脱敏修复：`scripts/qa/v123E2eAudit.mjs` 第三次被包内旧版覆盖（仍指向 v1.25 + 本机绝对路径），重新改为 `WB_OFFLINE` 可覆盖 + 默认指向 v3.2
- Step 4 验证：
  - Vitest **29 文件 / 271 用例全通过**（含 v3.2 新增字库体积上限、零 `.woff` 残留、缓存上限 ≤256 守门断言）
  - `npm run build`：7 文件 **1.45 MB**
  - `npm run build:single`：**1,858,539 B（1.77 MiB ≤ 12 MB）**
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`70FEDCD5…BF7A2747`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联、`@media print` 与 `v1.21` 版本印记完好
- Step 5 **留痕保护（重要）**：v3.2 的 `vite.single.config.js` 会在 `build:single` 时 `rmSync` 删除 `docs/competition_evidence/` 内 v3.0、v3.1、v1.21 与通用版四份离线 HTML。已实测触发该清理，并先将 29 份离线 HTML 迁入新目录 `docs/offline_archive/`（不在清理名单内），保证 `RELEASE_NOTES_*`、各版报告与 `evidence_checklist` 的引用不断链；随后删除归档中内容实为 v3.1 的错配 `v1.21` 副本，归档定为 **28 份 / 35.48 MB**
- 仍未解决的红线缺口：`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失；`evidence_checklist.md` 仍为 v1.21 口径；包内 `README.md` 标题与正文仍写 v3.1（与 v3.2 报告不一致，属对外可见文案缺陷）
- 截图索引：v3.2 的 4 张截图已从投稿包提取至 `docs/SCREENSHOTS/v3.2-*.png`（zh / en / mixed / ui-desktop-1440）

## 2026-12-24 · v3.3 零断笔重构落地与双构建复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.3-Clean-Source-Repo.zip`（196 项 / 1.46 MB）、`WBreeze-v3.3-Competition-Submission-Bundle.zip`（16 项 / 6.74 MB，新增 `export_samples_300dpi/` 三张成稿样张）
- Step 0 备份：`%TEMP%\wbreeze-v3.2-backup-20261224.zip`（1,704,946 B）
- Step 1 落地：解压 **194 项**，`package.json` 与 `package-lock.json` 均为 **3.3.0**；字库再降为主 **653,176 B** / 变体 **157,740 B**（合计 0.79 MB）；新增 `scripts/v33_reconstruct/reconstruct_w4_v33.py`（52,827 B）与 `docs/v3.3-零断笔重构与极致瘦身验收报告.md`；仍跳过包内旧 `docs/DEV_LOG.md`（38,503 B，会抹掉 v3.0–v3.2 留痕）与 `README-pack.txt`（历史分卷残留）
- Step 2 留痕保护：v3.3 的 `OBSOLETE_HTMLS` 仍会在 `build:single` 时删除 evidence 内 v3.2 / v3.1 / v3.0 / v1.21 / 通用五份离线 HTML。构建前已将 evidence 内 26 份离线 HTML 全部并入 `docs/offline_archive/`（**29 份 / 37.25 MB**），实测 v3.2 HTML 被删而归档完好、引用不断链
- Step 3 脱敏修复：`scripts/qa/v123E2eAudit.mjs` 第四次被包内旧版覆盖，重新改为 `WB_OFFLINE` 可覆盖 + 默认指向 v3.3
- Step 4 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件 **1.27 MB**（JS 463.10 kB / CSS 36.54 kB / 主字库 653.18 kB / 变体 157.74 kB）
  - `npm run build:single`：**1,604,114 B（1.53 MiB）**，满足源码测试硬断言 ≤ 1.70 MB
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`3BA2F05F…2FC88871`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联、`WBREEZE-LOCAL-V1` 水印与 `@media print` 完好
- 仍未解决的红线缺口：`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失；`evidence_checklist.md` 仍为 v1.21 口径（包内 43,584 B 与前几版逐字节相同，未覆盖 v3.0–v3.3）；`README.md` 标题写 v3.1、正文写 v3.2，落后两版，属对外可见文案缺陷
- 截图索引：v3.3 的 4 张截图已提取至 `docs/SCREENSHOTS/v3.3-*.png`（zh / en / mixed / ui-desktop-1440）

## 2026-12-24 · v3.4 人类连笔与行楷牵丝重构落地复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.4-Clean-Source-Repo.zip`（197 项 / 1.47 MB）、`WBreeze-v3.4-Competition-Submission-Bundle.zip`（16 项）
- Step 0 备份：`%TEMP%\wbreeze-v3.3-backup-20261224.zip`（1,531,372 B）
- Step 1 落地：解压 **195 项**，`package.json` → **3.4.0**；字库主 **658,656 B** / 变体 **159,072 B**；新增 `scripts/v34_reconstruct/reconstruct_w4_v34.py`（55,478 B）与 `docs/v3.4-人类连笔与行楷牵丝重构报告.md`（2,098 B）；仍跳过包内旧 `docs/DEV_LOG.md`（38,503 B）与 `README-pack.txt`
- Step 2 留痕保护：`OBSOLETE_HTMLS` 已扩到 v3.3 / v3.2 / v3.1 / v3.0 / v1.21 / 通用共 5 类，构建前把 evidence 内 26 份离线 HTML 同步进 `docs/offline_archive/`（**30 份**），实测 v3.3 被删而归档完好
- Step 3 脱敏修复：`scripts/qa/v123E2eAudit.mjs` 第五次被包内旧版覆盖，重新改为 `WB_OFFLINE` 可覆盖 + 默认指向 v3.4
- Step 4 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件 **1.28 MB**（JS 465.63 kB）
  - `npm run build:single`：**1,616,728 B（1.54 MiB）**，满足 ≤1.70 MB 守门
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`30E7D1A3…41F698904`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联、水印与打印样式完好
- 连续第三版未修的红线缺口：`README.md` 标题仍为 “v3.1”（正文 v3.2 亮点）；`evidence_checklist.md` 仍 43,584 B、v1.21 口径；`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失。三项已在三份 DEV_LOG 中重复登记，属对外可见缺陷，等用户决策是否授权回填
- 截图索引：v3.4 的 4 张截图已提取至 `docs/SCREENSHOTS/v3.4-*.png`

## 2026-12-24 · v3.5 连续碳素黑笔真迹重构落地复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.5-Clean-Source-Repo.zip`（198 项）、`WBreeze-v3.5-Competition-Submission-Bundle.zip`（16 项）
- Step 0 备份：`%TEMP%\wbreeze-v3.4-backup-20261224.zip`（1,559,291 B）
- Step 1 落地：解压 **196 项**，`package.json` → **3.5.0**；字库主 **709,076 B** / 变体 **165,816 B**；新增 `scripts/v35_reconstruct/reconstruct_w4_v35.py`（38,577 B）与 `docs/v3.5-连续碳素黑笔真迹重构报告.md`（2,161 B）；仍跳过旧 `docs/DEV_LOG.md`（38,503 B）与 `README-pack.txt`
- Step 2 留痕保护：`OBSOLETE_HTMLS` 扩至 7 项（v3.5 之前的全部 v3.x + v1.21 + 通用）；构建前把 evidence 内 26 份离线 HTML 同步进 `docs/offline_archive/`（**31 份**），实测 v3.4 被删、归档完好
- Step 3 脱敏修复：`scripts/qa/v123E2eAudit.mjs` 第六次被包内旧版覆盖，重新改为 `WB_OFFLINE` 可覆盖 + 默认指向 v3.5
- Step 4 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件 **1.34 MB**（JS 465.12 kB）
  - `npm run build:single`：**1,692,431 B（1.61 MiB）**，仍满足 ≤1.70 MB 守门（余量仅 86 KB，需警惕后续版本触线）
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`6CCDE79A…D12B05`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联、水印与打印样式完好
- 连续第四版未修的红线缺口（与 v3.1–v3.4 完全一致）：`README.md` 标题仍为 “v3.1”；`evidence_checklist.md` 仍 43,584 B、v1.21 口径；`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失
- 截图索引：v3.5 的 4 张截图已提取至 `docs/SCREENSHOTS/v3.5-*.png`

## 2026-12-24 · v3.6 字间杂符根除与真黑笔渲染落地复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.6-Clean-Source-Repo.zip`（**82 项**，首次改用精简仓形态：仅 src 42 / tests 29 / 配置 9 / 1 脚本 / 1 报告）、`WBreeze-v3.6-Competition-Submission-Bundle.zip`（15 项，含 5 张截图，其中新增 `v3.6-mixed-w2-draft.png`）
- Step 0 备份：`%TEMP%\wbreeze-v3.5-backup-20261224.zip`（1,627,763 B）；evidence 内 26 份离线 HTML 同步进 `docs/offline_archive/`（**32 份**）
- Step 1 落地：`package.json` / `package-lock.json` 均 **3.6.0**；新增 `docs/v3.6-根除字间杂符与真黑笔渲染修复报告.md`；字库未变（主 709,076 B / 变体 165,816 B）
- Step 2 **事故与更正**：v3.6 包根目录名由 `wbreeze-v3.6/` 改为 `WBreeze-v3.6-Clean-Source-Repo/`，沿用固定前缀 `wbreeze-v3.6/` 截断导致 82 个文件误落到工作区根 `Clean-Source-Repo/`。后果是 Vitest 采集到 **58 个测试文件**（真实 29 + 副本 29）并出现 4 个文件失败。已按 ASCII 清单逐个删除误建副本后复测：**29 文件 / 271 用例全通过**。教训：解压前缀必须从 `Entries[0].FullName` 动态解析，禁止硬编码版本目录名
- Step 3 QA 脚本：本包 scripts 目录不含 `qa/v123E2eAudit.mjs`，此前修复得以保留，仅把默认 OFFLINE 指向 v3.6
- Step 4 验证：
  - `npm run build`：7 文件 **1.34 MB**（JS 464.63 kB）
  - `npm run build:single`：**1,691,949 B（1.61 MiB）**，距 ≤1.70 MB 守门仅剩 **89 KB**
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`E9B2301C…3C7061D1`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联、水印完好
- 连续第五版未修的红线缺口：`README.md` 标题仍 “v3.1”；`evidence_checklist.md` 仍 43,584 B、v1.21 口径；`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失。另注：v3.6 投稿包已不再附带 `evidence_checklist.md`，留痕材料反而更薄
- 截图索引：v3.6 的 5 张截图已提取至 `docs/SCREENSHOTS/v3.6-*.png`

## 2026-12-24 · v3.7 落地与双构建复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.7-Clean-Source-Repo.zip`（**83 项**，精简仓形态，根目录 `WBreeze-v3.7-Clean-Source-Repo/`）、`WBreeze-v3.7-Competition-Submission-Bundle.zip`（14 项，含 4 张截图）
- Step 0 备份：`%TEMP%\wbreeze-v3.6-backup-20261224.zip`（1,627,417 B）；evidence 内 26 份离线 HTML 同步进 `docs/offline_archive/`（**33 份**）
- Step 1 落地：前缀按 `Entries[0].FullName` 动态解析（上轮事故教训已固化），解压 **83 项**无错位；`package.json` → **3.7.0**；字库未变（主 709,076 B / 变体 165,816 B）；包内无 `docs/DEV_LOG.md` 与 `README-pack.txt`，无需跳过
- Step 2 QA 脚本：本包不含 `scripts/qa`，此前修复保留，仅把默认 OFFLINE 指向 v3.7
- Step 3 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件 **1.34 MB**（JS 466.09 kB）
  - `npm run build:single`：**1,693,409 B（1.61 MiB）**，距 ≤1.70 MB 守门余量 **89 KB**
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`A73F464F…35508ED4`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联
- 连续第六版未修的红线缺口：`README.md` 标题仍 “v3.1”；`evidence_checklist.md` 仍 43,584 B、v1.21 口径；`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失；投稿包仍不附 checklist
- 截图索引：v3.7 的 4 张截图已提取至 `docs/SCREENSHOTS/v3.7-*.png`

## 2026-12-25 · v3.8 落地与双构建复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.8-Clean-Source-Repo.zip`（**83 项**，根目录 `WBreeze-v3.8-Clean-Source-Repo/`）、`WBreeze-v3.8-Competition-Submission-Bundle.zip`（15 项，含 5 张截图）
- Step 0 备份：`%TEMP%\wbreeze-v3.7-backup-20261225.zip`（1,628,507 B）；evidence 内离线 HTML 同步进 `docs/offline_archive/`（**34 份**）
- Step 1 落地：前缀动态解析，83 项零错位；`package.json` → **3.8.0**；字库主 **679,452 B** / 变体 **158,424 B**（较 v3.7 各减 29.6 KB / 7.4 KB）
- Step 2 QA 脚本：本包不含 `scripts/qa`，此前修复保留，默认 OFFLINE 更新为 v3.8
- Step 3 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件 **1.30 MB**（JS 466.62 kB）
  - `npm run build:single`：**1,644,585 B（1.57 MiB）**，距 1.70 MB 守门余量回升至 **138 KB**
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`81F7BD30…B12774F6`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联
- 连续第七版未修的红线缺口：`README.md` 标题仍 “v3.1”；`evidence_checklist.md` 仍 43,584 B、v1.21 口径；`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失；投稿包仍不附 checklist
- 截图索引：v3.8 的 5 张截图已提取至 `docs/SCREENSHOTS/v3.8-*.png`

## 2026-12-25 · v3.9 落地与双构建复核

- Session ID：`6b2caecefac98723d5fac315`
- 输入：`WBreeze-v3.9-Clean-Source-Repo.zip`（**83 项**，根目录 `WBreeze-v3.9-Clean-Source-Repo/`）、`WBreeze-v3.9-Competition-Submission-Bundle.zip`（15 项，含 5 张截图）
- Step 0 备份：`%TEMP%\wbreeze-v3.8-backup-20261225.zip`（1,603,991 B）；evidence 内离线 HTML 同步进 `docs/offline_archive/`（**35 份**）
- Step 1 落地：前缀动态解析，83 项零错位；`package.json` → **3.9.0**；字库主 **530,556 B** / 变体 **160,160 B**（主库较 v3.8 减 148.9 KB，元数据增至 42,686 B）
- Step 2 QA 脚本：本包不含 `scripts/qa`，此前修复保留，默认 OFFLINE 更新为 v3.9
- Step 3 验证：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：7 文件 **1.16 MB**（JS 466.62 kB）
  - `npm run build:single`：**1,448,373 B（1.38 MiB）**，距 1.70 MB 守门余量 **333 KB**
  - 三方 SHA256 一致：`dist-single` = `docs/competition_evidence` = 投稿包内离线 HTML（`0D6CDA9C…E6BD8EA`）
  - 离线版零外部脚本引用、双 WOFF2 base64 内联
- 连续第八版未修的红线缺口：`README.md` 标题仍 “v3.1”；`evidence_checklist.md` 仍 43,584 B、v1.21 口径；`docs/ACCEPTANCE_TEST_REPORT.md` 仍缺失；投稿包仍不附 checklist
- 截图索引：v3.9 的 5 张截图已提取至 `docs/SCREENSHOTS/v3.9-*.png`

## 2026-12-25 · v3.9 发布落地与 GitHub Pages 部署

- 发布包：`WBreeze-v3.9-GitHub-And-TRAE-Publish-Kit.zip`（13 项）
- Step 1 同步：`.gitignore`、`LICENSE`、`README.md`（标题升级为 v3.9）、`.github/workflows/deploy-pages.yml` 与 5 张 `docs/assets/v3.9-*.png` 覆盖入仓；`.gitignore` 追加忽略 `v39_kit/`、`v129_kit/`、`Clean-Source-Repo/`、`WBreeze-export/`、`*.zip`、`docs/offline_archive/`、vite 时间戳临时文件
- Step 2 脱敏：`docs/DEV_LOG.md` 1 处本机绝对路径改为脱敏描述；`docs/S4.5-视觉急诊与硬笔质感修复报告.md` 2 处 `computer:///` 本机链接改为相对路径；`src/`、`scripts/`、`tests/` 零本机路径
- Step 3 门禁复核：
  - Vitest **29 文件 / 271 用例全通过**
  - `npm run build`：零报错零警告，JS 466.62 kB
  - `npm run build:single`：**1,414.4 KB（1.39 MB）≤ 1.6 MB**，主字库 **518 KB ≤ 600 KB**，变体库 156 KB
  - 构建产物已自动同步至 `docs/competition_evidence/写清风-WBreeze-v3.9-离线体验版.html`
- Step 4 推送：`git init -b main`，首提交 `3769cbe`（279 文件 / 41.7 MB，零原图、零权重、零历史归档）推送至 `https://github.com/Earthling-w/wbreeze`（Public）
- Step 5 部署：首轮 Actions 在第 7 步 `Setup Pages` 失败（Pages 未启用）；用户于仓库 Settings → Pages 将 Source 设为 GitHub Actions 后，推送 `658d965` 触发重跑，Workflow **success**；`https://earthling-w.github.io/wbreeze/` 返回 HTTP 200，标题「写清风 · WBreeze」，JS/CSS/双 WOFF2 子资源全部 200
- Step 6 Release：创建 `v3.9.0`，上传离线体验版 HTML 资产 `WBreeze-v3.9-offline-experience.html`（1,448,373 B；GitHub 资产名不支持非 ASCII，内容与 `dist-single/写清风-WBreeze-v3.9-离线体验版.html` 完全一致），下载链接 HTTP 200
