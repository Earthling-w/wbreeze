/**
 * 写清风 · WBreeze — 大赛评审 3 大场景一键预设
 * 每个场景同时联动正文、纸型、墨色、笔刷与人味参数。
 */

export const SCENARIOS = [
  {
    id: 'family',
    label: '家书传承',
    hint: '纯白信笺 · 蓝黑钢笔 · 日常笔记 · 高笔压与惯性',
    text:
      '亲爱的家人：\n见字如面。近来天气转凉，记得添衣。\n小时候总觉得您的字写得很慢，一笔一画，像把日子也写慢了。如今再翻出旧信，纸已经泛黄，字却还温着。\n我把这些字一个个留了下来，想以后也用同样的笔迹，给家里写信。\n愿平安，愿常聚。',
    paper: { type: 'blank', typeLabel: '纯白信笺', lineSpacing: 40, marginX: 84 },
    preset: 'daily',
    ink: 'ink-2',
    inkColor: '#2E3A46',
    inertia: 0.9,
    brush: { pressure: 0.88, tilt: 0.44, speed: 0.5, inkLoad: 0.86, springBack: 0.58 },
    human: { jitter: 0.16, pause: 0.6, fatigue: 0.16, slant: 0.1, spacing: 0.28, ligature: 0.45 }
  },
  {
    id: 'access',
    label: '无障碍书信',
    hint: '经典横线纸 · 墨黑中性笔 · 工整考试风 · 柔和骑线漂移',
    text:
      '尊敬的老师：\n您好！\n在康复训练的这段时间里，手部的力量还不太稳定，写字常常会抖。借助写清风，我重新把想说的话一笔一画写清楚了。\n谢谢您一直以来的耐心与鼓励。等手再好一些，我想亲手给您写一封完整的感谢信。\n祝您身体健康，工作顺利。\n学生敬上',
    paper: { type: 'lined', typeLabel: '横线纸', lineSpacing: 38, marginX: 78 },
    preset: 'neat',
    ink: 'ink-1',
    inkColor: '#1F1D1A',
    inertia: 0.66,
    brush: { pressure: 0.66, tilt: 0.56, speed: 0.68, inkLoad: 0.72, springBack: 0.52 },
    human: { jitter: 0.24, pause: 0.52, fatigue: 0.22, slant: 0.08, spacing: 0.4, ligature: 0.2 }
  },
  {
    id: 'science',
    label: '科研记录',
    hint: '实验报告单 · 3 处禁写区自动绕行 · 高频连写词块',
    text:
      '实验名称：城市交叉口信号配时观测\n观测日期：2026-12-08\n观测地点：学府路与清风街交叉口\n\n一、观测目的\n记录高峰时段车流到达与排队消散特征，为信号配时优化提供依据。\n\n二、观测方法\n采用人工计数与视频复核相结合的方法，每 15 分钟统计一次东西向与南北向直行、左转车流量，并记录排队长度与二次排队次数。\n\n三、观测记录\n07:30—07:45 东西向直行 186 辆，左转 42 辆；南北向直行 121 辆，左转 35 辆。\n07:45—08:00 东西向直行 214 辆，左转 51 辆；南北向直行 137 辆，左转 39 辆。\n\n四、初步结论\n东西向直行流量在 07:45 后明显上升，建议将绿灯时长增加 6 秒，并同步观察下游路口排队变化。',
    paper: { type: 'report', typeLabel: '实验报告单', lineSpacing: 34, marginX: 78 },
    preset: 'daily',
    ink: 'ink-2',
    inkColor: '#2A2723',
    inertia: 0.76,
    brush: { pressure: 0.7, tilt: 0.52, speed: 0.74, inkLoad: 0.7, springBack: 0.42 },
    human: { jitter: 0.42, pause: 0.3, fatigue: 0.36, slant: 0.22, spacing: 0.44, ligature: 0.9 }
  }
];

export function getScenario(id) {
  return SCENARIOS.find((scenario) => scenario.id === id) || null;
}

const PAPER_TYPE_IDS = new Set(['lined', 'grid', 'report', 'blank']);

export function validateScenario(scenario) {
  if (!scenario || typeof scenario !== 'object') return false;
  if (!scenario.id || !scenario.label || !scenario.text) return false;
  if (!scenario.paper || !PAPER_TYPE_IDS.has(scenario.paper.type)) return false;
  if (!Number.isFinite(scenario.paper.lineSpacing) || scenario.paper.lineSpacing <= 0) return false;
  if (!/^#[0-9A-Fa-f]{6}$/.test(String(scenario.inkColor || ''))) return false;
  if (!Number.isFinite(scenario.inertia) || scenario.inertia < 0 || scenario.inertia > 1) return false;
  const checks = [
    ...Object.values(scenario.brush || {}),
    ...Object.values(scenario.human || {})
  ];
  return checks.length > 0 && checks.every((value) => Number.isFinite(value) && value >= 0 && value <= 1);
}
