import React, { useMemo } from 'react';
import type * as echarts from 'echarts';
import { CalendarDays, Eye } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
}

export const SeasonalityChecklist: React.FC<Props> = ({ data, dark }) => {
  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const option = useMemo<echarts.EChartsOption>(() => {
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          const p = list[0] as { dataIndex: number };
          const row = data.seasonality[p.dataIndex];
          if (!row) return '';
          return `<div><b>${row.month}</b> (${row.samples} yrs)<br/>Avg Return: <b>${row.avg_return_pct > 0 ? '+' : ''}${row.avg_return_pct.toFixed(2)}%</b><br/>Win Rate: ${row.win_rate_pct.toFixed(0)}%</div>`;
        },
      },
      grid: { left: 46, right: 16, top: 26, bottom: 28 },
      xAxis: {
        type: 'category',
        data: data.seasonality.map((s) => s.month),
        axisLabel: { color: textColor, fontSize: 11 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridColor } },
      },
      series: [
        {
          name: 'Avg Monthly Return %',
          type: 'bar',
          barMaxWidth: 32,
          data: data.seasonality.map((s) => ({
            value: s.avg_return_pct,
            itemStyle: {
              color: s.avg_return_pct >= 0 ? '#10b981' : '#e11d48',
              borderRadius: s.avg_return_pct >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5],
            },
          })),
          label: {
            show: true,
            position: 'top',
            formatter: (p: { dataIndex: number }) => `${data.seasonality[p.dataIndex]?.win_rate_pct.toFixed(0)}%`,
            color: textColor,
            fontSize: 9,
            fontFamily: 'JetBrains Mono',
          },
        },
      ],
    };
  }, [data.seasonality, dark, textColor, gridColor]);

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 card-surface p-5 sm:p-6">
        <div className="flex items-center gap-2 mb-1">
          <CalendarDays className="w-4 h-4 text-[var(--accent-gold)]" />
          <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
            5Y Monthly Seasonality
            <InfoTip id="seasonality_5y" symbol={data.symbol} />
          </h3>
        </div>
        <p className="text-xs text-[var(--ink-muted)] mb-3">
          Average monthly return % (top labels show historical % of positive months)
        </p>
        <EChartBox option={option} height={240} />
      </div>

      <div className="lg:col-span-5 card-surface p-5 sm:p-6 flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Eye className="w-4 h-4 text-[var(--accent-gold)]" />
          <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
            Key Patterns to Watch
            <InfoTip id="key_patterns" symbol={data.symbol} />
          </h3>
        </div>
        <ul className="space-y-3 text-xs leading-relaxed">
          {data.sell_readiness.patterns_to_watch.map((item, i) => (
            <li key={i} className="subtle-surface p-3 text-[var(--ink-primary)]">
              {item}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
};
