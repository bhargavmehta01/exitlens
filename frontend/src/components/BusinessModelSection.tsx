import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import { ArrowUpRight, Banknote, Building2, ShieldAlert, TrendingUp } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { fmtMoney, fmtPct } from '../utils/format';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
}

export const BusinessModelSection: React.FC<Props> = ({ data, dark }) => {
  const [cashTab, setCashTab] = useState<'interest' | 'balance'>('interest');
  const { business_model: bm } = data;
  const ue = bm.unit_economics;
  const rm = bm.rate_cashflow_mechanics;

  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const revChartOption = useMemo<echarts.EChartsOption>(() => {
    const qs = bm.quarterly_history.slice(-14);
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
        valueFormatter: (v) => (typeof v === 'number' ? fmtMoney(v * 1e6, 1) : '—'),
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 50, top: 38, bottom: 32 },
      xAxis: {
        type: 'category',
        data: qs.map((q) => q.label),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: [
        {
          type: 'value',
          axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v}M`) },
          splitLine: { lineStyle: { color: gridColor } },
        },
        {
          type: 'value',
          axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: 'Revenue ($M)',
          type: 'bar',
          data: qs.map((q) => (q.revenue !== null ? +(q.revenue / 1e6).toFixed(1) : null)),
          itemStyle: { color: dark ? '#475569' : '#1e293b', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: 'Gross Profit ($M)',
          type: 'bar',
          data: qs.map((q) => (q.gross_profit !== null ? +(q.gross_profit / 1e6).toFixed(1) : null)),
          itemStyle: { color: '#c69749', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: 'Free Cash Flow ($M)',
          type: 'bar',
          data: qs.map((q) => (q.fcf !== null ? +(q.fcf / 1e6).toFixed(1) : null)),
          itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: 'Gross Margin %',
          type: 'line',
          yAxisIndex: 1,
          data: qs.map((q) => q.gross_margin_pct),
          smooth: 0.2,
          tooltip: { valueFormatter: (v) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '—') },
          lineStyle: { width: 2, color: '#e0b973' },
          symbolSize: 5,
        },
        {
          name: 'FCF Margin %',
          type: 'line',
          yAxisIndex: 1,
          data: qs.map((q) => q.fcf_margin_pct),
          smooth: 0.2,
          tooltip: { valueFormatter: (v) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '—') },
          lineStyle: { width: 2, color: '#34d399', type: 'dashed' },
          symbolSize: 5,
        },
      ],
    };
  }, [bm.quarterly_history, dark, textColor, gridColor]);

  const cashRateOption = useMemo<echarts.EChartsOption>(() => {
    const qs = bm.quarterly_history.slice(-16);
    if (cashTab === 'balance') {
      return {
        backgroundColor: 'transparent',
        tooltip: {
          trigger: 'axis',
          backgroundColor: dark ? '#0f172a' : '#ffffff',
          borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
          textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
          valueFormatter: (v) => (typeof v === 'number' ? fmtMoney(v * 1e6, 2) : '—'),
        },
        legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
        grid: { left: 54, right: 24, top: 38, bottom: 32 },
        xAxis: {
          type: 'category',
          data: qs.map((q) => q.label),
          axisLabel: { color: textColor, fontSize: 10 },
          axisLine: { lineStyle: { color: gridColor } },
        },
        yAxis: {
          type: 'value',
          axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v}M`) },
          splitLine: { lineStyle: { color: gridColor } },
        },
        series: [
          {
            name: 'Cash & ST Investments',
            type: 'bar',
            data: qs.map((q) => (q.cash_and_st !== null ? +(q.cash_and_st / 1e6).toFixed(1) : null)),
            itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] },
          },
          {
            name: 'Total Debt',
            type: 'bar',
            data: qs.map((q) => (q.total_debt !== null ? +(q.total_debt / 1e6).toFixed(1) : null)),
            itemStyle: { color: '#e11d48', borderRadius: [4, 4, 0, 0] },
          },
          {
            name: 'Net Cash',
            type: 'line',
            data: qs.map((q) => (q.net_cash !== null ? +(q.net_cash / 1e6).toFixed(1) : null)),
            lineStyle: { width: 2.2, color: dark ? '#e0b973' : '#1e293b' },
            symbolSize: 6,
          },
        ],
      };
    }

    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 48, top: 38, bottom: 32 },
      xAxis: {
        type: 'category',
        data: qs.map((q) => q.label),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: [
        {
          type: 'value',
          axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => `$${v}M` },
          splitLine: { lineStyle: { color: gridColor } },
        },
        {
          type: 'value',
          axisLabel: { color: '#e11d48', fontSize: 10, formatter: '{value}%' },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: 'Interest/Inv. Income ($M)',
          type: 'bar',
          data: qs.map((q) => (q.interest_income !== null ? +(q.interest_income / 1e6).toFixed(2) : null)),
          itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: 'Interest Expense ($M)',
          type: 'bar',
          data: qs.map((q) => (q.interest_expense !== null ? +(q.interest_expense / 1e6).toFixed(2) : null)),
          itemStyle: { color: '#f43f5e', borderRadius: [4, 4, 0, 0] },
        },
        {
          name: 'Fed Funds EFFR (%)',
          type: 'line',
          yAxisIndex: 1,
          step: 'end',
          data: qs.map((q) => q.effr),
          lineStyle: { width: 2, color: '#e0b973' },
          symbolSize: 5,
        },
      ],
    };
  }, [bm.quarterly_history, cashTab, dark, textColor, gridColor]);

  const effectStyle =
    rm.rate_cashflow_effect === 'tailwind'
      ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-800 dark:text-emerald-200'
      : rm.rate_cashflow_effect === 'headwind'
        ? 'bg-rose-500/12 border-rose-500/35 text-rose-800 dark:text-rose-200'
        : 'bg-amber-500/12 border-amber-500/35 text-amber-900 dark:text-amber-200';

  return (
    <section className="space-y-5">
      <div className="flex items-end justify-between flex-wrap gap-2">
        <div>
          <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold">
            01 · Business Model &amp; Cash-Flow Engine
          </span>
          <h2 className="font-serif-display text-3xl sm:text-4xl text-[var(--ink-primary)] mt-0.5">
            How {data.company.short_name} Actually Makes Money
          </h2>
        </div>
        <span className="text-xs px-2.5 py-1 rounded-full bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-muted)]">
          Source: {bm.source}
        </span>
      </div>

      {/* Plain-English Business Model Card */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-6 flex flex-col gap-4">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-900 text-amber-100 dark:bg-amber-300/15 dark:text-amber-200">
              <Building2 className="w-3.5 h-3.5" />
              {bm.archetype}
            </span>
            {bm.sic_description && (
              <span className="text-xs text-[var(--ink-muted)]">{bm.sic_description}</span>
            )}
          </div>

          <div className="space-y-2.5">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">Monetization Loop</div>
              <p className="text-sm text-[var(--ink-primary)] font-medium mt-0.5">{bm.monetization}</p>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">Plain-English Overview</div>
              <p className="text-sm leading-relaxed text-[var(--ink-muted)] mt-0.5">{bm.plain_english_summary}</p>
            </div>
          </div>

          <div className="pt-2 border-t border-[var(--border-subtle)]">
            <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold mb-2">
              What Drives the Stock
            </div>
            <div className="flex flex-wrap gap-2">
              {bm.key_drivers.map((drv) => (
                <span
                  key={drv}
                  className="text-xs px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] text-[var(--ink-primary)] border border-[var(--border-subtle)]"
                >
                  {drv}
                </span>
              ))}
            </div>
          </div>
        </div>

        {/* Unit Economics Scorecard */}
        <div className="lg:col-span-5 card-surface p-6 flex flex-col justify-between gap-4">
          <div className="text-[11px] uppercase tracking-[0.12em] text-[var(--ink-muted)] font-semibold flex items-center gap-1.5">
            <TrendingUp className="w-3.5 h-3.5 text-[var(--accent-gold)]" />
            TTM Unit Economics
          </div>
          <div className="grid grid-cols-2 gap-3.5">
            <MiniStat label="TTM Revenue" value={fmtMoney(ue.ttm_revenue)} sub={`${fmtPct(ue.revenue_growth_yoy_pct)} YoY`} />
            <MiniStat label="Gross Margin" value={fmtPct(ue.gross_margin_pct, false)} />
            <MiniStat label="Operating Margin" value={fmtPct(ue.operating_margin_pct)} />
            <MiniStat label="FCF Margin" value={fmtPct(ue.fcf_margin_pct)} sub={fmtMoney(ue.ttm_fcf)} />
            <MiniStat label="Rule of 40" value={ue.rule_of_40 !== null ? ue.rule_of_40.toFixed(1) : '—'} sub="Rev YoY + FCF%" />
            <MiniStat label="SBC % of Revenue" value={fmtPct(ue.sbc_pct_rev, false)} sub="Dilution drag" />
          </div>
          <div className="subtle-surface px-3.5 py-2.5 flex items-center justify-between text-xs">
            <span className="text-[var(--ink-muted)]">Cash / Debt Coverage</span>
            <span className="font-mono-num font-semibold text-[var(--ink-primary)]">
              {ue.cash_to_debt_ratio !== null ? `${ue.cash_to_debt_ratio.toFixed(2)}x` : 'No debt reported'}
            </span>
          </div>
        </div>
      </div>

      {/* Charts row: Revenue/Margins & Rate-Hike Cash-Flow Mechanics */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="card-surface p-5 sm:p-6">
          <div className="mb-3">
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Quarterly Revenue, Profit &amp; FCF</h3>
            <p className="text-xs text-[var(--ink-muted)]">Standalone quarterly results with Gross &amp; Free Cash Flow margins</p>
          </div>
          <EChartBox option={revChartOption} height={310} />
        </div>

        <div className="card-surface p-5 sm:p-6 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Interest-Rate Cash-Flow Mechanics</h3>
              <p className="text-xs text-[var(--ink-muted)]">Does a Fed rate hike help or hurt cash flow?</p>
            </div>
            <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-xs">
              <button
                onClick={() => setCashTab('interest')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  cashTab === 'interest' ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'
                }`}
              >
                Int. Income vs Exp.
              </button>
              <button
                onClick={() => setCashTab('balance')}
                className={`px-2.5 py-1 rounded-md cursor-pointer ${
                  cashTab === 'balance' ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm' : 'text-[var(--ink-muted)]'
                }`}
              >
                Cash vs Debt
              </button>
            </div>
          </div>

          <EChartBox option={cashRateOption} height={260} />

          {/* Prominent Rate-Hike Mechanics Callout */}
          <div className={`rounded-xl border p-3.5 text-xs space-y-1.5 ${effectStyle}`}>
            <div className="flex items-center justify-between gap-2 flex-wrap font-semibold">
              <span className="inline-flex items-center gap-1.5">
                <Banknote className="w-4 h-4" />
                {rm.label}
              </span>
              {rm.est_100bps_annual_impact !== null && (
                <span className="font-mono-num inline-flex items-center gap-0.5">
                  <ArrowUpRight className="w-3.5 h-3.5" />
                  Est. +100 bps impact: {rm.est_100bps_annual_impact >= 0 ? '+' : ''}
                  {fmtMoney(rm.est_100bps_annual_impact, 1)}/yr
                </span>
              )}
            </div>
            <p className="leading-relaxed opacity-95">{rm.explanation}</p>
            <div className="grid grid-cols-3 gap-2 pt-2 border-t border-current/15 font-mono-num text-[11px]">
              <div>
                <div className="opacity-70 text-[10px]">Net Cash</div>
                <div className="font-semibold">{fmtMoney(rm.net_cash)}</div>
              </div>
              <div>
                <div className="opacity-70 text-[10px]">Implied Cash Yield</div>
                <div className="font-semibold">{rm.implied_cash_yield_pct !== null ? `${rm.implied_cash_yield_pct.toFixed(2)}%` : '—'}</div>
              </div>
              <div>
                <div className="opacity-70 text-[10px]">Implied Debt Cost</div>
                <div className="font-semibold">{rm.implied_debt_cost_pct !== null ? `${rm.implied_debt_cost_pct.toFixed(2)}%` : '—'}</div>
              </div>
            </div>
          </div>

          {rm.valuation_tension && (
            <div className="text-[11px] flex items-start gap-2 text-[var(--ink-muted)] px-1">
              <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-500" />
              <span>{rm.valuation_tension}</span>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

const MiniStat: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="subtle-surface p-3">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">{label}</div>
    <div className="font-mono-num text-lg font-semibold text-[var(--ink-primary)] mt-0.5">{value}</div>
    {sub && <div className="text-[10px] text-[var(--ink-muted)] font-mono-num">{sub}</div>}
  </div>
);
