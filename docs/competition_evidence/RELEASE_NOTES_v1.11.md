# 写清风 · WBreeze v1.11 — 极速引擎跃迁、偏旁合并对齐、三语专项测试与全链路诊断监控

> 发布版本：`v1.11`（`package.json` = `1.1.1`）
> 发布形态：纯本地离线 Web 应用 + 单文件离线体验版
> 盲水印协议：`WBREEZE-LOCAL-V1`（向前兼容）

## 一句话

v1.11 把「写得像」推进到「写得快、看得清、可诊断」：偏旁合并修复左右结构被切碎，1024 容量 LRU 字形缓存把整页重绘压到 1–4 ms，中英混排获得整词换行与 0.18em 呼吸间距，并新增 6 大子系统全链路监控抽屉。

## 新增能力

- **S2 同行偏旁合并聚类**：`mergeAdjacentRadicals(boxes, medianHeight)` 按行聚类，水平间距 `< 0.34 × medianHeight` 且合并宽高比落在 `[0.55, 1.38]` 时合并为一个完整汉字框；内置样本 141 个原始连通域 → 88 个有效汉字。
- **LRU 字形纹理缓存**：容量 1024，键由 `char + variantIdx + inkColor + brushHash + warpHash` 组成；S4 交互重绘由 `requestAnimationFrame` 合并。浏览器实测缓存命中率 85.6%，单字冷启动 4.96 ms / 命中 0.11 ms，加速 46×；整页重绘 4.3 ms。
- **三语出版级排版**：纯英文整词换行、不拦腰截断；词间呼吸；中英 / 数字交界插入 0.18em 微距，英文基线轻微下沉，叠加 `latinSlantDeg`。
- **全链路监控抽屉**：顶部「监控」打开 400px 米白磨砂抽屉，覆盖 S1–S6 六大子系统，支持 `Esc` / 遮罩关闭、一键体检与 `wbreeze-diagnostics-v1.11.json` 导出。
- **S4 性能微读数**：画布右上角实时显示 `x ms · 缓存 y%`，专注模式自动隐藏；场景区新增 A 纯英文 / B 纯中文 / C 中英混合三篇基准文本一键切换。
- **三篇基准文本**：A 纯英文 348 字符、B 纯中文 157 字符、C 中英混合 172 字符，全部写入自动化测试与 S4 预设。

## 验证结果

| 项 | 结果 |
| --- | --- |
| Vitest | 8 个文件 / 64 个用例全部通过，约 1.37s |
| 双构建 | `npm run build`、`npm run build:single` 零报错 |
| 生产产物 | dist 388,086 B；单文件 388,025 B |
| 离线单文件 | `file://` 打开 0 console error / warning |
| 三篇文本禁写区 | 交集面积均为 0 |
| 150 DPI 盲水印 | A / B / C 均 100% 还原 `WBREEZE-LOCAL-V1` |
| 监控 6 模块 | S1–S6 实测均为「健康」 |

## 复现

```powershell
npm test
npm run build
npm run build:single
npm run preview
```

浏览器打开 `http://localhost:4173/`，点击顶部「监控」，再点「运行全链路体检」。
