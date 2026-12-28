import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';

type RangeKey = '6M' | '1Y' | '3Y' | '5Y';
type MacroOverlay = 'none' | 'effr' | 'us10y' | 'cpi_yoy' | 'spx';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
  onAskMetric?: (id: string) => void;
}

const OVERLAY_LABELS: Record<MacroOverlay, string> = {
  none: 'No Overlay',
  effr: 'Fed Funds (EFFR %)',
  us10y: '10Y Yield (%)',
  cpi_yoy: 'CPI YoY (%)',
  spx: 'S&P 500',
};

export const PriceEventsChart: React.FC<Props> = ({ data, dark, onAskMetric }) => {
  const [range, setRange] = useState<RangeKey>('3Y');
  const [overlay, setOverlay] = useState<MacroOverlay>('us10y');
  const [showSma, setShowSma] = useState(true);
  const [showAtr, setShowAtr] = useState(false);
  const [showMilestones, setShowMilestones] = useState(true);
  const [showEarnings, setShowEarnings] = useState(true);
  const [showAnomalies, setShowAnomalies] = useState(true);
  const [showInsiders, setShowInsiders] = useState(true);
  const [showCongress, setShowCongress] = useState(true);

  const option = useMemo<echarts.EChartsOption>(() => {
    const sliceMap: Record<RangeKey, number> = { '6M': 126, '1Y': 252, '3Y': 756, '5Y': 1400 };
    const sliced = data.price_chart.prices.slice(-sliceMap[range]);
    const dates = sliced.map((p) => p.date);
    const startDate = dates[0] || '';
    const endDate = dates[dates.length - 1] || '';
    const dateSet = new Set(dates);
    const priceByDate = new Map(sliced.map((p) => [p.date, p.close]));

    const textColor = dark ? '#94a3b8' : '#64748b';
    const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';
    const priceLineColor = dark ? '#e0b973' : '#1e293b';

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

    const findClosestDate = (target: string): string | null => dates.find((d) => d >= target) || null;

    const earningsPins = showEarnings
      ? data.earnings_playbook.events
          .filter((e) => e.date >= startDate && e.date <= endDate && dateSet.has(e.date))
          .map((e) => ({
            value: [e.date, e.close],
            event: e,
            itemStyle: {
              color: e.beat === true ? '#10b981' : e.beat === false ? '#e11d48' : '#c69749',
              borderColor: dark ? '#0b1120' : '#ffffff',
              borderWidth: 2,
            },
          }))
      : [];

    const anomPins = showAnomalies && data.anomalies.available
      ? data.anomalies.anomalies
          .filter((a) => a.date >= startDate && a.date <= endDate && dateSet.has(a.date))
          .map((a) => ({
            value: [a.date, a.close],
            anom: a,
            symbol: 'triangle',
            symbolRotate: a.kind === 'distribution' ? 180 : 0,
            itemStyle: {
              color: a.kind === 'accumulation' ? '#0ea5e9' : a.kind === 'distribution' ? '#f97316' : '#a855f7',
              borderColor: dark ? '#0b1120' : '#fff',
              borderWidth: 1,
            },
          }))
      : [];

    const insiderPins = showInsiders && data.insiders.available
      ? data.insiders.transactions
          .map((tx) => {
            const xDate = findClosestDate(tx.date);
            if (!xDate || xDate > endDate) return null;
            return {
              value: [xDate, priceByDate.get(xDate) || tx.price],
              tx,
              symbol: 'diamond',
              itemStyle: {
                color: tx.code === 'P' ? '#22c55e' : '#ef4444',
                borderColor: '#ffffff',
                borderWidth: 1,
              },
            };
          })
          .filter(Boolean)
      : [];

    const congressPins = showCongress && data.politicians?.available
      ? (data.politicians.transactions || [])
          .filter((tx) => tx.tx_date && (tx.tx_type === 'buy' || tx.tx_type === 'sell') && tx.tx_date >= startDate && tx.tx_date <= endDate)
          .map((tx) => {
            const xDate = tx.tx_date ? findClosestDate(tx.tx_date) : null;
            if (!xDate || xDate > endDate) return null;
            return {
              value: [xDate, priceByDate.get(xDate) || tx.price],
              pol: tx,
              symbol: 'rect',
              itemStyle: {
                color: tx.tx_type === 'buy' ? '#10b981' : '#f43f5e',
                borderColor: '#6366f1',
                borderWidth: 1.4,
              },
            };
          })
          .filter(Boolean)
      : [];

    const markLineData = showMilestones
      ? data.price_chart.milestones
          .filter((m) => m.date >= startDate && m.date <= endDate)
          .map((m) => {
            const xDate = findClosestDate(m.date);
            if (!xDate) return null;
            const color = m.kind === 'hike' ? '#e11d48' : m.kind === 'cut' ? '#10b981' : m.kind === 'cpi' ? '#d97706' : '#6366f1';
            return {
              xAxis: xDate,
              lineStyle: { color, type: 'dashed' as const, width: 1.2, opacity: 0.7 },
              label: { show: true, formatter: m.label, color, fontSize: 10, position: 'insideEndTop' as const, backgroundColor: dark ? 'rgba(11,17,32,0.82)' : 'rgba(255,255,255,0.85)', padding: [2, 4], borderRadius: 4 },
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
            type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [
              { offset: 0, color: dark ? 'rgba(224,185,115,0.2)' : 'rgba(30,41,59,0.1)' },
              { offset: 1, color: 'rgba(0,0,0,0)' },
            ],
          },
        },
        markLine: { symbol: 'none', silent: true, data: markLineData as never },
      },
    ];

    if (showSma) {
      series.push(
        { name: 'SMA 50', type: 'line', data: sliced.map((p) => p.sma50), showSymbol: false, lineStyle: { width: 1.2, color: '#38bdf8' } },
        { name: 'SMA 200', type: 'line', data: sliced.map((p) => p.sma200), showSymbol: false, lineStyle: { width: 1.4, color: '#a855f7', type: 'dashed' } }
      );
    }
    if (showAtr) {
      series.push({ name: 'ATR 2.5x Stop', type: 'line', data: sliced.map((p) => p.atr_stop), showSymbol: false, lineStyle: { width: 1.3, color: '#f97316', type: 'dotted' } });
    }
    if (overlay !== 'none') {
      series.push({
        name: OVERLAY_LABELS[overlay],
        type: 'line',
        yAxisIndex: 1,
        data: alignOverlay(overlay),
        showSymbol: false,
        step: overlay === 'effr' ? 'end' : undefined,
        lineStyle: { width: 1.6, color: '#e11d48', opacity: 0.7 },
      });
    }
    if (showEarnings && earningsPins.length) {
      series.push({ name: 'Earnings', type: 'scatter', data: earningsPins as never, symbolSize: 10, z: 10 });
    }
    if (showAnomalies && anomPins.length) {
      series.push({ name: 'ML Anomalies', type: 'scatter', data: anomPins as never, symbolSize: 10, z: 11 });
    }
    if (showInsiders && insiderPins.length) {
      series.push({ name: 'Form 4 Insiders', type: 'scatter', data: insiderPins as never, symbolSize: 10, z: 12 });
    }
    if (showCongress && congressPins.length) {
      series.push({ name: 'Congress Trades', type: 'scatter', data: congressPins as never, symbolSize: 9, z: 13 });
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
          let html = `<div style="font-weight:600;margin-bottom:4px;font-family:JetBrains Mono">${(list[0] as { axisValue: string }).axisValue}</div>`;
          for (const item of list as { seriesName: string; color: string; data: unknown }[]) {
            if (item.seriesName === 'Earnings') {
              const ev = (item.data as { event?: AnalysisResponse['earnings_playbook']['events'][0] }).event;
              if (ev) html += `<div style="margin-top:4px;color:${ev.beat ? '#10b981' : '#e11d48'}"><b>Earnings (${ev.beat === true ? 'BEAT' : ev.beat === false ? 'MISS' : '8-K'})</b> · Pre10D: ${ev.pre_10d_pct ?? '—'}% · Post1D: ${ev.post_1d_pct ?? '—'}%</div>`;
            } else if (item.seriesName === 'ML Anomalies') {
              const a = (item.data as { anom?: AnalysisResponse['anomalies']['anomalies'][0] }).anom;
              if (a) html += `<div style="margin-top:4px;color:#0ea5e9"><b>ML Anomaly (${a.kind})</b> · 1D: ${a.ret_1d_pct}% · Vol z=${a.vol_zscore}</div>`;
            } else if (item.seriesName === 'Form 4 Insiders') {
              const tx = (item.data as { tx?: AnalysisResponse['insiders']['transactions'][0] }).tx;
              if (tx) html += `<div style="margin-top:4px;color:${tx.code === 'P' ? '#22c55e' : '#ef4444'}"><b>Form 4 ${tx.type}</b>: ${tx.owner} ($${(tx.value_usd / 1e3).toFixed(0)}K)</div>`;
            } else if (item.seriesName === 'Congress Trades') {
              const pol = (item.data as { pol?: NonNullable<AnalysisResponse['politicians']>['transactions'][0] }).pol;
              if (pol) {
                const lag = pol.reporting_gap_days !== null ? ` · Lag ${pol.reporting_gap_days}d` : '';
                html += `<div style="margin-top:4px;color:${pol.tx_type === 'buy' ? '#10b981' : '#f43f5e'}"><b>Congress ${pol.tx_type.toUpperCase()}</b>: ${pol.politician} (${pol.party}-${pol.state}) · ${pol.size_label}${lag}</div>`;
              }
            } else if (typeof item.data === 'number') {
              const fmt = item.seriesName.includes('%') ? `${item.data.toFixed(2)}%` : item.seriesName === 'S&P 500' ? item.data.toLocaleString() : `$${item.data.toFixed(2)}`;
              html += `<div style="display:flex;justify-content:space-between;gap:12px"><span>${item.seriesName}</span><b style="font-family:JetBrains Mono">${fmt}</b></div>`;
            }
          }
          return html;
        },
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 10 } },
      grid: { left: 54, right: overlay !== 'none' ? 54 : 20, top: 44, bottom: 54 },
      xAxis: { type: 'category', data: dates, axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: [
        { type: 'value', scale: true, axisLabel: { color: textColor, fontSize: 10, formatter: '${value}' }, splitLine: { lineStyle: { color: gridColor } } },
        { type: 'value', scale: true, show: overlay !== 'none', axisLabel: { color: '#e11d48', fontSize: 10, formatter: overlay === 'spx' ? '{value}' : '{value}%' }, splitLine: { show: false } },
      ],
      dataZoom: [
        { type: 'inside', start: 0, end: 100 },
        { type: 'slider', height: 20, bottom: 8, borderColor: gridColor, textStyle: { color: textColor, fontSize: 10 } },
      ],
      series,
    };
  }, [data, dark, range, overlay, showSma, showAtr, showMilestones, showEarnings, showAnomalies, showInsiders, showCongress]);

  return (
    <section className="card-surface p-5 sm:p-6">
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 mb-4">
        <div>
          <h2 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
            Price Trajectory, Events, Anomalies &amp; Insiders
            <InfoTip id="price_trajectory_chart" symbol={data.symbol} onAsk={onAskMetric} />
          </h2>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            Dots = Earnings · Triangles = ML Volume Anomalies (surpriver) · Diamonds = Form 4 · Squares = Congress Trades · Lines = Fed/CPI shifts
          </p>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)]">
            {(['6M', '1Y', '3Y', '5Y'] as RangeKey[]).map((r) => (
              <button key={r} onClick={() => setRange(r)} className={`px-2 py-1 text-xs font-mono-num rounded-md cursor-pointer ${range === r ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'}`}>
                {r}
              </button>
            ))}
          </div>
          <select value={overlay} onChange={(e) => setOverlay(e.target.value as MacroOverlay)} className="text-xs px-2 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] cursor-pointer">
            {(Object.keys(OVERLAY_LABELS) as MacroOverlay[]).map((k) => <option key={k} value={k}>Overlay: {OVERLAY_LABELS[k]}</option>)}
          </select>
          <Pill active={showSma} onClick={() => setShowSma((v) => !v)} label="SMAs" />
          <Pill active={showAtr} onClick={() => setShowAtr((v) => !v)} label="ATR Stop" />
          <Pill active={showEarnings} onClick={() => setShowEarnings((v) => !v)} label="Earnings" />
          <Pill active={showAnomalies} onClick={() => setShowAnomalies((v) => !v)} label="Anomalies" />
          <Pill active={showInsiders} onClick={() => setShowInsiders((v) => !v)} label="Insiders" />
          <Pill active={showCongress} onClick={() => setShowCongress((v) => !v)} label="Congress" />
          <Pill active={showMilestones} onClick={() => setShowMilestones((v) => !v)} label="Fed/CPI" />
        </div>
      </div>

      <EChartBox option={option} height={415} />
    </section>
  );
};

const Pill: React.FC<{ active: boolean; onClick: () => void; label: string }> = ({ active, onClick, label }) => (
  <button onClick={onClick} className={`px-2 py-1 rounded-lg text-xs border transition cursor-pointer ${active ? 'bg-[var(--accent-gold-soft)] border-[var(--accent-gold)]/45 text-[var(--ink-primary)] font-medium' : 'bg-transparent border-[var(--border-subtle)] text-[var(--ink-muted)]'}`}>
    {label}
  </button>
);
