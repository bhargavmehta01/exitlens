import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';

type RangeKey = '6M' | '1Y' | '3Y' | '5Y';
type MacroOverlay = 'none' | 'effr' | 'us10y' | 'cpi_yoy' | 'spx';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
}

const OVERLAY_LABELS: Record<MacroOverlay, string> = {
  none: 'No Overlay',
  effr: 'Fed Funds (EFFR %)',
  us10y: '10Y Yield (%)',
  cpi_yoy: 'CPI YoY (%)',
  spx: 'S&P 500',
};

export const PriceEventsChart: React.FC<Props> = ({ data, dark }) => {
  const [range, setRange] = useState<RangeKey>('3Y');
  const [overlay, setOverlay] = useState<MacroOverlay>('effr');
  const [showSma, setShowSma] = useState(true);
  const [showMilestones, setShowMilestones] = useState(true);
  const [showEarnings, setShowEarnings] = useState(true);

  const option = useMemo<echarts.EChartsOption>(() => {
    const allPrices = data.price_chart.prices;
    const sliceMap: Record<RangeKey, number> = { '6M': 126, '1Y': 252, '3Y': 756, '5Y': 1400 };
    const sliced = allPrices.slice(-sliceMap[range]);
    const dates = sliced.map((p) => p.date);
    const startDate = dates[0] || '';
    const endDate = dates[dates.length - 1] || '';

    const textColor = dark ? '#94a3b8' : '#64748b';
    const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';
    const priceLineColor = dark ? '#e0b973' : '#1e293b';

    // Align macro daily overlay onto stock trading dates using forward-fill
    const alignOverlay = (key: MacroOverlay): (number | null)[] => {
      if (key === 'none') return [];
      const src = data.price_chart.macro_daily[key] || [];
      if (!src.length) return [];
      const sorted = [...src].sort((a, b) => a.date.localeCompare(b.date));
      let j = 0;
      let last: number | null = null;
      return dates.map((d) => {
        while (j < sorted.length && sorted[j].date <= d) {
          last = sorted[j].value;
          j += 1;
        }
        return last;
      });
    };

    const overlayValues = alignOverlay(overlay);

    // Earnings pins mapped to exact chart dates
    const dateSet = new Set(dates);
    const earningsPins = showEarnings
      ? data.earnings_playbook.events
          .filter((e) => e.date >= startDate && e.date <= endDate && dateSet.has(e.date))
          .map((e) => ({
            name: e.date,
            value: [e.date, e.close],
            event: e,
            itemStyle: {
              color: e.beat === true ? '#10b981' : e.beat === false ? '#e11d48' : '#c69749',
              borderColor: dark ? '#0b1120' : '#ffffff',
              borderWidth: 2,
            },
          }))
      : [];

    // Macro milestone vertical lines mapped to closest trading day on or after milestone date
    const findClosestDate = (target: string): string | null => {
      for (const d of dates) {
        if (d >= target) return d;
      }
      return null;
    };

    const markLineData = showMilestones
      ? data.price_chart.milestones
          .filter((m) => m.date >= startDate && m.date <= endDate)
          .map((m) => {
            const xDate = findClosestDate(m.date);
            if (!xDate) return null;
            const color =
              m.kind === 'hike' ? '#e11d48' : m.kind === 'cut' ? '#10b981' : m.kind === 'cpi' ? '#d97706' : '#6366f1';
            return {
              xAxis: xDate,
              lineStyle: { color, type: 'dashed' as const, width: 1.2, opacity: 0.75 },
              label: {
                show: true,
                formatter: m.label,
                color,
                fontSize: 10,
                position: 'insideEndTop' as const,
                rotate: 0,
                backgroundColor: dark ? 'rgba(11,17,32,0.8)' : 'rgba(255,255,255,0.85)',
                padding: [2, 5],
                borderRadius: 4,
              },
            };
          })
          .filter(Boolean)
      : [];

    const series: echarts.SeriesOption[] = [
      {
        name: `${data.symbol} Price`,
        type: 'line',
        data: sliced.map((p) => p.close),
        showSymbol: false,
        smooth: 0.15,
        lineStyle: { width: 2.2, color: priceLineColor },
        areaStyle: {
          color: {
            type: 'linear',
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: dark ? 'rgba(224,185,115,0.22)' : 'rgba(30,41,59,0.12)' },
              { offset: 1, color: dark ? 'rgba(224,185,115,0.0)' : 'rgba(30,41,59,0.0)' },
            ],
          },
        },
        markLine: {
          symbol: 'none',
          silent: true,
          data: markLineData as never,
        },
      },
    ];

    if (showSma) {
      series.push(
        {
          name: 'SMA 50',
          type: 'line',
          data: sliced.map((p) => p.sma50),
          showSymbol: false,
          lineStyle: { width: 1.2, color: '#38bdf8', opacity: 0.85 },
        },
        {
          name: 'SMA 200',
          type: 'line',
          data: sliced.map((p) => p.sma200),
          showSymbol: false,
          lineStyle: { width: 1.4, color: '#a855f7', type: 'dashed', opacity: 0.8 },
        }
      );
    }

    if (overlay !== 'none' && overlayValues.length > 0) {
      series.push({
        name: OVERLAY_LABELS[overlay],
        type: 'line',
        yAxisIndex: 1,
        data: overlayValues,
        showSymbol: false,
        step: overlay === 'effr' ? 'end' : undefined,
        lineStyle: { width: 1.7, color: '#e11d48', opacity: 0.72 },
      });
    }

    if (showEarnings && earningsPins.length > 0) {
      series.push({
        name: 'Earnings Events',
        type: 'scatter',
        data: earningsPins as never,
        symbolSize: 11,
        z: 10,
      });
    }

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
        formatter: (params: unknown) => {
          const list = Array.isArray(params) ? params : [params];
          if (!list.length) return '';
          const first = list[0] as { axisValue: string };
          let html = `<div style="font-weight:600;margin-bottom:4px;font-family:JetBrains Mono,monospace">${first.axisValue}</div>`;
          let earnBlock = '';
          for (const item of list as { seriesName: string; color: string; data: unknown }[]) {
            if (item.seriesName === 'Earnings Events') {
              const d = item.data as { event?: AnalysisResponse['earnings_playbook']['events'][0] };
              if (d?.event) {
                const ev = d.event;
                const badge = ev.beat === true ? 'BEAT' : ev.beat === false ? 'MISS' : '8-K';
                const bColor = ev.beat === true ? '#10b981' : ev.beat === false ? '#e11d48' : '#c69749';
                earnBlock = `<div style="margin-top:6px;padding-top:6px;border-top:1px solid rgba(148,163,184,0.25)">
                  <div style="font-weight:600;color:${bColor}">Earnings Report (${badge})</div>
                  ${ev.eps_actual !== null ? `<div>EPS: $${ev.eps_actual.toFixed(2)} vs $${ev.eps_estimate?.toFixed(2) ?? '—'} (${ev.surprise_pct !== null ? (ev.surprise_pct > 0 ? '+' : '') + ev.surprise_pct.toFixed(1) + '%' : '—'})</div>` : ''}
                  <div>Pre 10D: <b>${ev.pre_10d_pct !== null ? (ev.pre_10d_pct > 0 ? '+' : '') + ev.pre_10d_pct.toFixed(1) + '%' : '—'}</b> · Post 1D: <b>${ev.post_1d_pct !== null ? (ev.post_1d_pct > 0 ? '+' : '') + ev.post_1d_pct.toFixed(1) + '%' : '—'}</b> · Post 5D: <b>${ev.post_5d_pct !== null ? (ev.post_5d_pct > 0 ? '+' : '') + ev.post_5d_pct.toFixed(1) + '%' : '—'}</b></div>
                </div>`;
              }
            } else {
              const v = item.data;
              const formatted =
                typeof v === 'number'
                  ? item.seriesName.includes('%')
                    ? `${v.toFixed(2)}%`
                    : item.seriesName === 'S&P 500'
                      ? v.toLocaleString(undefined, { maximumFractionDigits: 0 })
                      : `$${v.toFixed(2)}`
                  : '—';
              html += `<div style="display:flex;justify-content:space-between;gap:14px"><span><span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${item.color};margin-right:6px"></span>${item.seriesName}</span><span style="font-family:JetBrains Mono,monospace;font-weight:600">${formatted}</span></div>`;
            }
          }
          return html + earnBlock;
        },
      },
      legend: {
        top: 0,
        textStyle: { color: textColor, fontSize: 11 },
      },
      grid: { left: 56, right: overlay !== 'none' ? 56 : 24, top: 42, bottom: 56 },
      xAxis: {
        type: 'category',
        data: dates,
        axisLabel: { color: textColor, fontSize: 11 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: [
        {
          type: 'value',
          scale: true,
          axisLabel: { color: textColor, fontSize: 11, formatter: '${value}' },
          splitLine: { lineStyle: { color: gridColor } },
        },
        {
          type: 'value',
          scale: true,
          show: overlay !== 'none',
          axisLabel: {
            color: '#e11d48',
            fontSize: 11,
            formatter: overlay === 'spx' ? '{value}' : '{value}%',
          },
          splitLine: { show: false },
        },
      ],
      dataZoom: [
        { type: 'inside', start: 0, end: 100 },
        {
          type: 'slider',
          height: 20,
          bottom: 8,
          borderColor: gridColor,
          fillerColor: dark ? 'rgba(224,185,115,0.16)' : 'rgba(30,41,59,0.08)',
          textStyle: { color: textColor, fontSize: 10 },
        },
      ],
      series,
    };
  }, [data, dark, range, overlay, showSma, showMilestones, showEarnings]);

  return (
    <section className="card-surface p-5 sm:p-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3 mb-4">
        <div>
          <h2 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
            Price Trajectory, Earnings &amp; Macro Milestones
          </h2>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            Green dots = EPS beat · Red dots = EPS miss · Gold dots = SEC 8-K earnings release · Dashed lines = Fed/CPI regime shifts
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]">
            {(['6M', '1Y', '3Y', '5Y'] as RangeKey[]).map((r) => (
              <button
                key={r}
                onClick={() => setRange(r)}
                className={`px-2.5 py-1 text-xs font-mono-num rounded-md transition cursor-pointer ${
                  range === r
                    ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] shadow-sm font-semibold'
                    : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {r}
              </button>
            ))}
          </div>

          <select
            value={overlay}
            onChange={(e) => setOverlay(e.target.value as MacroOverlay)}
            className="text-xs px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] focus:outline-none cursor-pointer"
          >
            {(Object.keys(OVERLAY_LABELS) as MacroOverlay[]).map((k) => (
              <option key={k} value={k}>
                Overlay: {OVERLAY_LABELS[k]}
              </option>
            ))}
          </select>

          <TogglePill active={showSma} onClick={() => setShowSma((v) => !v)} label="SMAs" />
          <TogglePill active={showEarnings} onClick={() => setShowEarnings((v) => !v)} label="Earnings" />
          <TogglePill active={showMilestones} onClick={() => setShowMilestones((v) => !v)} label="Fed/CPI" />
        </div>
      </div>

      <EChartBox option={option} height={410} />
    </section>
  );
};

const TogglePill: React.FC<{ active: boolean; onClick: () => void; label: string }> = ({ active, onClick, label }) => (
  <button
    onClick={onClick}
    className={`px-2.5 py-1.5 rounded-lg text-xs border transition cursor-pointer ${
      active
        ? 'bg-[var(--accent-gold-soft)] border-[var(--accent-gold)]/45 text-[var(--ink-primary)] font-medium'
        : 'bg-transparent border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
    }`}
  >
    {label}
  </button>
);
