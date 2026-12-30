import React, { useMemo } from 'react';
import type * as echarts from 'echarts';
import { CalendarDays, Gauge, ShieldAlert, TrendingUp } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { clsTone, fmtPct, fmtPrice } from '../utils/format';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
  onAskMetric?: (id: string) => void;
}

export const RiskAnalyticsSection: React.FC<Props> = ({ data, dark, onAskMetric }) => {
  const { risk_profile: rp, valuation_bands: vb, seasonality, monte_carlo: mc } = data;
  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const underwaterOption = useMemo<echarts.EChartsOption>(() => ({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: dark ? '#0f172a' : '#ffffff',
      borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
      textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      valueFormatter: (v) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '—'),
    },
    legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
    grid: { left: 48, right: 16, top: 34, bottom: 28 },
    xAxis: {
      type: 'category',
      data: rp.underwater.map((u) => u.date),
      axisLabel: { color: textColor, fontSize: 10 },
      axisLine: { lineStyle: { color: gridColor } },
    },
    yAxis: {
      type: 'value',
      max: 0,
      axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
      splitLine: { lineStyle: { color: gridColor } },
    },
    series: [
      {
        name: `${data.symbol} Drawdown`,
        type: 'line',
        data: rp.underwater.map((u) => u.stock_dd_pct),
        showSymbol: false,
        lineStyle: { width: 1.8, color: '#e11d48' },
        areaStyle: { color: 'rgba(225,29,72,0.18)' },
      },
      {
        name: 'S&P 500 Drawdown',
        type: 'line',
        data: rp.underwater.map((u) => u.spx_dd_pct),
        showSymbol: false,
        lineStyle: { width: 1.5, color: '#64748b', type: 'dashed' },
      },
    ],
  }), [rp.underwater, data.symbol, dark, textColor, gridColor]);

  const valBandsOption = useMemo<echarts.EChartsOption>(() => ({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: dark ? '#0f172a' : '#ffffff',
      borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
      textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      valueFormatter: (v) => (typeof v === 'number' ? `${v.toFixed(1)}x` : '—'),
    },
    grid: { left: 48, right: 20, top: 28, bottom: 28 },
    xAxis: {
      type: 'category',
      data: vb.series.map((s) => s.date),
      axisLabel: { color: textColor, fontSize: 10 },
      axisLine: { lineStyle: { color: gridColor } },
    },
    yAxis: {
      type: 'value',
      scale: true,
      axisLabel: { color: textColor, fontSize: 10, formatter: '{value}x' },
      splitLine: { lineStyle: { color: gridColor } },
    },
    series: [
      {
        name: 'Approx. P/S',
        type: 'line',
        data: vb.series.map((s) => s.ps),
        showSymbol: false,
        lineStyle: { width: 2.2, color: dark ? '#e0b973' : '#1e293b' },
        markLine: {
          symbol: 'none',
          silent: true,
          data: [
            { yAxis: vb.p25, lineStyle: { color: '#10b981', type: 'dashed' }, label: { formatter: `25th: ${vb.p25}x`, color: '#10b981', fontSize: 10 } },
            { yAxis: vb.median, lineStyle: { color: '#64748b', type: 'dashed' }, label: { formatter: `Med: ${vb.median}x`, color: textColor, fontSize: 10 } },
            { yAxis: vb.p75, lineStyle: { color: '#e11d48', type: 'dashed' }, label: { formatter: `75th: ${vb.p75}x`, color: '#e11d48', fontSize: 10 } },
          ] as never,
        },
      },
    ],
  }), [vb, dark, textColor, gridColor]);

  const seasonOption = useMemo<echarts.EChartsOption>(() => ({
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      backgroundColor: dark ? '#0f172a' : '#ffffff',
      borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
      textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
    },
    grid: { left: 46, right: 16, top: 24, bottom: 26 },
    xAxis: {
      type: 'category',
      data: seasonality.map((s) => s.month),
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
        data: seasonality.map((s) => ({
          value: s.avg_return_pct,
          itemStyle: {
            color: s.avg_return_pct >= 0 ? '#10b981' : '#e11d48',
            borderRadius: s.avg_return_pct >= 0 ? [5, 5, 0, 0] : [0, 0, 5, 5],
          },
        })),
        label: {
          show: true,
          position: 'top',
          formatter: (p: { dataIndex: number }) => `${seasonality[p.dataIndex]?.win_rate_pct.toFixed(0)}%`,
          color: textColor,
          fontSize: 9,
          fontFamily: 'JetBrains Mono',
        },
      },
    ],
  }), [seasonality, dark, textColor, gridColor]);

  const mcOption = useMemo<echarts.EChartsOption>(() => {
    const pts = mc?.points || [];
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', backgroundColor: dark ? '#0f172a' : '#fff', textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 }, valueFormatter: (v) => (typeof v === 'number' ? fmtPrice(v) : '—') },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 20, top: 34, bottom: 28 },
      xAxis: { type: 'category', data: pts.map((p) => p.label), axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: { type: 'value', scale: true, axisLabel: { color: textColor, fontSize: 10, formatter: '${value}' }, splitLine: { lineStyle: { color: gridColor } } },
      series: [
        { name: 'p90 (Upside)', type: 'line', data: pts.map((p) => p.p90), showSymbol: false, lineStyle: { width: 1.5, color: '#10b981', type: 'dashed' } },
        { name: 'p75', type: 'line', data: pts.map((p) => p.p75), showSymbol: false, lineStyle: { width: 1, color: '#34d399', opacity: 0.7 } },
        { name: 'p50 (Median)', type: 'line', data: pts.map((p) => p.p50), showSymbol: true, symbolSize: 5, lineStyle: { width: 2.4, color: dark ? '#e0b973' : '#1e293b' } },
        { name: 'p25', type: 'line', data: pts.map((p) => p.p25), showSymbol: false, lineStyle: { width: 1, color: '#fb7185', opacity: 0.7 } },
        {
          name: 'p10 (Downside)',
          type: 'line',
          data: pts.map((p) => p.p10),
          showSymbol: false,
          lineStyle: { width: 1.5, color: '#e11d48', type: 'dashed' },
          markLine: mc?.atr_stop ? { symbol: 'none', silent: true, data: [{ yAxis: mc.atr_stop, lineStyle: { color: '#f97316', type: 'dotted' }, label: { formatter: `ATR Stop $${mc.atr_stop}`, color: '#f97316', fontSize: 10 } }] as never } : undefined,
        },
      ],
    };
  }, [mc, dark, textColor, gridColor]);

  return (
    <section className="space-y-5">
      <div>
        <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold">
          QuantStats Risk Profile &amp; 5Y Valuation Bands
        </span>
        <h2 className="font-serif-display text-3xl text-[var(--ink-primary)] mt-0.5">
          Drawdown Pain, Tail Risk &amp; Historical Multiples
        </h2>
      </div>

      {/* 30-Day Direction Probability (TabPFN v2.5 + Calibrated Multi-Modal Ensemble) */}
      {data.direction_30d?.available && (() => {
        const d30 = data.direction_30d!;
        const pUp = d30.prob_up_30d_pct ?? 50;
        const lo = d30.prob_low_pct ?? Math.max(10, pUp - 10);
        const hi = d30.prob_high_pct ?? Math.min(90, pUp + 10);
        const tier = d30.conviction_tier || 'Coin Flip / No Edge';
        const tierCls = tier.includes('High Bullish')
          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
          : tier.includes('Moderate Bullish')
          ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25'
          : tier.includes('High Bearish')
          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/35'
          : tier.includes('Moderate Bearish')
          ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25'
          : 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/30';
        return (
          <div id="direction-30d" className="card-surface p-5 sm:p-6 space-y-4 border-l-4 border-l-sky-500 scroll-mt-24">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <TrendingUp className="w-4 h-4 text-sky-500" />
                  <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                    30-Day Direction Probability (Up vs. Down)
                    <InfoTip id="direction_30d_tabpfn" symbol={data.symbol} onAsk={onAskMetric} />
                  </h3>
                  {d30.tabpfn_active && (
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-sky-500/15 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                      TabPFN v2.5 Active
                    </span>
                  )}
                </div>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                  {d30.engine_used} · {d30.feature_count} lagged features · 21D purged embargo gap
                </p>
              </div>
              <span className={`px-3 py-1 rounded-full text-xs font-semibold border self-start ${tierCls}`}>
                {tier}
              </span>
            </div>

            {/* Visual Probability Gauge with 90% Interval */}
            <div className="space-y-1.5">
              <div className="flex justify-between text-xs font-mono-num">
                <span className="text-rose-600 dark:text-rose-400 font-semibold">Down 30D: {d30.prob_down_30d_pct}%</span>
                <span className="text-[var(--ink-primary)] font-bold text-sm">
                  P(Up 30D): {pUp}% <span className="text-[11px] font-normal text-[var(--ink-muted)]">(90% CI: {lo}%–{hi}%)</span>
                </span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold">Base Rate: {d30.historical_base_rate_pct}%</span>
              </div>
              <div className="relative h-4 rounded-full bg-rose-500/25 overflow-hidden border border-[var(--border-subtle)]">
                <div className="h-full bg-emerald-500/75 transition-all" style={{ width: `${pUp}%` }} />
                <div className="absolute top-0 bottom-0 bg-white/30 border-x border-white/70" style={{ left: `${lo}%`, width: `${Math.max(2, hi - lo)}%` }} />
                <div className="absolute top-0 bottom-0 w-0.5 bg-slate-900 dark:bg-white" style={{ left: '50%' }} title="50% Coin Flip Line" />
              </div>
              <div className="text-[11px] font-mono-num text-[var(--ink-muted)] flex flex-wrap gap-x-4 gap-y-1">
                <span>Model Base: <strong>{d30.base_prob_up_30d_pct}%</strong></span>
                <span>Catalyst Overlay: <strong className={clsTone(d30.catalyst_delta_pct ?? 0)}>{(d30.catalyst_delta_pct ?? 0) >= 0 ? '+' : ''}{d30.catalyst_delta_pct}%</strong></span>
                {d30.model_breakdown && (
                  <span>
                    Models → {d30.model_breakdown.tabpfn_pct != null ? `TabPFN ${d30.model_breakdown.tabpfn_pct}% · ` : ''}
                    LR {d30.model_breakdown.logreg_pct}% · HGB {d30.model_breakdown.histgb_pct}% · ET {d30.model_breakdown.extratrees_pct}%
                  </span>
                )}
              </div>
            </div>

            {/* Honest Out-of-Sample Calibration Scorecard */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              <div className="subtle-surface p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                  Brier Skill <InfoTip id="brier_skill_score" symbol={data.symbol} onAsk={onAskMetric} />
                </div>
                <div className={`font-mono-num text-base font-bold ${(d30.brier_skill_pct ?? 0) > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                  {(d30.brier_skill_pct ?? 0) > 0 ? '+' : ''}{d30.brier_skill_pct}%
                </div>
                <div className="text-[10px] text-[var(--ink-muted)] font-mono-num">Brier {d30.brier_score} vs {d30.brier_naive}</div>
              </div>
              <div className="subtle-surface p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                  ROC-AUC <InfoTip id="brier_skill_score" symbol={data.symbol} onAsk={onAskMetric} />
                </div>
                <div className="font-mono-num text-base font-bold text-[var(--ink-primary)]">{d30.roc_auc}</div>
                <div className="text-[10px] text-[var(--ink-muted)]">0.50 = random</div>
              </div>
              <div className="subtle-surface p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">OOS Accuracy</div>
                <div className="font-mono-num text-base font-bold text-[var(--ink-primary)]">{d30.oos_accuracy_pct}%</div>
                <div className="text-[10px] text-[var(--ink-muted)] font-mono-num">{d30.cal_samples} OOS days</div>
              </div>
              <div className="subtle-surface p-2.5">
                <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">High-Conf Hit Rate</div>
                <div className="font-mono-num text-base font-bold text-[var(--ink-primary)]">
                  {d30.high_conf_accuracy_pct != null ? `${d30.high_conf_accuracy_pct}%` : '—'}
                </div>
                <div className="text-[10px] text-[var(--ink-muted)] font-mono-num">{d30.high_conf_samples ?? 0} strong signals</div>
              </div>
            </div>

            {/* Drivers & Catalyst Notes */}
            <div className="flex flex-wrap gap-1.5 text-[10px]">
              {(d30.top_drivers || []).map((dr, i) => (
                <span key={i} className={`px-2 py-0.5 rounded-full border font-mono-num ${dr.direction === 'bullish' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/25' : 'bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/25'}`}>
                  {dr.direction === 'bullish' ? '↑' : '↓'} {dr.feature} ({dr.impact_pct > 0 ? '+' : ''}{dr.impact_pct}%)
                </span>
              ))}
              {(d30.catalyst_notes || []).map((cn, i) => (
                <span key={`c-${i}`} className="px-2 py-0.5 rounded-full border bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/25">
                  {cn}
                </span>
              ))}
            </div>
            <p className="text-[10px] text-[var(--ink-muted)]">{d30.caveat}</p>
          </div>
        );
      })()}

      {/* QuantStats Metrics Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <Tile label="Sharpe (5Y)" tip="sharpe" symbol={data.symbol} onAsk={onAskMetric} value={rp.sharpe_5y !== null ? rp.sharpe_5y.toFixed(2) : '—'} sub={`Rf = ${rp.risk_free_rate_pct}%`} />
        <Tile label="Sortino (5Y)" tip="sortino" symbol={data.symbol} onAsk={onAskMetric} value={rp.sortino_5y !== null ? rp.sortino_5y.toFixed(2) : '—'} sub="Downside adjusted" />
        <Tile label="Calmar Ratio" tip="calmar" symbol={data.symbol} onAsk={onAskMetric} value={rp.calmar_5y !== null ? rp.calmar_5y.toFixed(2) : '—'} sub="Return / Max DD" />
        <Tile label="5Y Max Drawdown" tip="max_drawdown" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(rp.max_dd_5y_pct, false)} sub={`Ann. Vol ${rp.ann_volatility_5y_pct ?? '—'}%`} />
        <Tile label="10% Stress (20D)" tip="stress_10pct" symbol={data.symbol} onAsk={onAskMetric} value={rp.stress_downside_20d_pct !== null ? `-${rp.stress_downside_20d_pct.toFixed(1)}%` : '—'} sub={`5D: -${rp.stress_downside_5d_pct ?? '—'}%`} />
        <Tile label="10% Stress (60D)" tip="stress_10pct" symbol={data.symbol} onAsk={onAskMetric} value={rp.stress_downside_60d_pct !== null ? `-${rp.stress_downside_60d_pct.toFixed(1)}%` : '—'} sub="Worst decile" />
      </div>

      {/* Monte Carlo 90-Day Probability Cone */}
      {mc?.available && (
        <div className="card-surface p-5 sm:p-6 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                  90-Day Monte Carlo Probability Cone
                  <InfoTip id="monte_carlo" symbol={data.symbol} onAsk={onAskMetric} />
                </h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)]">
                2,000 fat-tailed (Student-t) paths calibrated to trailing 1Y volatility with conservative drift
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap text-xs font-mono-num">
              <span className="px-2.5 py-1 rounded-full bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
                P(≥+15%): {mc.prob_up_15pct}%
              </span>
              <span className="px-2.5 py-1 rounded-full bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                P(≤−15%): {mc.prob_down_15pct}%
              </span>
              {mc.prob_hit_atr_stop_pct !== null && mc.prob_hit_atr_stop_pct !== undefined && (
                <span className="px-2.5 py-1 rounded-full bg-amber-500/12 text-amber-800 dark:text-amber-200 border border-amber-500/30">
                  P(hit ATR stop): {mc.prob_hit_atr_stop_pct}%
                </span>
              )}
            </div>
          </div>
          <EChartBox option={mcOption} height={270} />
          <div className="text-[11px] font-mono-num text-[var(--ink-muted)]">
            90D range (p10–p90): <strong className="text-[var(--ink-primary)]">{fmtPrice(mc.p10_90d)} – {fmtPrice(mc.p90_90d)}</strong> (median {fmtPrice(mc.p50_90d)})
          </div>
        </div>
      )}

      {/* ML Conformal 60-Day Price Target (TabPFN / vegaml / Prophet inspired) */}
      {data.ml_forecast?.available && (() => {
        const ml = data.ml_forecast!;
        const lo90 = ml.low_90_price ?? ml.low_80_price ?? 0;
        const hi90 = ml.high_90_price ?? ml.high_80_price ?? 1;
        const span = Math.max(0.01, hi90 - lo90);
        const pct = (px?: number | null) => Math.max(0, Math.min(100, (((px ?? lo90) - lo90) / span) * 100));
        return (
          <div className="card-surface p-5 sm:p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <TrendingUp className="w-4 h-4 text-sky-500" />
                  <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                    ML Conformal 60-Day Price Target
                    <InfoTip id="ml_conformal_target" symbol={data.symbol} onAsk={onAskMetric} />
                  </h3>
                </div>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">{ml.model}</p>
              </div>
              <div className="flex items-center gap-2 flex-wrap font-mono-num text-xs">
                <span className={`px-2.5 py-1 rounded-full font-semibold border ${(ml.prob_up_60d_pct ?? 50) >= 55 ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' : (ml.prob_up_60d_pct ?? 50) <= 45 ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30' : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] border-[var(--border-subtle)]'}`}>
                  P(Up 60D): {ml.prob_up_60d_pct}%
                </span>
                <span className="px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-muted)]">
                  OOS Dir Acc: <strong className="text-[var(--ink-primary)]">{ml.cal_directional_acc_pct}%</strong> · MAE: {ml.cal_mae_pct}%
                </span>
              </div>
            </div>

            <div className="subtle-surface p-4 space-y-2.5">
              <div className="flex items-center justify-between text-xs font-mono-num">
                <span className="text-[var(--ink-muted)]">90% low: <strong>{fmtPrice(ml.low_90_price)}</strong></span>
                <span className="text-[var(--ink-primary)]">Median 60D: <strong className="text-sky-600 dark:text-sky-400">{fmtPrice(ml.median_price)}</strong> ({fmtPct(ml.pred_ret_60d_pct)})</span>
                <span className="text-[var(--ink-muted)]">90% high: <strong>{fmtPrice(ml.high_90_price)}</strong></span>
              </div>
              <div className="relative h-4 rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                <div
                  className="absolute top-0 bottom-0 rounded-full bg-sky-500/25 border border-sky-500/40"
                  style={{ left: `${pct(ml.low_80_price)}%`, width: `${Math.max(2, pct(ml.high_80_price) - pct(ml.low_80_price))}%` }}
                  title={`80% Conformal Band: ${fmtPrice(ml.low_80_price)} – ${fmtPrice(ml.high_80_price)}`}
                />
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-sky-500 border-2 border-white dark:border-slate-900 shadow"
                  style={{ left: `${pct(ml.median_price)}%` }}
                  title={`ML Median: ${fmtPrice(ml.median_price)}`}
                />
                <div
                  className="absolute -top-1 -bottom-1 -translate-x-1/2 w-0.5 bg-slate-900 dark:bg-amber-300"
                  style={{ left: `${pct(ml.current_price)}%` }}
                  title={`Current Price: ${fmtPrice(ml.current_price)}`}
                />
                {ml.analyst_target && ml.analyst_target >= lo90 && ml.analyst_target <= hi90 && (
                  <div
                    className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2.5 h-2.5 rotate-45 bg-amber-500 border border-white"
                    style={{ left: `${pct(ml.analyst_target)}%` }}
                    title={`Wall Street Consensus: ${fmtPrice(ml.analyst_target)}`}
                  />
                )}
              </div>
              <div className="flex items-center justify-between text-[10px] font-mono-num text-[var(--ink-muted)] flex-wrap gap-2">
                <span>80% Band: <strong className="text-[var(--ink-primary)]">{fmtPrice(ml.low_80_price)} – {fmtPrice(ml.high_80_price)}</strong></span>
                <span>Line = Today ({fmtPrice(ml.current_price)}) · Circle = ML Median{ml.analyst_target ? ` · Diamond = Analyst Consensus (${fmtPrice(ml.analyst_target)})` : ''}</span>
              </div>
            </div>

            {(ml.top_drivers || []).length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                {ml.top_drivers!.map((drv) => (
                  <div key={drv.feature} className="subtle-surface px-3 py-2">
                    <div className="text-[10px] text-[var(--ink-muted)] truncate">{drv.feature}</div>
                    <div className={`font-mono-num font-semibold mt-0.5 ${drv.direction === 'bullish' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {drv.impact_pct >= 0 ? '+' : ''}{drv.impact_pct.toFixed(2)}%
                    </div>
                  </div>
                ))}
              </div>
            )}
            <p className="text-[10px] text-[var(--ink-muted)]">{ml.caveat}</p>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="card-surface p-5 sm:p-6">
          <div className="flex items-center gap-2 mb-1">
            <ShieldAlert className="w-4 h-4 text-rose-500" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              Underwater Drawdown vs S&amp;P 500
              <InfoTip id="underwater_dd" symbol={data.symbol} onAsk={onAskMetric} />
            </h3>
          </div>
          <p className="text-xs text-[var(--ink-muted)] mb-2">
            Shows how deep and long investors spent underwater relative to the broad market
          </p>
          <EChartBox option={underwaterOption} height={260} />
        </div>

        <div className="card-surface p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-1">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                5Y Historical P/S Band
                <InfoTip id="valuation_bands" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>
            {vb.available && (
              <span className="font-mono-num text-xs px-2.5 py-0.5 rounded-full bg-[var(--accent-gold-soft)] text-[var(--ink-primary)]">
                Current: {vb.current}x ({vb.current_percentile?.toFixed(0)}th pct)
              </span>
            )}
          </div>
          <p className="text-xs text-[var(--ink-muted)] mb-2">
            Comparing {data.symbol} to its own 5-year multiple history (25th / median / 75th percentiles)
          </p>
          {vb.available ? (
            <EChartBox option={valBandsOption} height={260} />
          ) : (
            <div className="h-[260px] grid place-items-center text-xs text-[var(--ink-muted)] subtle-surface">
              Insufficient quarterly revenue history to construct 5Y valuation bands.
            </div>
          )}
        </div>
      </div>

      <div className="card-surface p-5 sm:p-6">
        <div className="flex items-center gap-2 mb-1">
          <CalendarDays className="w-4 h-4 text-[var(--accent-gold)]" />
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            5Y Monthly Seasonality
            <InfoTip id="seasonality_5y" symbol={data.symbol} onAsk={onAskMetric} />
          </h3>
        </div>
        <p className="text-xs text-[var(--ink-muted)] mb-2">Average monthly return % (top labels show win rate %)</p>
        <EChartBox option={seasonOption} height={220} />
      </div>
    </section>
  );
};

const Tile: React.FC<{ label: string; value: string; sub?: string; tip?: string; symbol?: string; onAsk?: (id: string) => void }> = ({ label, value, sub, tip, symbol, onAsk }) => (
  <div className="card-surface px-4 py-3">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
      {label}
      {tip && <InfoTip id={tip} symbol={symbol} onAsk={onAsk} />}
    </div>
    <div className="font-mono-num text-xl font-semibold text-[var(--ink-primary)] mt-0.5">{value}</div>
    {sub && <div className="text-[10px] text-[var(--ink-muted)]">{sub}</div>}
  </div>
);
