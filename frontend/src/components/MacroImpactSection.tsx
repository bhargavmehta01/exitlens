import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import { Activity, Droplets, Sparkles } from 'lucide-react';
import type { AnalysisResponse, RegimeRow } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { FilterPills, SortableTh, sortRows, TableSearchInput, toggleSort, type SortState } from './TableControls';
import { clsTone, fmtPct } from '../utils/format';

type RegimeSortKey = 'regime' | 'months' | 'median_monthly_pct' | 'vs_spx_median_pct' | 'geom_ann_return_pct' | 'win_rate_pct';
type RegimeFilterKey = 'all' | 'reliable' | 'positive' | 'beat_spx';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
  onAskMetric?: (id: string) => void;
}

export const MacroImpactSection: React.FC<Props> = ({ data, dark, onAskMetric }) => {
  const [regimeTab, setRegimeTab] = useState<'rate' | 'cpi' | 'vix'>('rate');
  const [liqChartMode, setLiqChartMode] = useState<'net_spx' | 'components'>('net_spx');
  const [regimeFilter, setRegimeFilter] = useState<RegimeFilterKey>('all');
  const [regimeQuery, setRegimeQuery] = useState('');
  const [regimeSort, setRegimeSort] = useState<SortState<RegimeSortKey>>({ key: 'months', dir: 'desc' });
  const ma = data.macro_analysis;
  const liq = data.liquidity;

  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const activeRegimes: RegimeRow[] = useMemo(() => {
    if (!ma.available) return [];
    if (regimeTab === 'rate') return ma.rate_regimes || [];
    if (regimeTab === 'cpi') return ma.cpi_regimes || [];
    return ma.vix_regimes || [];
  }, [ma, regimeTab]);

  const filteredRegimes = useMemo(() => {
    const q = regimeQuery.trim().toLowerCase();
    const list = activeRegimes.filter((r) => {
      if (regimeFilter === 'reliable' && r.months < 5) return false;
      if (regimeFilter === 'positive' && !((r.median_monthly_pct ?? -1) > 0)) return false;
      if (regimeFilter === 'beat_spx' && !((r.vs_spx_median_pct ?? -1) > 0)) return false;
      if (q && !r.regime.toLowerCase().includes(q)) return false;
      return true;
    });
    const getters: Record<RegimeSortKey, (r: RegimeRow) => string | number | null | undefined> = {
      regime: (r) => r.regime,
      months: (r) => r.months,
      median_monthly_pct: (r) => r.median_monthly_pct,
      vs_spx_median_pct: (r) => r.vs_spx_median_pct,
      geom_ann_return_pct: (r) => r.geom_ann_return_pct,
      win_rate_pct: (r) => r.win_rate_pct,
    };
    return sortRows(list, getters[regimeSort.key], regimeSort.dir);
  }, [activeRegimes, regimeFilter, regimeQuery, regimeSort]);

  const liquidityChartOption = useMemo<echarts.EChartsOption>(() => {
    const ws = liq?.weekly_series || [];
    const dates = ws.map((w) => w.date);
    if (liqChartMode === 'components') {
      return {
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis', backgroundColor: dark ? '#0f172a' : '#fff', textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 } },
        legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
        grid: { left: 54, right: 48, top: 36, bottom: 32 },
        xAxis: { type: 'category', data: dates, axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
        yAxis: [
          { type: 'value', scale: true, axisLabel: { color: textColor, fontSize: 10, formatter: '${value}T' }, splitLine: { lineStyle: { color: gridColor } } },
          { type: 'value', scale: true, axisLabel: { color: textColor, fontSize: 10, formatter: '${value}B' }, splitLine: { show: false } },
        ],
        series: [
          { name: 'Fed SOMA ($T)', type: 'line', data: ws.map((w) => w.soma_t), showSymbol: false, lineStyle: { width: 2.2, color: '#38bdf8' } },
          { name: 'Treasury TGA ($B)', type: 'line', yAxisIndex: 1, data: ws.map((w) => w.tga_b), showSymbol: false, lineStyle: { width: 1.8, color: '#f97316' } },
          { name: 'NYFed ON RRP ($B)', type: 'line', yAxisIndex: 1, data: ws.map((w) => w.rrp_b), showSymbol: false, lineStyle: { width: 1.8, color: '#a855f7' } },
        ],
      };
    }
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', backgroundColor: dark ? '#0f172a' : '#fff', textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 54, top: 36, bottom: 32 },
      xAxis: { type: 'category', data: dates, axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: [
        { type: 'value', scale: true, axisLabel: { color: '#10b981', fontSize: 10, formatter: '${value}T' }, splitLine: { lineStyle: { color: gridColor } } },
        { type: 'value', scale: true, axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => v.toLocaleString() }, splitLine: { show: false } },
      ],
      series: [
        { name: 'US Net Liquidity ($T)', type: 'line', data: ws.map((w) => w.net_liq_t), showSymbol: false, lineStyle: { width: 2.2, color: '#10b981' }, areaStyle: { color: 'rgba(16,185,129,0.08)' } },
        { name: 'S&P 500', type: 'line', yAxisIndex: 1, data: ws.map((w) => w.spx), showSymbol: false, lineStyle: { width: 1.8, color: '#c69749' } },
      ],
    };
  }, [liq?.weekly_series, liqChartMode, dark, textColor, gridColor]);

  const regimeChartOption = useMemo<echarts.EChartsOption>(() => {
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
          const row = activeRegimes[p.dataIndex];
          if (!row) return '';
          return `<div><b>${row.regime}</b> (${row.months} mo)<br/>Median Month: <b>${fmtPct(row.median_monthly_pct)}</b><br/>vs. S&amp;P 500 (med): <b>${fmtPct(row.vs_spx_median_pct)}</b><br/>Geom. Ann.: ${fmtPct(row.geom_ann_return_pct)} · Win Rate: ${row.win_rate_pct ?? '—'}%</div>`;
        },
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 48, right: 20, top: 34, bottom: 42 },
      xAxis: {
        type: 'category',
        data: activeRegimes.map((r) => r.regime),
        axisLabel: { color: textColor, fontSize: 10, interval: 0 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridColor } },
      },
      series: [
        {
          name: 'Median Monthly %',
          type: 'bar',
          barMaxWidth: 38,
          data: activeRegimes.map((r) => ({
            value: r.median_monthly_pct ?? 0,
            itemStyle: {
              color: (r.median_monthly_pct ?? 0) >= 0 ? '#10b981' : '#e11d48',
              borderRadius: (r.median_monthly_pct ?? 0) >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5],
            },
          })),
          label: {
            show: true,
            position: 'top',
            formatter: (p: { value?: unknown }) => (typeof p.value === 'number' ? `${p.value > 0 ? '+' : ''}${p.value.toFixed(1)}%` : ''),
            color: textColor,
            fontSize: 10,
            fontFamily: 'JetBrains Mono',
          },
        },
        {
          name: 'vs. S&P 500 (pp)',
          type: 'bar',
          barMaxWidth: 38,
          data: activeRegimes.map((r) => ({
            value: r.vs_spx_median_pct ?? 0,
            itemStyle: {
              color: '#c69749',
              opacity: 0.85,
              borderRadius: (r.vs_spx_median_pct ?? 0) >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5],
            },
          })),
        },
      ],
    };
  }, [activeRegimes, dark, textColor, gridColor]);

  const rollCorrOption = useMemo<echarts.EChartsOption>(() => {
    const rc = ma.rolling_corr_10y || [];
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      },
      grid: { left: 46, right: 20, top: 22, bottom: 30 },
      xAxis: {
        type: 'category',
        data: rc.map((x) => x.month),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: 'value',
        min: -1,
        max: 1,
        axisLabel: { color: textColor, fontSize: 10 },
        splitLine: { lineStyle: { color: gridColor } },
      },
      series: [
        {
          name: '6M Rolling Corr vs Δ10Y Yield',
          type: 'line',
          data: rc.map((x) => x.corr_10y),
          showSymbol: false,
          lineStyle: { width: 2, color: '#6366f1' },
          areaStyle: { color: 'rgba(99,102,241,0.15)' },
          markLine: {
            symbol: 'none',
            silent: true,
            data: [{ yAxis: 0, lineStyle: { color: textColor, type: 'dashed', opacity: 0.6 } }],
          },
        },
      ],
    };
  }, [ma.rolling_corr_10y, dark, textColor, gridColor]);

  if (!ma.available || !ma.snapshot || !ma.ols) {
    return null;
  }

  const snap = ma.snapshot;
  const ols = ma.ols;

  return (
    <section className="space-y-5">
      <div>
        <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold">
          02 · Macro, Rates &amp; Inflation Sensitivity
        </span>
        <h2 className="font-serif-display text-3xl sm:text-4xl text-[var(--ink-primary)] mt-0.5">
          How Fed Rates, 10Y Yields &amp; CPI Move {data.symbol}
        </h2>
      </div>

      {/* Live Macro Backdrop strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <MacroTile label="Fed Funds (EFFR)" tip="macro_effr" symbol={data.symbol} value={snap.effr !== null ? `${snap.effr.toFixed(2)}%` : '—'} sub={snap.rate_regime} />
        <MacroTile label="10Y Treasury" tip="macro_us10y" symbol={data.symbol} value={snap.us10y !== null ? `${snap.us10y.toFixed(2)}%` : '—'} sub={snap.us10y_3m_chg !== null ? `3M: ${snap.us10y_3m_chg > 0 ? '+' : ''}${snap.us10y_3m_chg.toFixed(2)}pp` : undefined} />
        <MacroTile label="Headline CPI YoY" tip="macro_cpi_yoy" symbol={data.symbol} value={snap.cpi_yoy !== null ? `${snap.cpi_yoy.toFixed(2)}%` : '—'} sub={snap.cpi_regime} />
        <MacroTile label="Core CPI YoY" tip="macro_core_cpi" symbol={data.symbol} value={snap.core_cpi_yoy !== null ? `${snap.core_cpi_yoy.toFixed(2)}%` : '—'} />
        <MacroTile label="VIX Volatility" tip="vix_vol" symbol={data.symbol} value={snap.vix !== null ? snap.vix.toFixed(1) : '—'} sub={snap.vix_regime} />
        <MacroTile label="10Y–3M Curve" tip="yield_curve" symbol={data.symbol} value={snap.yield_curve_10y_3m !== null ? `${snap.yield_curve_10y_3m > 0 ? '+' : ''}${snap.yield_curve_10y_3m.toFixed(2)}%` : '—'} sub={snap.yield_curve_10y_3m !== null && snap.yield_curve_10y_3m < 0 ? 'Inverted' : 'Positive slope'} />
      </div>

      {/* OLS Beta Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <BetaCard
          title="Market Beta (S&P 500)"
          tip="market_beta"
          symbol={data.symbol}
          value={ols.beta_spx !== null ? `${ols.beta_spx.toFixed(2)}x` : '—'}
          desc={`Model R² = ${ols.r_squared ?? '—'} across ${ols.n_months} monthly observations.`}
        />
        <BetaCard
          title="10Y Yield Beta (+100 bps)"
          tip="ols_beta_10y"
          symbol={data.symbol}
          value={ols.beta_10y_per_100bps !== null ? `${ols.beta_10y_per_100bps > 0 ? '+' : ''}${ols.beta_10y_per_100bps.toFixed(1)}%` : '—'}
          tone={clsTone(ols.beta_10y_per_100bps)}
          desc={`Market-adjusted monthly move per +1.0% jump in 10Y yield (p=${ols.p_10y ?? '—'}).`}
        />
        <BetaCard
          title="Inflation Beta (+1 pp CPI)"
          tip="ols_beta_cpi"
          symbol={data.symbol}
          value={ols.beta_cpi_per_1pp !== null ? `${ols.beta_cpi_per_1pp > 0 ? '+' : ''}${ols.beta_cpi_per_1pp.toFixed(1)}%` : '—'}
          tone={clsTone(ols.beta_cpi_per_1pp)}
          desc={`Monthly excess move per +1.0 pp jump in CPI YoY (p=${ols.p_cpi ?? '—'}).`}
        />
        <BetaCard
          title="Raw Corr. vs EFFR / CPI"
          tip="raw_macro_corr"
          symbol={data.symbol}
          value={`${ma.correlations?.d_effr?.toFixed(2) ?? '—'} / ${ma.correlations?.d_cpi?.toFixed(2) ?? '—'}`}
          desc={`Corr. vs VIX: ${ma.correlations?.vix?.toFixed(2) ?? '—'} · vs S&P 500: ${ma.correlations?.spx?.toFixed(2) ?? '—'}`}
        />
      </div>

      {/* Charts: Regime Matrix & Rolling Correlation */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-5 sm:p-6">
          <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
            <div>
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Performance by Macro Regime
                <InfoTip id="effr_regime" symbol={data.symbol} />
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                Median monthly returns &amp; S&amp;P 500 excess {ma.date_range ? `· ${ma.date_range}` : ''}
              </p>
            </div>
            <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-xs">
              {([
                ['rate', 'Rate Regime'],
                ['cpi', 'CPI Regime'],
                ['vix', 'VIX Regime'],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setRegimeTab(k)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${
                    regimeTab === k ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <EChartBox option={regimeChartOption} height={260} />

          <div className="mt-3 space-y-2 overflow-x-auto">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <FilterPills
                options={[
                  { key: 'all', label: 'All' },
                  { key: 'reliable', label: '≥5 mo' },
                  { key: 'positive', label: 'Positive Mo', tone: 'emerald' },
                  { key: 'beat_spx', label: 'Beat S&P', tone: 'amber' },
                ]}
                value={regimeFilter}
                onChange={setRegimeFilter}
              />
              <TableSearchInput value={regimeQuery} onChange={setRegimeQuery} placeholder="Filter regime…" className="w-40" />
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[10px] text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                  <SortableTh label="Regime" sortKey="regime" sort={regimeSort} onToggle={(k) => setRegimeSort((p) => toggleSort(p, k, 'asc'))} className="py-2 pr-2" />
                  <SortableTh label="Months" sortKey="months" sort={regimeSort} onToggle={(k) => setRegimeSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                  <SortableTh label="Median Mo" sortKey="median_monthly_pct" sort={regimeSort} onToggle={(k) => setRegimeSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                  <SortableTh label="vs. S&P 500" sortKey="vs_spx_median_pct" sort={regimeSort} onToggle={(k) => setRegimeSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                  <SortableTh label="Geom. Ann." sortKey="geom_ann_return_pct" sort={regimeSort} onToggle={(k) => setRegimeSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                  <SortableTh label="Win Rate" sortKey="win_rate_pct" sort={regimeSort} onToggle={(k) => setRegimeSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 pl-2" />
                </tr>
              </thead>
              <tbody>
                {filteredRegimes.map((r) => (
                  <tr key={r.regime} className="border-b last:border-b-0 border-[var(--border-subtle)]">
                    <td className="py-2 pr-2 font-medium text-[var(--ink-primary)]">{r.regime}</td>
                    <td className="py-2 px-2 text-right font-mono-num text-[var(--ink-muted)]">{r.months}</td>
                    <td className={`py-2 px-2 text-right font-mono-num font-semibold ${clsTone(r.median_monthly_pct)}`}>{fmtPct(r.median_monthly_pct)}</td>
                    <td className={`py-2 px-2 text-right font-mono-num ${clsTone(r.vs_spx_median_pct)}`}>{fmtPct(r.vs_spx_median_pct)}</td>
                    <td className={`py-2 px-2 text-right font-mono-num ${clsTone(r.geom_ann_return_pct)}`}>{fmtPct(r.geom_ann_return_pct)}</td>
                    <td className="py-2 pl-2 text-right font-mono-num text-[var(--ink-primary)]">{r.win_rate_pct !== null ? `${r.win_rate_pct.toFixed(0)}%` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {ma.methodology_note && (
              <p className="text-[10px] text-[var(--ink-muted)] mt-2.5 leading-relaxed">{ma.methodology_note}</p>
            )}
          </div>
        </div>

        <div className="lg:col-span-5 flex flex-col gap-5">
          <div className="card-surface p-5 sm:p-6">
            <div className="flex items-center gap-2 mb-1">
              <Activity className="w-4 h-4 text-indigo-500" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                6M Rolling Rate Correlation
                <InfoTip id="rolling_corr_10y" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>
            <p className="text-xs text-[var(--ink-muted)] mb-2">
              Below 0 = stock drops when 10Y yields jump · Above 0 = benefits from rising yields
            </p>
            <EChartBox option={rollCorrOption} height={220} />
          </div>

          <div className="card-surface p-5 sm:p-6 flex-1">
            <div className="flex items-center gap-2 mb-3">
              <Sparkles className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Derived Macro Patterns
                <InfoTip id="derived_macro_patterns" symbol={data.symbol} />
              </h3>
            </div>
            <ul className="space-y-2.5 text-xs leading-relaxed text-[var(--ink-muted)]">
              {(ma.derived_patterns || []).map((pat, i) => (
                <li key={i} className="flex gap-2">
                  <span className="text-[var(--accent-gold)] font-bold mt-0.5">•</span>
                  <span>{pat}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>

      {/* US Net Liquidity & Collateral Stress (Howell Framework — Free Public Data) */}
      {liq && liq.available && liq.snapshot && (
        <div className="card-surface p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <Droplets className="w-4 h-4 text-sky-500" />
                <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
                  US Net Liquidity &amp; Collateral Stress
                  <InfoTip id="us_net_liquidity" symbol={data.symbol} onAsk={onAskMetric} />
                </h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                Free public proxy (~80% of Howell&apos;s liquidity framework): Fed SOMA − Treasury TGA − NYFed ON RRP, plus ^MOVE, SOFR &amp; DXY · as of {liq.snapshot.as_of_date}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap font-mono-num text-xs">
              <span
                className={`px-3 py-1 rounded-full font-bold border ${
                  (liq.score_100 ?? 50) >= 65
                    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                    : (liq.score_100 ?? 50) >= 45
                      ? 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/35'
                      : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35'
                }`}
              >
                {liq.score_100}/100 · {liq.cycle_phase}
              </span>
            </div>
          </div>

          <div className="subtle-surface px-4 py-2.5 text-xs flex items-center justify-between flex-wrap gap-2">
            <div>
              <strong className="text-[var(--ink-primary)]">Suggested Posture:</strong>{' '}
              <span className="text-[var(--ink-muted)]">{liq.portfolio_tilt}</span>
            </div>
            <div className="flex items-center gap-2 font-mono-num text-[11px]">
              {liq.snapshot.gld_3m_pct != null && (
                <span className="px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                  GLD 3M: <strong className={clsTone(liq.snapshot.gld_3m_pct)}>{fmtPct(liq.snapshot.gld_3m_pct)}</strong>
                </span>
              )}
              {liq.snapshot.btc_3m_pct != null && (
                <span className="px-2 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                  BTC 3M: <strong className={clsTone(liq.snapshot.btc_3m_pct)}>{fmtPct(liq.snapshot.btc_3m_pct)}</strong>
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <MacroTile
              label="US Net Liquidity"
              tip="liq_net_liquidity"
              symbol={data.symbol}
              value={liq.snapshot.net_liq_t != null ? `$${liq.snapshot.net_liq_t.toFixed(2)}T` : '—'}
              sub={liq.snapshot.chg_13w_b != null ? `13W: ${liq.snapshot.chg_13w_b > 0 ? '+' : ''}$${liq.snapshot.chg_13w_b.toFixed(0)}B` : undefined}
            />
            <MacroTile
              label="Fed SOMA Assets"
              tip="liq_fed_soma"
              symbol={data.symbol}
              value={liq.snapshot.soma_t != null ? `$${liq.snapshot.soma_t.toFixed(2)}T` : '—'}
              sub="NYFed weekly"
            />
            <MacroTile
              label="Treasury TGA"
              tip="liq_treasury_tga"
              symbol={data.symbol}
              value={liq.snapshot.tga_b != null ? `$${liq.snapshot.tga_b.toFixed(0)}B` : '—'}
              sub="Cash drain (-)"
            />
            <MacroTile
              label="NYFed ON RRP"
              tip="liq_on_rrp"
              symbol={data.symbol}
              value={liq.snapshot.rrp_b != null ? `$${liq.snapshot.rrp_b.toFixed(1)}B` : '—'}
              sub="Reverse Repo (-)"
            />
            <div className="card-surface px-4 py-3">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                ^MOVE Collateral
                <InfoTip id="move_collateral" symbol={data.symbol} onAsk={onAskMetric} />
              </div>
              <div className="font-mono-num text-xl font-semibold text-[var(--ink-primary)] mt-0.5">
                {liq.snapshot.move != null ? liq.snapshot.move.toFixed(1) : '—'}
              </div>
              <div className="text-[10px] text-[var(--ink-muted)] truncate">
                {liq.snapshot.move_3m_pct != null ? `3M: ${fmtPct(liq.snapshot.move_3m_pct)}` : 'Treasury vol'}
              </div>
            </div>
            <MacroTile
              label="SOFR−EFFR / DXY"
              tip="liq_sofr_dxy"
              symbol={data.symbol}
              value={liq.snapshot.sofr_effr_spread_bps != null ? `${liq.snapshot.sofr_effr_spread_bps > 0 ? '+' : ''}${liq.snapshot.sofr_effr_spread_bps.toFixed(0)} bps` : '—'}
              sub={`DXY: ${liq.snapshot.dxy ?? '—'} (${liq.snapshot.dxy_3m_pct != null ? fmtPct(liq.snapshot.dxy_3m_pct) : '—'})`}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-8 space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="text-xs font-semibold text-[var(--ink-primary)]">5-Year Liquidity Cycle Tracker</div>
                <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-[11px]">
                  <button
                    type="button"
                    onClick={() => setLiqChartMode('net_spx')}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${liqChartMode === 'net_spx' ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'}`}
                  >
                    Net Liq vs S&amp;P 500
                  </button>
                  <button
                    type="button"
                    onClick={() => setLiqChartMode('components')}
                    className={`px-2.5 py-1 rounded-md cursor-pointer ${liqChartMode === 'components' ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'}`}
                  >
                    SOMA / TGA / RRP
                  </button>
                </div>
              </div>
              <EChartBox option={liquidityChartOption} height={265} />
            </div>

            <div className="lg:col-span-4 space-y-2.5">
              <div className="text-xs font-semibold text-[var(--ink-primary)]">Liquidity Pillar Breakdown</div>
              <div className="space-y-1.5">
                {liq.components.map((c) => (
                  <div key={c.name} className="subtle-surface px-3 py-2 text-xs">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-[var(--ink-primary)]">{c.name}</span>
                      <span className={`font-mono-num text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        c.status === 'Bullish' || c.status === 'Constructive'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : c.status === 'Headwind' || c.status === 'Caution'
                            ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                            : 'bg-[var(--bg-card)] text-[var(--ink-muted)]'
                      }`}>
                        {c.value} · {c.status}
                      </span>
                    </div>
                    <div className="text-[10px] text-[var(--ink-muted)] mt-0.5">{c.note}</div>
                  </div>
                ))}
              </div>
              {liq.stock_sensitivity?.available && (
                <div className="rounded-xl border border-sky-500/30 bg-sky-500/8 px-3 py-2.5 text-xs">
                  <div className="font-semibold text-[var(--ink-primary)]">{data.symbol}: {liq.stock_sensitivity.label}</div>
                  <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">{liq.stock_sensitivity.summary}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
};

const MacroTile: React.FC<{ label: string; value: string; sub?: string; tip?: string; symbol?: string }> = ({ label, value, sub, tip, symbol }) => (
  <div className="card-surface px-4 py-3">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
      {label}
      {tip && <InfoTip id={tip} symbol={symbol} />}
    </div>
    <div className="font-mono-num text-xl font-semibold text-[var(--ink-primary)] mt-0.5">{value}</div>
    {sub && <div className="text-[10px] text-[var(--ink-muted)] truncate">{sub}</div>}
  </div>
);

const BetaCard: React.FC<{ title: string; value: string; desc: string; tone?: string; tip?: string; symbol?: string }> = ({ title, value, desc, tone, tip, symbol }) => (
  <div className="card-surface p-4 flex flex-col gap-1">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold inline-flex items-center">
      {title}
      {tip && <InfoTip id={tip} symbol={symbol} />}
    </div>
    <div className={`font-mono-num text-2xl font-bold ${tone || 'text-[var(--ink-primary)]'}`}>{value}</div>
    <div className="text-[11px] text-[var(--ink-muted)] leading-snug">{desc}</div>
  </div>
);
