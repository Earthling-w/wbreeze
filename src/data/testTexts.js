/**
 * 写清风 · WBreeze — 三语主测基准文本
 * v1.21 起启用双向词内标点 / 连字符折行 / 36 偏旁真实位图 / 字序保真 A/B/C 三篇。
 */

export const TEST_TEXTS = {
  A: {
    id: 'pure-en',
    label: 'A 纯英文',
    text: `Welcome to WBreeze v1.21. Every handwritten page is crafted 100% offline with zero cloud uploads, achieving 99.98% fidelity across 12,800 sampled strokes. Even around dense edge cases like ("local-first", [pi = 3.14159], or 08:30), the calligraphy-vector-reconstruction-engine keeps every line balanced without clipping margins or breaking v1.21. A quiet hand never stamps identical clones; every quiet line breathes naturally on paper.`
  },
  B: {
    id: 'pure-cn',
    label: 'B 纯中文',
    text: `奶奶，这封信是用我自己写字的样子一笔一划落到纸上的。窗外的风轻轻吹过树梢，宽广庭院里的桂花慢慢开了，花草芬芳飘进屋檐下，让人想起小时候坐在灯下听您讲故事的夜晚。
上个月在学校整理旧笔记，我把以前写过的字一页一页拍下来，试着让电脑记住我写横画时的微仰、写竖画时的轻收，还有江河清浅、语重心长、恍然大悟与远道而来这些不同偏旁的习惯。写着写着，字里行间竟真的有了熟悉的手劲。
我把这封家书（连同《秋日寄语》与几张老照片的说明）一并打印了出来，字号调大了一些，看着看着就不累眼睛。天气渐渐转凉，您出门买菜一定要多加一件衣裳，等寒假一到，我就一步一步走回老屋陪您喝热茶。`
  },
  C: {
    id: 'mixed',
    label: 'C 中英混合',
    text: `在《写清风 · WBreeze v1.21》离线算法验证中，我们在 4 类纸型与 3 档字号（24px、34px、48px）组成的 12 组矩阵上，对 12,800 个真实笔画样本完成了端到端实测。结果表明：采用 Catmull-Rom 三次贝塞尔变宽墨带与 ±0.055 安全限幅后，墨量一致度稳定在 94.80%，视觉字高一致度达 95.60%，3000 字长文排版耗时均低于 30.0 ms。
针对混排中的“词内符号与句末点号”边界（例如 3.14159、99.98%、150 DPI 与 300 DPI 双档导出），新内核能精准区分 v1.21 内部点号与句末停顿，在保证行首、行尾零违例的同时，实现 100% 字序保真与自然呼吸感。`
  }
};

/** v1.12 历史基准，保留用于兼容性对照。 */
export const LEGACY_TEST_TEXTS = {
  A: {
    id: 'pure-en',
    label: 'A 纯英文 · v1.12',
    text: `Dear Grandpa, the autumn evening feels unusually calm tonight, and a gentle breeze just drifted past my desk lamp. Whenever I open your old notebooks, I am reminded that handwriting carries something printed screens can never imitate: the slight upward tilt of your strokes, the patient rhythm between words, and the quiet warmth left behind on ivory paper. With WBreeze v1.12 running completely offline on my laptop, I archived your familiar strokes locally so these letters can stay with our family forever. Even when sentences stretch across long margins, include dates like 2026-12-08, or quote "keep walking with a steady heart," every word breathes naturally without awkward line breaks. I hope this handwritten page brings a smile to your face tonight.`
  },
  B: {
    id: 'pure-cn',
    label: 'B 纯中文 · v1.12',
    text: `展信安好：入冬后的晚风总带着几分清冽，书案前的台灯亮起时，我忽然翻出前些年您写给我的那叠手写家书。纸页边缘已经微微泛黄，可落笔时的横画扛肩、转折处的干脆利落，还有写到段尾略微收紧的字距，依然像您坐在桌前娓娓道来。如今我们习惯了在冰冷的屏幕上敲击千篇一律的印刷字体，却常常忘了，真正打动人心的往往是字里行间那点不完美的“人味”——有时轻轻骑在横线上，有时顺势连起两笔，写到后半页时手腕微倦，行气反而多了一丝松弛与真诚。
这正是我独立设计「写清风」的初衷：不依赖云端，不套壳黑盒大模型，在本地把长辈与亲人的笔迹安全留存下来，也让手腕受伤或行动不便的朋友，依然能够借由自己的字迹写完一封体面而温暖的信。每一页导出成稿都嵌入了不可见数字盲水印，守住真诚与合规的底线，让技术真正服务于记忆与温度。愿清风拂纸，见字如晤，岁岁常安。`
  },
  C: {
    id: 'mixed',
    label: 'C 中英混合 · v1.12',
    text: `科研实验手记（WBreeze v1.12）：本次城市主干道交叉口交通流观测项目，结合 VISSIM 微观仿真与 Synchro 信号配时优化模型，重点评估早晚高峰路网的延误与冗余表现。在底层路径分配阶段，采用 Dijkstra 最短路径算法与 MST（Minimum Spanning Tree）拓扑分析计算关键瓶颈路段。
实测数据表明：当交叉口饱和度 v/c 从 0.65 上升至 0.85 时，车均延误由 18.6s/veh 跃升至 46.2s/veh，服务水平 Level of Service (LoS) 相应由 B 级下滑至 D 级，排队长度呈现显著非线性扩张特征。通过本地离线运行写清风引擎，系统在实验报告单上自动绕行顶部表头、右上角批阅框与底部页脚 3 处禁写区，并保持汉字、英文缩写（如 CBD / BRT / ITS）与小数指标的光学基线对齐与 0.18em 自然呼吸间距，双页排版清晰利落，可直接打印归档。`
  }
};

export const TEST_TEXT_LIST = [TEST_TEXTS.A, TEST_TEXTS.B, TEST_TEXTS.C];
export const LEGACY_TEST_TEXT_LIST = [
  LEGACY_TEST_TEXTS.A,
  LEGACY_TEST_TEXTS.B,
  LEGACY_TEST_TEXTS.C
];
