import type { SpeakTier } from '../types';

// 发言层级展示配置：分析页个人画像表格与分组管理学生卡片共用
// dot = 卡片色点配色；badge = 表格徽章配色
export const SPEAK_TIER_META: Record<SpeakTier, { label: string; dot: string; badge: string }> = {
  top15: {
    label: 'Top 15%',
    dot: 'bg-emerald-500',
    badge: 'border border-emerald-200 bg-emerald-50 text-emerald-700',
  },
  top15_40: {
    label: 'Top 15%-40%',
    dot: 'bg-sky-500',
    badge: 'border border-sky-200 bg-sky-50 text-sky-700',
  },
  top40_60: {
    label: 'Top 40%-60%',
    dot: 'bg-amber-500',
    badge: 'border border-amber-200 bg-amber-50 text-amber-700',
  },
  top60_90: {
    label: 'Top 60%-90%',
    dot: 'bg-orange-500',
    badge: 'border border-orange-200 bg-orange-50 text-orange-700',
  },
  bottom10: {
    label: '末10%',
    dot: 'bg-red-500',
    badge: 'border border-red-200 bg-red-50 text-red-700',
  },
  silent: {
    label: '未发言',
    dot: 'bg-ink-500/40',
    badge: 'border border-ink-900/10 bg-ink-900/5 text-ink-500',
  },
};

// 层级徽章（表格用）：带图例说明的 title 提示；context 标明发言数口径（本次/历史课堂）
export function tierTitle(tier: SpeakTier, count: number, context = '小组发言'): string {
  return `${context} ${count} 条 · ${SPEAK_TIER_META[tier].label}`;
}
