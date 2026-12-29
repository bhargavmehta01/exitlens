import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import { History, Info } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { FilterPills, SortableTh, sortRows, TableSearchInput, toggleSort, type SortState } from './TableControls';
import { clsTone, fmtPct, fmtPrice } from '../utils/format';

type BtSortKey = 'date' | 'filed_used' | 'signal' | 'sell_score' | 'close' | 'forward_ret_pct' | 'outcome';
type BtSignalFilter = 'all' | 'SELL_REVIEW' | 'BUY_ZONE' | 'HOLD';
type BtOutcomeFilter = 'all' | 'correct' | 'wrong';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
}

export const BacktestSection: React.FC<Props> = ({ data, dark }) => {
  const bt = data.backtest;
  const [horizon, setHorizon] = useState<'20' | '60' | '120'>('60');
  const [sigFilter, setSigFilter] = useState<BtSignalFilter>('all');
  const [outFilter, setOutFilter] = useState<BtOutcomeFilter>('all');
  const [decQuery, setDecQuery] = useState('');
  const [decSort, setDecSort] = useState<SortState<BtSortKey>>({ key: 'date', dir: 'desc' });

  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const hData = bt.horizons?.[horizon];

  const filteredDecisions = useMemo(() => {
    const raw = hData?.decisions || [];
    const q = decQuery.trim().toLowerCase();
    const list = raw.filter((dec) => {
      if (sigFilter !== 'all' && dec.signal !== sigFilter) return false;
      if (outFilter === 'correct' && dec.outcome !== 'correct') return false;
      if (outFilter === 'wrong' && (dec.signal === 'HOLD' || dec.outcome === 'correct')) return false;
      if (q && !`${dec.date} ${dec.filed_used || ''} ${dec.signal}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const getters: Record<BtSortKey, (d: NonNullable<typeof hData>['decisions'][0]) => string | number | null | undefined> = {
      date: (d) => d.date,
      filed_used: (d) => d.filed_used,
      signal: (d) => d.signal,
      sell_score: (d) => d.sell_score,
      close: (d) => d.close,
      forward_ret_pct: (d) => d.forward_ret_pct,
      outcome: (d) => (d.signal === 'HOLD' ? null : d.outcome),
    };
    return sortRows(list, getters[decSort.key], decSort.dir);
  }, [hData?.decisions, sigFilter, outFilter, decQuery, decSort]);

  const equityOption = useMemo<echarts.EChartsOption>(() => {
    const curve = hData?.equity_curve || [];
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 20, top: 38, bottom: 32 },
      xAxis: {
        type: 'category',
        data: curve.map((c) => c.date),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: 'value',
        scale: true,
        axisLabel: { color: textColor, fontSize: 10, formatter: '${value}' },
        splitLine: { lineStyle: { color: gridColor } },
      },
      series: [
        {
          name: 'Fulcrum Disciplined (35% on SELL)',
          type: 'line',
          data: curve.map((c) => c.strategy_idx),
          showSymbol: false,
          lineStyle: { width: 2.3, color: '#10b981' },
        },
        {
          name: 'Buy & Hold (100% Invested)',
          type: 'line',
          data: curve.map((c) => c.bh_idx),
          showSymbol: false,
          lineStyle: { width: 1.8, color: dark ? '#e0b973' : '#1e293b', type: 'dashed' },
        },
      ],
    };
  }, [hData, dark, textColor, gridColor]);

  const signalBarOption = useMemo<echarts.EChartsOption>(() => {
    const bars = [
      { label: 'BUY_ZONE', val: hData?.buy_avg_forward_ret_pct ?? 0, n: hData?.buy_signals ?? 0, color: '#10b981' },
      { label: 'HOLD', val: hData?.hold_avg_forward_ret_pct ?? 0, n: hData?.hold_signals ?? 0, color: '#64748b' },
      { label: 'SELL_REVIEW', val: hData?.sell_avg_forward_ret_pct ?? 0, n: hData?.sell_signals ?? 0, color: '#e11d48' },
    ];
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const p = (Array.isArray(params) ? params[0] : params) as { dataIndex: number };
          const b = bars[p.dataIndex];
          return `<b>${b.label}</b> (${b.n} signals)<br/>Avg ${horizon}-session forward return: <b>${fmtPct(b.val)}</b>`;
        },
      },
      grid: { left: 48, right: 20, top: 24, bottom: 32 },
      xAxis: {
        type: 'category',
        data: bars.map((b) => `${b.label} (n=${b.n})`),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridColor } },
      },
      series: [
        {
          type: 'bar',
          barMaxWidth: 56,
          data: bars.map((b) => ({
            value: b.val,
            itemStyle: { color: b.color, borderRadius: b.val >= 0 ? [6, 6, 0, 0] : [0, 0, 6, 6] },
          })),
          label: {
            show: true,
            position: 'top',
            formatter: (p: { value?: unknown }) => (typeof p.value === 'number' ? `${p.value > 0 ? '+' : ''}${p.value.toFixed(1)}%` : ''),
            color: textColor,
            fontSize: 11,
            fontFamily: 'JetBrains Mono',
          },
        },
      ],
    };
  }, [hData, horizon, textColor, gridColor]);

  if (!bt.available || !hData) {
    return (
      <div className="card-surface p-6 text-sm text-[var(--ink-muted)]">
        {bt.reason || 'Historical point-in-time backtest unavailable for this ticker.'}
      </div>
    );
  }

  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold">
            Point-in-Time Historical Accuracy Audit (Zero Look-Ahead Bias)
          </span>
          <h2 className="font-serif-display text-3xl text-[var(--ink-primary)] mt-0.5">
            Would Following Fulcrum Have Helped?
            <InfoTip id="backtest_pit" symbol={data.symbol} />
          </h2>
        </div>

        <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-xs">
          {([
            ['20', '20 Sessions (~1M)'],
            ['60', '60 Sessions (~3M)'],
            ['120', '120 Sessions (~6M)'],
          ] as const).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setHorizon(k)}
              className={`px-3 py-1 rounded-md cursor-pointer transition ${
                horizon === k ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* Headline verdict cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="card-surface p-4 border-l-4 border-l-rose-500">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold inline-flex items-center">
            Sell-Signal Accuracy
            <InfoTip id="backtest_sell_hit" symbol={data.symbol} />
          </div>
          <div className="font-mono-num text-2xl font-bold text-[var(--ink-primary)] mt-1">
            {hData.sell_avoided_losses} / {hData.sell_signals} helped
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
            Hit rate: <strong>{hData.sell_hit_rate_pct !== null ? `${hData.sell_hit_rate_pct}%` : '—'}</strong> · Mean sale advantage:{' '}
            <strong className={clsTone(hData.mean_sale_advantage_pct)}>{fmtPct(hData.mean_sale_advantage_pct)}</strong>
          </div>
        </div>

        <div className="card-surface p-4 border-l-4 border-l-emerald-500">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold inline-flex items-center">
            Buy-Zone Accuracy
            <InfoTip id="backtest_buy_accuracy" symbol={data.symbol} />
          </div>
          <div className="font-mono-num text-2xl font-bold text-[var(--ink-primary)] mt-1">
            {hData.buy_positive} / {hData.buy_signals} positive
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">
            Hit rate: <strong>{hData.buy_hit_rate_pct !== null ? `${hData.buy_hit_rate_pct}%` : '—'}</strong> · Avg forward:{' '}
            <strong className={clsTone(hData.buy_avg_forward_ret_pct)}>{fmtPct(hData.buy_avg_forward_ret_pct)}</strong>
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold inline-flex items-center">
            Disciplined vs Buy &amp; Hold
            <InfoTip id="backtest_vs_bh" symbol={data.symbol} />
          </div>
          <div className="font-mono-num text-xl font-bold text-[var(--ink-primary)] mt-1">
            {fmtPct(hData.strategy_stats.total_ret_pct)} vs {fmtPct(hData.buy_and_hold_stats.total_ret_pct)}
          </div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 font-mono-num">
            Max DD: {hData.strategy_stats.max_dd_pct}% vs {hData.buy_and_hold_stats.max_dd_pct}%
          </div>
        </div>

        <div className="card-surface p-4">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold inline-flex items-center">
            Calibration Verdict
            <InfoTip id="backtest_calibration" symbol={data.symbol} />
          </div>
          <div className="text-base font-semibold text-[var(--accent-gold)] mt-1">{hData.verdict}</div>
          <div className="text-[11px] text-[var(--ink-muted)] mt-0.5 font-mono-num">
            Sharpe: {hData.strategy_stats.sharpe ?? '—'} vs {hData.buy_and_hold_stats.sharpe ?? '—'} B&amp;H · {bt.pit_filings_count} SEC filings
          </div>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-5 sm:p-6">
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            Compounded Equity Curve ($100 Start)
            <InfoTip id="backtest_equity_curve" symbol={data.symbol} />
          </h3>
          <p className="text-xs text-[var(--ink-muted)] mb-2">
            Rebalanced every 20 trading sessions using only SEC filings filed before each date
          </p>
          <EChartBox option={equityOption} height={280} />
        </div>
        <div className="lg:col-span-5 card-surface p-5 sm:p-6">
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            Avg Forward Return by Signal
            <InfoTip id="backtest_signal_bar" symbol={data.symbol} />
          </h3>
          <p className="text-xs text-[var(--ink-muted)] mb-2">
            Good calibration shows BUY_ZONE &gt; HOLD &gt; SELL_REVIEW
          </p>
          <EChartBox option={signalBarOption} height={280} />
        </div>
      </div>

      {/* Caveats */}
      <div className="subtle-surface p-3.5 text-xs text-[var(--ink-muted)] flex gap-2">
        <Info className="w-4 h-4 shrink-0 mt-0.5 text-[var(--accent-gold)]" />
        <span>{bt.methodology}</span>
      </div>

      {/* Audit Log */}
      <div className="card-surface p-5 sm:p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              Inspectable Point-in-Time Decisions ({filteredDecisions.length} of {hData.decisions.length})
              <InfoTip id="backtest_decisions_table" symbol={data.symbol} />
            </h3>
          </div>
          <TableSearchInput value={decQuery} onChange={setDecQuery} placeholder="Filter date (e.g. 2025)…" className="w-48" />
        </div>
        <div className="flex items-center flex-wrap gap-2">
          <FilterPills
            options={[
              { key: 'all', label: 'All Signals', count: hData.decisions.length },
              { key: 'SELL_REVIEW', label: 'SELL_REVIEW', count: hData.decisions.filter((d) => d.signal === 'SELL_REVIEW').length, tone: 'rose' },
              { key: 'BUY_ZONE', label: 'BUY_ZONE', count: hData.decisions.filter((d) => d.signal === 'BUY_ZONE').length, tone: 'emerald' },
              { key: 'HOLD', label: 'HOLD', count: hData.decisions.filter((d) => d.signal === 'HOLD').length },
            ]}
            value={sigFilter}
            onChange={setSigFilter}
          />
          <FilterPills
            options={[
              { key: 'all', label: 'All Outcomes' },
              { key: 'correct', label: '✓ Helped', tone: 'emerald' },
              { key: 'wrong', label: '✗ Missed', tone: 'rose' },
            ]}
            value={outFilter}
            onChange={setOutFilter}
          />
        </div>
        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-xs">
            <thead className="sticky top-0 bg-[var(--bg-card)]">
              <tr className="text-[10px] text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                <SortableTh label="Decision Date" sortKey="date" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'desc'))} className="py-2 pr-2" />
                <SortableTh label="SEC Filed Used" sortKey="filed_used" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'desc'))} className="py-2 px-2" />
                <SortableTh label="Signal" sortKey="signal" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'asc'))} align="center" className="py-2 px-2" />
                <SortableTh label="B / S Score" sortKey="sell_score" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                <SortableTh label="Price" sortKey="close" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                <SortableTh label={`${horizon}D Fwd Ret`} sortKey="forward_ret_pct" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                <SortableTh label="Outcome" sortKey="outcome" sort={decSort} onToggle={(k) => setDecSort((p) => toggleSort(p, k, 'asc'))} align="center" className="py-2 pl-2" />
              </tr>
            </thead>
            <tbody>
              {filteredDecisions.length === 0 ? (
                <tr><td colSpan={7} className="py-6 text-center text-[var(--ink-muted)]">No backtest decisions match your filters.</td></tr>
              ) : (
                filteredDecisions.map((dec) => (
                <tr key={dec.date} className="border-b last:border-b-0 border-[var(--border-subtle)]">
                  <td className="py-2 pr-2 font-mono-num text-[var(--ink-primary)]">{dec.date}</td>
                  <td className="py-2 px-2 font-mono-num text-[var(--ink-muted)]">{dec.filed_used || '—'}</td>
                  <td className="py-2 px-2 text-center">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                        dec.signal === 'SELL_REVIEW'
                          ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                          : dec.signal === 'BUY_ZONE'
                            ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                            : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                      }`}
                    >
                      {dec.signal}
                    </span>
                  </td>
                  <td className="py-2 px-2 text-right font-mono-num text-[var(--ink-muted)]">
                    {dec.buy_score} / {dec.sell_score}
                  </td>
                  <td className="py-2 px-2 text-right font-mono-num text-[var(--ink-primary)]">{fmtPrice(dec.close)}</td>
                  <td className={`py-2 px-2 text-right font-mono-num font-semibold ${clsTone(dec.forward_ret_pct)}`}>
                    {fmtPct(dec.forward_ret_pct)}
                  </td>
                  <td className="py-2 pl-2 text-center">
                    {dec.signal === 'HOLD' ? (
                      <span className="text-[var(--ink-muted)]">—</span>
                    ) : dec.outcome === 'correct' ? (
                      <span className="text-emerald-600 dark:text-emerald-400 font-semibold">✓ Helped</span>
                    ) : (
                      <span className="text-rose-500 font-semibold">✗ Missed</span>
                    )}
                  </td>
                </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
};
