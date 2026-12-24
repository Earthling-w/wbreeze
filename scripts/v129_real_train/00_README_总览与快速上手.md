# 写清风 WBreeze · v1.29 全页逐字识别 + FontDiffuser LoRA 真迹学习套件

本压缩包包含将你 **322 页手写照片**（及 W1–W3 其余 151 页）真正**逐页逐字识别、清洗验真、LoRA 微调学习、全量烘焙编译进 WBreeze** 所需的全部代码、文档、一键脚本与 TRAE 执行提示词。

## 一、压缩包文件清单

| 路径 | 用途 |
| --- | --- |
| `00_README_总览与快速上手.md` | 本总览与 3 分钟部署步骤 |
| `01_TRAE_一键执行提示词.md` | 直接复制给 TRAE 的完整单段执行提示词（零嵌套代码块） |
| `02_技术原理与参数调优手册.md` | 为什么 v1.26 失败、v1.29 五重防坏字闸与 LoRA 微调原理解析 |
| `03_比赛提交与防翻车指南.md` | 12 月 25 日前 3 天冲刺排期、隐私自检与 v1.28 零风险保底策略 |
| `run_v129_pipeline.ps1` | Windows PowerShell 一键全流程/分阶段/回滚启动器 |
| `requirements_v129.txt` | Python 依赖清单（复用现有 CUDA PyTorch） |
| `scripts/step1_page_char_harvest.py` | **Stage 1**：去阴影去横线 + 智能粘连/偏旁切字 + 五重防坏字闸 + 单字回环 OCR 核验 |
| `scripts/step2_finetune_fontdiffuser_lora.py` | **Stage 2**：零依赖原生 PyTorch LoRA 注入 UNet + StyleEncoder 个人真迹微调（适配 RTX 4060 8GB） |
| `scripts/step3_bake_finetuned_font.py` | **Stage 3**：用微调后个人 LoRA 全量烘焙 3,755+ 字 + 安全真迹融合 + 编译 `.woff/.woff2` |
| `scripts/step4_verify_and_integrate.py` | **Stage 4**：一键备份 v1.28、运行 265 单测 + 20,902 字坏字扫描 + 像素贴线验收、或 1 秒回滚 v1.28 |

## 二、最简单用法（2 种方式任选）

### 方式 A：直接交给 TRAE 自动跑（推荐）
1. 将本压缩包解压到你本地 WBreeze 项目根目录下的 `scripts/v129_real_train/`（保证 `scripts/v129_real_train/scripts/step1_page_char_harvest.py` 存在）。
2. 打开 `01_TRAE_一键执行提示词.md`，把里面的整段提示词直接复制发给 TRAE 即可。

### 方式 B：你自己用 PowerShell 一键跑
将解压目录放到 `scripts/v129_real_train/` 后，在项目根目录打开终端执行：

```powershell
# 1. 先备份 v1.28 保底（必做，1 秒）
powershell -ExecutionPolicy Bypass -File scripts\v129_real_train\run_v129_pipeline.ps1 -Mode backup

# 2. 全页逐字识别与收割（W4 全部 302+ 页，约 3–6 分钟）
powershell -ExecutionPolicy Bypass -File scripts\v129_real_train\run_v129_pipeline.ps1 -Mode harvest -Writer w4

# 3. 打开 handing\_corpus_cache\_preview\v129-contact-sheet-w4.png 肉眼确认零黑块零错字！
# 4. 开始真正 LoRA 微调（RTX 4060 8GB，2000 步约 25–35 分钟）
powershell -ExecutionPolicy Bypass -File scripts\v129_real_train\run_v129_pipeline.ps1 -Mode train -Writer w4 -Steps 2000

# 5. 全量烘焙 3,755+ 字并安全融合本人高置信真迹 + 编译字库（约 35–45 分钟）
powershell -ExecutionPolicy Bypass -File scripts\v129_real_train\run_v129_pipeline.ps1 -Mode bake -Writer w4

# 6. 全量单测 + 20,902 字坏字扫描 + 像素贴线验收（约 2 分钟）
powershell -ExecutionPolicy Bypass -File scripts\v129_real_train\run_v129_pipeline.ps1 -Mode verify

# 如任何一步不满意，随时 1 秒无损退回 v1.28：
powershell -ExecutionPolicy Bypass -File scripts\v129_real_train\run_v129_pipeline.ps1 -Mode rollback
```

## 三、预期实测产出
- **真迹数据集**：`handing/_corpus_cache/v129_dataset/w4/manifest.jsonl`（预计 800–2,000+ 独立真迹字、3,000+ 高清配对样本，全部经过单字回环 OCR 验真）与 `v129-contact-sheet-w4.png` 目检拼图；
- **个人 LoRA 权重**：`handing/_corpus_cache/v129_ckpt/w4/lora_latest.pt`（约 15–30 MB，仅本地缓存，绝不入包）与每 500 步的 20 字演化对比条 `v129-val-w4-step*.png`；
- **v1.29 最终产物**：真正学透你数百页笔迹的 `WBreeze-W4-Personal.woff/.woff2`（≤ 550 KB）、`写清风-WBreeze-v1.29-离线体验版.html`（≤ 1.3 MB）、**0 坏字**、**1:1 逐行贴线**、**265+ 单测全绿**。
