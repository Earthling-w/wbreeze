# WBreeze · v1.29 TRAE 一键执行提示词（直接全文复制发给 TRAE）

> 使用前提：先把 `WBreeze-v1.29-Full-Page-OCR-And-LoRA-Finetune-Kit.zip` 解压到项目根目录的 `scripts/v129_real_train/` 下，再把下方整段内容直接复制给 TRAE。

# 写清风 WBreeze · v1.29 阶段任务书：全页逐字真迹识别、FontDiffuser LoRA 个人微调与终版交付

## 一、任务目标与零风险约束
1. 当前 `v1.28` 已完成 1:1 逐行贴线、极细标点、0 坏字与 1.28 MB 单文件，**必须先完整备份 `v1.28` 作为零风险保底**，绝不破坏既有 `layoutEngine.js`、`brushEngine.js` 与 `paperEngine.js` 的贴线成果。
2. 我已将全套 v1.29 管线脚本放置在 `scripts/v129_real_train/` 目录。请按严格顺序执行以下 5 步，把 `WBreeze-W4-Personal` 从「单图零样本推理」升级为 **「322 页全页逐字识别 + 真正 LoRA 微调学习 + 安全高置信真迹融合」**：
   - **Step 0（备份）**：执行 `python scripts/v129_real_train/scripts/step4_verify_and_integrate.py --action backup`，锁定 v1.28 字库与离线 HTML 备份。
   - **Step 1（全页逐字识别与五重防坏字收割）**：执行 `python scripts/v129_real_train/scripts/step1_page_char_harvest.py --writer w4 --all-pages --verify-single`。
     - 完成后立即汇报 `harvest_summary.json` 的真实统计（扫描页数、对齐行数、唯一真迹字数、总配对样本数、各类拒收数），并检查 `handing/_corpus_cache/_preview/v129-contact-sheet-w4.png` 目检拼图，确认无实心黑块 `▮` 与无页边竖条 `|`。
     - 如唯一真迹字数 < 150，适度把 `--min-line-score` 从 `0.86` 放宽至 `0.80`、`--min-single-score` 从 `0.78` 放宽至 `0.72` 重跑一次，确保获得 ≥ 300 个干净真迹字再进入微调。
   - **Step 2（FontDiffuser LoRA 真正微调）**：在本地 RTX 4060 8GB GPU 上执行 `python scripts/v129_real_train/scripts/step2_finetune_fontdiffuser_lora.py --writer w4 --steps 2000 --batch-size 4 --lr 2e-5 --rank 16`。
     - 监控训练 loss 曲线与每 500 步生成的 20 字验证横条 `handing/_corpus_cache/_preview/v129-val-w4-step*.png`；若遇到显存 OOM 自动改为 `--batch-size 2`；若 `step_1500` 预览条已经高度逼近真迹且 `step_2000` 出现轻微过拟合，优先选用视觉最优步数的 `lora_step_XXXX.pt` 覆盖 `lora_latest.pt`。
   - **Step 3（全量 3,755+ 字烘焙 + 安全真迹融合 + 字库编译）**：执行 `python scripts/v129_real_train/scripts/step3_bake_finetuned_font.py --writer w4 --batch-size 8 --merge-verified-real`。
     - 若融合后 `scanBadGlyphs.mjs` 检出任何坏字，立即自动去掉异常字形或以 `--merge-verified-real` 提高 `--min-merge-score 0.94` 重新编译，**强制保证坏字数 === 0**。
   - **Step 4（全量验收、截图与同文本 v1.28 vs v1.29 对比）**：
     - 同步 `package.json` 版本为 `1.29`；
     - 运行 `python scripts/v129_real_train/scripts/step4_verify_and_integrate.py --action verify`（自动执行 `npx vitest run`、`npm run build`、`npm run build:single`、20,902 字 `scanBadGlyphs.mjs` 与 `v126Evidence.mjs`）；
     - 额外生成一张 `docs/SCREENSHOTS/v1.29-vs-v1.28-compare.png`（同一篇中文测试文本，上幅 v1.28 单图零样本、下幅 v1.29 数百页真迹 LoRA 微调，1:1 同画布对比）与 `v1.29-zh.png`、`v1.29-mixed.png`、`v1.29-ui-desktop-1440.png`；
     - 校验最终离线包 `docs/competition_evidence/写清风-WBreeze-v1.29-离线体验版.html` 体积 ≤ 1.4 MB，且隐私扫描确认 `dist/`、`dist-single/`、`docs/competition_evidence/` 中原始照片、`.pth`/`.pt` 权重与 `handing/` 引用全部为 **0**。
     - 输出 `docs/v1.29-全页逐字识别与LoRA个人微调报告.md` 并追加 `docs/DEV_LOG.md` 与 `docs/competition_evidence/evidence_checklist.md`（含真实 TRAE 会话编号）。

## 二、异常兜底纪律
- 如因任何原因微调结果不如 v1.28 清晰稳定，**严禁强行上线劣化版本**，如实汇报原因并可直接调用 `--action rollback` 1 秒无损恢复 v1.28。
- 全程严禁把 `handing/_corpus_cache/` 下的任何照片、数据集、LoRA 权重（`.pt`）或预训练权重（`.pth`）复制到发布或打包目录。
