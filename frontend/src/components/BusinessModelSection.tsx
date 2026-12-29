import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import { Banknote, Building2, CheckCircle2, ChevronDown, ChevronUp, ExternalLink, FileText, GitCompare, Scale, Shield, ShieldAlert, TrendingUp, XCircle } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { SortableTh, sortRows, TableSearchInput, toggleSort, type SortState } from './TableControls';
import { clsTone, fmtMoney, fmtPct } from '../utils/format';

type PeerSortKey = 'symbol' | 'cogs_pct_rev' | 'gross_margin_pct' | 'op_margin_pct' | 'revenue_growth_pct' | 'forward_pe';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
  onAskMetric?: (id: string) => void;
}

type ExcerptCat = 'order_book_rpo' | 'customer_exposure' | 'procurement_costs' | 'debt_and_convertibles';

const EXCERPT_LABELS: Record<ExcerptCat, string> = {
  order_book_rpo: 'Order Book / RPO',
  customer_exposure: 'Customer Concentration',
  procurement_costs: 'Procurement & Delivery Costs',
  debt_and_convertibles: 'Convertibles & Debt',
};

export const BusinessModelSection: React.FC<Props> = ({ data, dark, onAskMetric }) => {
  const [cashTab, setCashTab] = useState<'interest' | 'balance'>('interest');
  const [excerptTab, setExcerptTab] = useState<ExcerptCat>('order_book_rpo');
  const [showPiotroski, setShowPiotroski] = useState(false);
  const [peerQuery, setPeerQuery] = useState('');
  const [peerSort, setPeerSort] = useState<SortState<PeerSortKey>>({ key: 'op_margin_pct', dir: 'desc' });
  const { business_model: bm, peer_pulse: pp, high_52w_synthesis: h52, accounting: acc } = data;

  const filteredPeers = useMemo(() => {
    const q = peerQuery.trim().toLowerCase();
    const list = (pp.peers || []).filter((p) => !q || `${p.symbol} ${p.name}`.toLowerCase().includes(q));
    const getters: Record<PeerSortKey, (p: typeof pp.peers[0]) => string | number | null | undefined> = {
      symbol: (p) => p.symbol,
      cogs_pct_rev: (p) => p.cogs_pct_rev,
      gross_margin_pct: (p) => p.gross_margin_pct,
      op_margin_pct: (p) => p.op_margin_pct,
      revenue_growth_pct: (p) => p.revenue_growth_pct,
      forward_pe: (p) => p.forward_pe,
    };
    return sortRows(list, getters[peerSort.key], peerSort.dir);
  }, [pp.peers, peerQuery, peerSort]);
  const ue = bm.unit_economics;
  const rm = bm.rate_cashflow_mechanics;
  const moat = bm.competitive_moat;
  const fm = bm.follow_the_money;
  const ex = bm.filing_excerpts;

  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const revChartOption = useMemo<echarts.EChartsOption>(() => {
    const qs = bm.quarterly_history.slice(-14);
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 48, top: 38, bottom: 32 },
      xAxis: { type: 'category', data: qs.map((q) => q.label), axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: [
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => (Math.abs(v) >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v}M`) }, splitLine: { lineStyle: { color: gridColor } } },
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { show: false } },
      ],
      series: [
        { name: 'Revenue ($M)', type: 'bar', data: qs.map((q) => (q.revenue !== null ? +(q.revenue / 1e6).toFixed(1) : null)), itemStyle: { color: dark ? '#475569' : '#1e293b', borderRadius: [4, 4, 0, 0] } },
        { name: 'Gross Profit ($M)', type: 'bar', data: qs.map((q) => (q.gross_profit !== null ? +(q.gross_profit / 1e6).toFixed(1) : null)), itemStyle: { color: '#c69749', borderRadius: [4, 4, 0, 0] } },
        { name: 'FCF ($M)', type: 'bar', data: qs.map((q) => (q.fcf !== null ? +(q.fcf / 1e6).toFixed(1) : null)), itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] } },
        { name: 'Gross Mgn %', type: 'line', yAxisIndex: 1, data: qs.map((q) => q.gross_margin_pct), lineStyle: { width: 2, color: '#e0b973' } },
        { name: 'FCF Mgn %', type: 'line', yAxisIndex: 1, data: qs.map((q) => q.fcf_margin_pct), lineStyle: { width: 2, color: '#34d399', type: 'dashed' } },
      ],
    };
  }, [bm.quarterly_history, dark, textColor, gridColor]);

  const cogsChartOption = useMemo<echarts.EChartsOption>(() => {
    const names = [data.symbol, ...pp.peers.map((p) => p.symbol)];
    const cogs = [moat.company_cogs_pct ?? 0, ...pp.peers.map((p) => p.cogs_pct_rev ?? 0)];
    const ops = [moat.company_op_margin_pct ?? 0, ...pp.peers.map((p) => p.op_margin_pct ?? 0)];
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 48, right: 16, top: 36, bottom: 28 },
      xAxis: { type: 'category', data: names, axisLabel: { color: textColor, fontSize: 11 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridColor } } },
      series: [
        { name: 'COGS % of Rev (lower better)', type: 'bar', data: cogs, itemStyle: { color: '#f97316', borderRadius: [4, 4, 0, 0] } },
        { name: 'Operating Margin %', type: 'bar', data: ops, itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] } },
      ],
    };
  }, [data.symbol, pp.peers, moat, textColor, gridColor]);

  const cashRateOption = useMemo<echarts.EChartsOption>(() => {
    const qs = bm.quarterly_history.slice(-16);
    if (cashTab === 'balance') {
      return {
        backgroundColor: 'transparent',
        tooltip: { trigger: 'axis' },
        legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
        grid: { left: 54, right: 20, top: 34, bottom: 28 },
        xAxis: { type: 'category', data: qs.map((q) => q.label), axisLabel: { color: textColor, fontSize: 10 } },
        yAxis: { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => `$${(v / 1000).toFixed(1)}B` }, splitLine: { lineStyle: { color: gridColor } } },
        series: [
          { name: 'Cash & ST Inv ($M)', type: 'bar', data: qs.map((q) => (q.cash_and_st !== null ? +(q.cash_and_st / 1e6).toFixed(1) : null)), itemStyle: { color: '#10b981' } },
          { name: 'Total Debt ($M)', type: 'bar', data: qs.map((q) => (q.total_debt !== null ? +(q.total_debt / 1e6).toFixed(1) : null)), itemStyle: { color: '#e11d48' } },
          { name: 'Net Cash ($M)', type: 'line', data: qs.map((q) => (q.net_cash !== null ? +(q.net_cash / 1e6).toFixed(1) : null)), lineStyle: { width: 2, color: dark ? '#e0b973' : '#1e293b' } },
        ],
      };
    }
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 50, right: 44, top: 34, bottom: 28 },
      xAxis: { type: 'category', data: qs.map((q) => q.label), axisLabel: { color: textColor, fontSize: 10 } },
      yAxis: [
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '${value}M' }, splitLine: { lineStyle: { color: gridColor } } },
        { type: 'value', axisLabel: { color: '#e11d48', fontSize: 10, formatter: '{value}%' }, splitLine: { show: false } },
      ],
      series: [
        { name: 'Int./Inv. Income ($M)', type: 'bar', data: qs.map((q) => (q.interest_income !== null ? +(q.interest_income / 1e6).toFixed(2) : null)), itemStyle: { color: '#10b981' } },
        { name: 'Interest Expense ($M)', type: 'bar', data: qs.map((q) => (q.interest_expense !== null ? +(q.interest_expense / 1e6).toFixed(2) : null)), itemStyle: { color: '#f43f5e' } },
        { name: 'EFFR (%)', type: 'line', yAxisIndex: 1, step: 'end', data: qs.map((q) => q.effr), lineStyle: { width: 2, color: '#e0b973' } },
      ],
    };
  }, [bm.quarterly_history, cashTab, dark, textColor, gridColor]);

  return (
    <section className="space-y-6">
      {/* Core Business Model & Moat */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-6 space-y-4">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-slate-900 text-amber-100 dark:bg-amber-300/15 dark:text-amber-200">
              <Building2 className="w-3.5 h-3.5" /> {bm.archetype}
            </span>
            <span className="text-xs text-[var(--ink-muted)]">{bm.source}</span>
          </div>

          <div>
            <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">Core Business &amp; Monetization</div>
            <p className="text-sm font-medium text-[var(--ink-primary)] mt-1">{bm.monetization}</p>
            <p className="text-xs leading-relaxed text-[var(--ink-muted)] mt-2">{bm.plain_english_summary}</p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)] text-xs">
            <div>
              <div className="font-semibold text-emerald-700 dark:text-emerald-300 flex items-center gap-1 mb-1.5">
                <Shield className="w-3.5 h-3.5" /> Barriers to Entry / Moat
              </div>
              <ul className="space-y-1 text-[var(--ink-muted)]">
                {bm.moat_pillars.map((m) => <li key={m}>• {m}</li>)}
              </ul>
            </div>
            <div>
              <div className="font-semibold text-rose-700 dark:text-rose-300 flex items-center gap-1 mb-1.5">
                <ShieldAlert className="w-3.5 h-3.5" /> What Could Erode the Moat
              </div>
              <ul className="space-y-1 text-[var(--ink-muted)]">
                {bm.moat_risks.map((m) => <li key={m}>• {m}</li>)}
              </ul>
            </div>
          </div>
        </div>

        {/* 52W High x Quality + TTM Unit Economics */}
        <div className="lg:col-span-5 card-surface p-6 flex flex-col justify-between gap-4">
          <div className="rounded-xl border border-[var(--accent-gold)]/35 bg-[var(--accent-gold-soft)] p-3.5 text-xs">
            <div className="font-semibold text-[var(--ink-primary)]">52W High × Core Quality: {h52.label}</div>
            <p className="text-[var(--ink-muted)] mt-1 leading-relaxed">{h52.explanation}</p>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <MiniStat label="TTM Revenue" tip="ttm_revenue" symbol={data.symbol} onAsk={onAskMetric} value={fmtMoney(ue.ttm_revenue)} sub={`${fmtPct(ue.revenue_growth_yoy_pct)} YoY`} />
            <MiniStat label="COGS % of Rev" tip="cogs_pct" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ue.cogs_pct_rev, false)} sub={moat.peer_median_cogs_pct ? `Peers: ${moat.peer_median_cogs_pct}%` : undefined} />
            <MiniStat label="Gross Margin" tip="gross_margin" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ue.gross_margin_pct, false)} sub={ue.gross_margin_delta_yoy_pp !== null ? `${ue.gross_margin_delta_yoy_pp > 0 ? '+' : ''}${ue.gross_margin_delta_yoy_pp}pp YoY` : undefined} />
            <MiniStat label="FCF Margin" tip="rule_of_40" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ue.fcf_margin_pct)} sub={`Rule of 40: ${ue.rule_of_40 ?? '—'}`} />
            <MiniStat label="R&D % of Rev" tip="rd_pct" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ue.rd_pct_rev, false)} />
            <MiniStat label="SBC % of Rev" tip="sbc_pct" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ue.sbc_pct_rev, false)} sub="Dilution drag" />
          </div>
        </div>
      </div>

      {/* Procurement / COGS Cost Advantage vs Competitors */}
      <div className="card-surface p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
                Procurement Cost &amp; Margin Advantage vs Competitors
                <InfoTip id="cogs_pct" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>
            <p className="text-xs text-[var(--ink-muted)] mt-0.5">{moat.cost_summary}</p>
          </div>
          {moat.peer_pe_premium_flag && (
            <span className="px-3 py-1 rounded-full text-xs font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30">
              Fwd P/E {moat.fpe_vs_peer_ratio}x Peer Median (&gt;1.5x flag)
            </span>
          )}
        </div>

        {pp.peers.length === 0 ? (
          <div className="subtle-surface p-5 text-xs text-[var(--ink-muted)]">
            No direct corporate peers applicable for this security (e.g., ETF, fund, or standalone structure).
          </div>
        ) : (
          <>
            <EChartBox option={cogsChartOption} height={250} />

            <div className="flex items-center justify-between flex-wrap gap-2">
              <TableSearchInput value={peerQuery} onChange={setPeerQuery} placeholder="Filter peers by ticker or name…" className="w-56" />
              <span className="text-[10px] font-mono-num text-[var(--ink-muted)]">
                {pp.group_label} · Showing {filteredPeers.length} of {pp.peers.length} peers (+ target &amp; median pinned)
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[10px] text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                    <SortableTh label="Company" sortKey="symbol" sort={peerSort} onToggle={(k) => setPeerSort((p) => toggleSort(p, k, 'asc'))} className="py-2" />
                    <SortableTh label="COGS % Rev" sortKey="cogs_pct_rev" sort={peerSort} onToggle={(k) => setPeerSort((p) => toggleSort(p, k, 'asc'))} align="right" className="py-2 px-2" />
                    <SortableTh label="Gross Mgn" sortKey="gross_margin_pct" sort={peerSort} onToggle={(k) => setPeerSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                    <SortableTh label="Op Mgn" sortKey="op_margin_pct" sort={peerSort} onToggle={(k) => setPeerSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                    <SortableTh label="Rev YoY" sortKey="revenue_growth_pct" sort={peerSort} onToggle={(k) => setPeerSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                    <SortableTh label="Fwd P/E" sortKey="forward_pe" sort={peerSort} onToggle={(k) => setPeerSort((p) => toggleSort(p, k, 'asc'))} align="right" className="py-2 pl-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
                  <tr className="bg-[var(--accent-gold-soft)]/50 font-semibold">
                    <td className="py-2 font-sans text-[var(--ink-primary)]">{data.symbol} (Target)</td>
                    <td className="py-2 px-2 text-right">{fmtPct(moat.company_cogs_pct, false)}</td>
                    <td className="py-2 px-2 text-right">{fmtPct(moat.company_gross_margin_pct, false)}</td>
                    <td className={`py-2 px-2 text-right ${clsTone(moat.company_op_margin_pct)}`}>{fmtPct(moat.company_op_margin_pct)}</td>
                    <td className={`py-2 px-2 text-right ${clsTone(moat.company_rev_growth_pct)}`}>{fmtPct(moat.company_rev_growth_pct)}</td>
                    <td className="py-2 pl-2 text-right">{moat.company_forward_pe ? `${moat.company_forward_pe}x` : '—'}</td>
                  </tr>
                  {filteredPeers.map((p) => (
                    <tr key={p.symbol}>
                      <td className="py-2 font-sans"><strong className="font-mono-num">{p.symbol}</strong> <span className="text-[var(--ink-muted)] hidden sm:inline">{p.name}</span></td>
                      <td className="py-2 px-2 text-right">{fmtPct(p.cogs_pct_rev, false)}</td>
                      <td className="py-2 px-2 text-right">{fmtPct(p.gross_margin_pct, false)}</td>
                      <td className={`py-2 px-2 text-right ${clsTone(p.op_margin_pct)}`}>{fmtPct(p.op_margin_pct)}</td>
                      <td className={`py-2 px-2 text-right ${clsTone(p.revenue_growth_pct)}`}>{fmtPct(p.revenue_growth_pct)}</td>
                      <td className="py-2 pl-2 text-right text-[var(--ink-muted)]">{p.forward_pe ? `${p.forward_pe}x` : '—'}</td>
                    </tr>
                  ))}
                  <tr className="text-[var(--ink-muted)] italic">
                    <td className="py-2 font-sans">Peer Median</td>
                    <td className="py-2 px-2 text-right">{fmtPct(moat.peer_median_cogs_pct, false)}</td>
                    <td className="py-2 px-2 text-right">{fmtPct(moat.peer_median_gross_margin_pct, false)}</td>
                    <td className="py-2 px-2 text-right">{fmtPct(moat.peer_median_op_margin_pct)}</td>
                    <td className="py-2 px-2 text-right">{fmtPct(moat.peer_median_rev_growth_pct)}</td>
                    <td className="py-2 pl-2 text-right">{moat.peer_median_forward_pe ? `${moat.peer_median_forward_pe}x` : '—'}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      {/* Balance Sheet, Solvency & Forensic Accounting */}
      {acc && acc.available && (
        <div className="card-surface p-5 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <Scale className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
                  Balance Sheet, Solvency &amp; Forensic Accounting
                  <InfoTip id="accounting_health" symbol={data.symbol} onAsk={onAskMetric} />
                </h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                Full GAAP balance-sheet, capital-efficiency, and earnings-quality diagnostics {acc.period_end ? `as of ${acc.period_end}` : ''}
              </p>
            </div>
            <div className="flex items-center gap-2 flex-wrap font-mono-num text-xs">
              <span className={`px-3 py-1 rounded-full font-bold border ${
                acc.grade?.startsWith('A')
                  ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                  : acc.grade === 'B'
                    ? 'bg-sky-500/12 text-sky-700 dark:text-sky-300 border-sky-500/35'
                    : acc.grade === 'C'
                      ? 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/35'
                      : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35'
              }`}>
                Grade {acc.grade} ({acc.score_100}/100)
              </span>
              {acc.piotroski && (
                <span className="px-2.5 py-1 rounded-full bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] inline-flex items-center">
                  F-Score: <strong className="ml-1">{acc.piotroski.score}/{acc.piotroski.evaluated}</strong>
                  <InfoTip id="piotroski_f" symbol={data.symbol} onAsk={onAskMetric} />
                </span>
              )}
              {acc.altman_z && (
                <span className={`px-2.5 py-1 rounded-full border inline-flex items-center ${
                  acc.altman_z.zone === 'Safe'
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300'
                    : acc.altman_z.zone === 'Distress'
                      ? 'bg-rose-500/10 border-rose-500/30 text-rose-700 dark:text-rose-300'
                      : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--ink-muted)]'
                }`}>
                  Z: <strong className="ml-1">{acc.altman_z.applicable && acc.altman_z.score !== null ? `${acc.altman_z.score.toFixed(2)} ${acc.altman_z.zone}` : acc.altman_z.zone}</strong>
                  <InfoTip id="altman_z" symbol={data.symbol} onAsk={onAskMetric} />
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <div className="subtle-surface p-3.5 space-y-2">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--ink-muted)]">Liquidity &amp; Solvency</div>
              <AccRow label="Current Ratio" tip="acc_current_ratio" symbol={data.symbol} onAsk={onAskMetric} value={acc.liquidity?.current_ratio != null ? `${acc.liquidity.current_ratio.toFixed(2)}x` : '—'} />
              <AccRow label="Quick Ratio" tip="acc_quick_ratio" symbol={data.symbol} onAsk={onAskMetric} value={acc.liquidity?.quick_ratio != null ? `${acc.liquidity.quick_ratio.toFixed(2)}x` : '—'} />
              <AccRow label="Interest Coverage" tip="acc_interest_coverage" symbol={data.symbol} onAsk={onAskMetric} value={acc.liquidity?.interest_coverage_x != null ? `${acc.liquidity.interest_coverage_x.toFixed(1)}x` : '—'} />
              <AccRow label="Goodwill &amp; Intang." tip="acc_goodwill" symbol={data.symbol} onAsk={onAskMetric} value={acc.liquidity?.goodwill_intangibles_pct_assets != null ? `${acc.liquidity.goodwill_intangibles_pct_assets.toFixed(1)}% assets` : '—'} />
              {acc.liquidity?.cash_runway_quarters != null && (
                <AccRow label="Cash Runway" tip="acc_cash_runway" symbol={data.symbol} onAsk={onAskMetric} value={`${acc.liquidity.cash_runway_quarters.toFixed(1)} qtrs`} tone="text-amber-600 dark:text-amber-400" />
              )}
            </div>

            <div className="subtle-surface p-3.5 space-y-2">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--ink-muted)]">Leverage Structure</div>
              <AccRow label="Debt / Equity" tip="acc_debt_equity" symbol={data.symbol} onAsk={onAskMetric} value={acc.leverage?.debt_to_equity != null ? `${acc.leverage.debt_to_equity.toFixed(2)}x` : '—'} />
              <AccRow label="Net Debt / EBITDA" tip="acc_net_debt_ebitda" symbol={data.symbol} onAsk={onAskMetric} value={acc.leverage?.net_debt_to_ebitda != null ? `${acc.leverage.net_debt_to_ebitda.toFixed(2)}x` : '—'} />
              <AccRow label="Debt / Total Assets" tip="acc_debt_assets" symbol={data.symbol} onAsk={onAskMetric} value={acc.leverage?.debt_to_assets_pct != null ? `${acc.leverage.debt_to_assets_pct.toFixed(1)}%` : '—'} />
              <AccRow label="TTM EBITDA" tip="acc_ebitda" symbol={data.symbol} onAsk={onAskMetric} value={acc.leverage?.ttm_ebitda != null ? fmtMoney(acc.leverage.ttm_ebitda) : '—'} />
            </div>

            <div className="subtle-surface p-3.5 space-y-2">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--ink-muted)] flex items-center">
                Capital Efficiency <InfoTip id="roic" symbol={data.symbol} onAsk={onAskMetric} />
              </div>
              <AccRow label="ROIC" tip="acc_roic" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(acc.efficiency?.roic_pct ?? null)} tone={clsTone(acc.efficiency?.roic_pct ?? null)} />
              <AccRow label="ROE" tip="acc_roe" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(acc.efficiency?.roe_pct ?? null)} tone={clsTone(acc.efficiency?.roe_pct ?? null)} />
              <AccRow label="ROA" tip="acc_roa" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(acc.efficiency?.roa_pct ?? null)} tone={clsTone(acc.efficiency?.roa_pct ?? null)} />
              <AccRow label="Asset Turnover" tip="acc_asset_turnover" symbol={data.symbol} onAsk={onAskMetric} value={acc.efficiency?.asset_turnover_x != null ? `${acc.efficiency.asset_turnover_x.toFixed(2)}x` : '—'} />
            </div>

            <div className="subtle-surface p-3.5 space-y-2">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--ink-muted)] flex items-center">
                Earnings Quality <InfoTip id="sloan_accruals" symbol={data.symbol} onAsk={onAskMetric} />
              </div>
              <AccRow label="Cash Conv. (OCF/NI)" tip="sloan_accruals" symbol={data.symbol} onAsk={onAskMetric} value={acc.quality?.ocf_to_ni_x != null ? `${acc.quality.ocf_to_ni_x.toFixed(2)}x` : '—'} />
              <AccRow label="Sloan Accruals" tip="sloan_accruals" symbol={data.symbol} onAsk={onAskMetric} value={acc.quality?.sloan_accruals_pct != null ? `${acc.quality.sloan_accruals_pct > 0 ? '+' : ''}${acc.quality.sloan_accruals_pct.toFixed(1)}%` : '—'} tone={acc.quality?.sloan_accruals_pct != null && acc.quality.sloan_accruals_pct > 10 ? 'text-rose-600 dark:text-rose-400' : undefined} />
              <AccRow
                label={<span className="inline-flex items-center">True FCF (ex-SBC)<InfoTip id="true_fcf_dilution" symbol={data.symbol} onAsk={onAskMetric} /></span>}
                value={fmtPct(acc.quality?.true_fcf_margin_pct ?? null)}
                tone={clsTone(acc.quality?.true_fcf_margin_pct ?? null)}
              />
              <AccRow
                label="YoY Share Δ"
                tip="acc_dilution"
                symbol={data.symbol}
                onAsk={onAskMetric}
                value={acc.quality?.share_dilution_yoy_pct != null ? `${acc.quality.share_dilution_yoy_pct > 0 ? '+' : ''}${acc.quality.share_dilution_yoy_pct.toFixed(2)}%` : '—'}
                tone={acc.quality?.share_dilution_yoy_pct != null ? (acc.quality.share_dilution_yoy_pct <= -0.5 ? 'text-emerald-600 dark:text-emerald-400' : acc.quality.share_dilution_yoy_pct > 4 ? 'text-rose-600 dark:text-rose-400' : undefined) : undefined}
              />
              <AccRow
                label={<span className="inline-flex items-center">DSO{acc.quality?.dio_days != null ? ' / DIO' : ''}<InfoTip id="working_capital_dso" symbol={data.symbol} onAsk={onAskMetric} /></span>}
                value={
                  acc.quality?.dso_days != null
                    ? `${acc.quality.dso_days.toFixed(0)}d${acc.quality.dio_days != null ? ` / ${acc.quality.dio_days.toFixed(0)}d` : ''}`
                    : acc.quality?.dio_days != null ? `${acc.quality.dio_days.toFixed(0)}d` : '—'
                }
              />
            </div>
          </div>

          {(acc.green_flags.length > 0 || acc.red_flags.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
              {acc.green_flags.length > 0 && (
                <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/8 p-3 space-y-1 text-emerald-800 dark:text-emerald-200">
                  <div className="font-semibold flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5" /> Accounting Green Flags</div>
                  <ul className="space-y-0.5 text-[11px]">{acc.green_flags.map((f, i) => <li key={i}>• {f}</li>)}</ul>
                </div>
              )}
              {acc.red_flags.length > 0 && (
                <div className="rounded-xl border border-rose-500/30 bg-rose-500/8 p-3 space-y-1 text-rose-800 dark:text-rose-200">
                  <div className="font-semibold flex items-center gap-1.5"><XCircle className="w-3.5 h-3.5" /> Forensic Watchouts / Red Flags</div>
                  <ul className="space-y-0.5 text-[11px]">{acc.red_flags.map((f, i) => <li key={i}>• {f}</li>)}</ul>
                </div>
              )}
            </div>
          )}

          {acc.piotroski && (
            <div className="border-t border-[var(--border-subtle)] pt-3">
              <button
                type="button"
                onClick={() => setShowPiotroski((v) => !v)}
                className="text-xs font-semibold text-[var(--ink-primary)] hover:text-[var(--accent-gold)] inline-flex items-center gap-1 cursor-pointer"
              >
                {showPiotroski ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                {showPiotroski ? 'Hide' : 'Show'} 9-Point Piotroski F-Score Checklist ({acc.piotroski.score}/{acc.piotroski.evaluated} passed · {acc.piotroski.verdict})
              </button>
              {showPiotroski && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mt-3 text-xs">
                  {acc.piotroski.criteria.map((c) => (
                    <div key={c.id} className="subtle-surface px-3 py-2 flex items-start gap-2">
                      <span className={`font-bold shrink-0 ${c.passed === true ? 'text-emerald-600 dark:text-emerald-400' : c.passed === false ? 'text-rose-600 dark:text-rose-400' : 'text-[var(--ink-muted)]'}`}>
                        {c.passed === true ? '✓' : c.passed === false ? '✗' : '—'}
                      </span>
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ink-primary)]">{c.label}</div>
                        <div className="text-[10px] font-mono-num text-[var(--ink-muted)]">{c.detail}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quarterly Revenue & Follow-the-Money Cash Flows */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-5 sm:p-6">
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            Quarterly Revenue, Profit &amp; FCF
            <InfoTip id="quarterly_rev_fcf" symbol={data.symbol} onAsk={onAskMetric} />
          </h3>
          <p className="text-xs text-[var(--ink-muted)] mb-2">Standalone quarterly execution</p>
          <EChartBox option={revChartOption} height={290} />
        </div>

        <div className="lg:col-span-5 card-surface p-5 sm:p-6 space-y-3">
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            Follow the Money (YTD Flows)
            <InfoTip id="follow_money" symbol={data.symbol} onAsk={onAskMetric} />
          </h3>
          <p className="text-xs text-[var(--ink-muted)]">
            Where cash came from and went {fm.period_end ? `through ${fm.period_end}` : ''}
          </p>
          {fm.available ? (
            <div className="space-y-2 text-xs font-mono-num">
              <FlowRow label="Operating Cash Flow" val={fm.operating_cash_flow} positive />
              <FlowRow label="Capital Spending (CapEx)" val={fm.capex} />
              <FlowRow label="Acquisitions" val={fm.acquisitions} />
              <FlowRow label="Share Buybacks" val={fm.buybacks} />
              <FlowRow label="Dividends Paid" val={fm.dividends} />
              <FlowRow label="Debt Issued" val={fm.debt_issued} positive />
              <FlowRow label="Debt Repaid" val={fm.debt_repaid} />
              <div className="pt-2 border-t border-[var(--border-subtle)] flex justify-between text-[11px]">
                <span className="font-sans text-[var(--ink-muted)]">Net Investing / Financing</span>
                <span>{fmtMoney(fm.investing_cash_flow, 1)} / {fmtMoney(fm.financing_cash_flow, 1)}</span>
              </div>
            </div>
          ) : (
            <div className="text-xs text-[var(--ink-muted)] py-8">YTD cash flow breakdown unavailable.</div>
          )}
        </div>
      </div>

      {/* Live SEC 10-Q / 10-K Verbatim Disclosures (exitwise) */}
      {ex.available && (
        <div className="card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <FileText className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Live SEC {ex.form} Verbatim Excerpts ({ex.filing_date})
                <InfoTip id="sec_excerpts" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>
            {ex.url && (
              <a href={ex.url} target="_blank" rel="noreferrer" className="text-xs text-[var(--accent-gold)] hover:underline inline-flex items-center gap-1">
                Read full filing <ExternalLink className="w-3 h-3" />
              </a>
            )}
          </div>

          <div className="flex gap-1.5 flex-wrap">
            {(Object.keys(EXCERPT_LABELS) as ExcerptCat[]).map((k) => (
              <button
                key={k}
                onClick={() => setExcerptTab(k)}
                className={`px-3 py-1 rounded-full text-xs border cursor-pointer ${
                  excerptTab === k
                    ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40'
                    : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]'
                }`}
              >
                {EXCERPT_LABELS[k]} ({ex.categories?.[k]?.length || 0})
              </button>
            ))}
          </div>

          <div className="space-y-2">
            {(ex.categories?.[excerptTab] || []).length > 0 ? (
              ex.categories![excerptTab].map((quote, idx) => (
                <blockquote key={idx} className="subtle-surface p-3 text-xs leading-relaxed text-[var(--ink-muted)] border-l-2 border-l-[var(--accent-gold)]">
                  “{quote}”
                </blockquote>
              ))
            ) : (
              <div className="text-xs text-[var(--ink-muted)] py-3">No matching passages found for this category in the latest filing.</div>
            )}
          </div>
        </div>
      )}

      {/* Quarter-over-Quarter 10-Q/10-K Risk & Tone Redline Diff (edgartools-inspired) */}
      {bm.filing_diff?.available && (
        <div className="card-surface p-5 sm:p-6 space-y-4">
          <div className="flex items-start justify-between flex-wrap gap-2">
            <div>
              <div className="flex items-center gap-2">
                <GitCompare className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                  QoQ SEC Filing Risk &amp; Tone Diff
                  <InfoTip id="filing_diff" symbol={data.symbol} onAsk={onAskMetric} />
                </h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">
                Comparing {bm.filing_diff.latest_form} ({bm.filing_diff.latest_date}) vs {bm.filing_diff.prior_form} ({bm.filing_diff.prior_date})
              </p>
            </div>
            <div className="flex gap-3 text-xs">
              {bm.filing_diff.latest_url && <a href={bm.filing_diff.latest_url} target="_blank" rel="noreferrer" className="text-[var(--accent-gold)] hover:underline">Latest ↗</a>}
              {bm.filing_diff.prior_url && <a href={bm.filing_diff.prior_url} target="_blank" rel="noreferrer" className="text-[var(--ink-muted)] hover:underline">Prior ↗</a>}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono-num">
            {(bm.filing_diff.keyword_shifts || []).map((ks) => (
              <div key={ks.topic} className="subtle-surface p-3">
                <div className="text-[10px] font-sans text-[var(--ink-muted)] truncate">{ks.topic}</div>
                <div className="mt-1 flex items-baseline justify-between">
                  <span className="text-sm font-semibold text-[var(--ink-primary)]">{ks.latest}</span>
                  <span className={`text-[11px] font-semibold ${ks.delta > 0 ? 'text-amber-600 dark:text-amber-400' : ks.delta < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--ink-muted)]'}`}>
                    {ks.delta > 0 ? `+${ks.delta}` : ks.delta} vs prior
                  </span>
                </div>
              </div>
            ))}
          </div>

          {(bm.filing_diff.new_sentences || []).length > 0 && (
            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--ink-muted)]">Newly Added Watch-List Sentences</div>
              {bm.filing_diff.new_sentences!.map((s, i) => (
                <blockquote key={i} className="subtle-surface p-3 text-xs leading-relaxed text-[var(--ink-muted)] border-l-2 border-l-amber-500">
                  “{s}”
                </blockquote>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Secondary Treasury Cash & Interest-Rate Mechanics (GATED by <10% of Total Assets!) */}
      <div className={`card-surface p-5 sm:p-6 space-y-3 ${!rm.cash_is_material ? 'opacity-85' : ''}`}>
        <div className="flex items-start justify-between gap-2 flex-wrap">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Banknote className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Treasury Cash &amp; Rate Mechanics
                <InfoTip id="cash_gate" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                rm.cash_is_material
                  ? 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/30'
                  : 'bg-slate-500/12 text-slate-600 dark:text-slate-300 border-slate-500/30'
              }`}>
                {rm.cash_pct_of_assets !== null ? `${rm.cash_pct_of_assets}% of Assets` : 'Secondary'} · {rm.label}
              </span>
            </div>
            <p className="text-xs text-[var(--ink-muted)] mt-1">{rm.materiality_note}</p>
          </div>
          {rm.cash_is_material && (
            <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-xs">
              <button onClick={() => setCashTab('interest')} className={`px-2.5 py-1 rounded-md cursor-pointer ${cashTab === 'interest' ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold' : 'text-[var(--ink-muted)]'}`}>Int. Inc vs Exp</button>
              <button onClick={() => setCashTab('balance')} className={`px-2.5 py-1 rounded-md cursor-pointer ${cashTab === 'balance' ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold' : 'text-[var(--ink-muted)]'}`}>Cash vs Debt</button>
            </div>
          )}
        </div>

        <p className="text-xs text-[var(--ink-muted)] leading-relaxed">{rm.explanation}</p>

        {rm.cash_is_material && (
          <>
            <EChartBox option={cashRateOption} height={240} />
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs font-mono-num">
              <MiniStat label="Cash & ST Inv" tip="cash_net_cash_yield" symbol={data.symbol} onAsk={onAskMetric} value={fmtMoney(rm.cash_and_st)} />
              <MiniStat label="Net Cash" tip="cash_net_cash_yield" symbol={data.symbol} onAsk={onAskMetric} value={fmtMoney(rm.net_cash)} />
              <MiniStat label="Implied Cash Yield" tip="cash_net_cash_yield" symbol={data.symbol} onAsk={onAskMetric} value={rm.implied_cash_yield_pct !== null ? `${rm.implied_cash_yield_pct.toFixed(2)}%` : '—'} />
              <MiniStat label="Implied Debt Cost" tip="cash_net_cash_yield" symbol={data.symbol} onAsk={onAskMetric} value={rm.implied_debt_cost_pct !== null ? `${rm.implied_debt_cost_pct.toFixed(2)}%` : '—'} />
            </div>
          </>
        )}
      </div>
    </section>
  );
};

const MiniStat: React.FC<{ label: string; value: string; sub?: string; tip?: string; symbol?: string; onAsk?: (id: string) => void }> = ({ label, value, sub, tip, symbol, onAsk }) => (
  <div className="subtle-surface p-3">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-sans inline-flex items-center">
      {label}
      {tip && <InfoTip id={tip} symbol={symbol} onAsk={onAsk} />}
    </div>
    <div className="font-mono-num text-base font-semibold text-[var(--ink-primary)] mt-0.5">{value}</div>
    {sub && <div className="text-[10px] text-[var(--ink-muted)] font-mono-num">{sub}</div>}
  </div>
);

const FlowRow: React.FC<{ label: string; val: number | null | undefined; positive?: boolean }> = ({ label, val, positive }) => {
  if (val === null || val === undefined || val === 0) return null;
  return (
    <div className="flex items-center justify-between py-1">
      <span className="font-sans text-[var(--ink-muted)]">{label}</span>
      <span className={positive ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-[var(--ink-primary)] font-medium'}>
        {fmtMoney(val, 1)}
      </span>
    </div>
  );
};

const AccRow: React.FC<{ label: React.ReactNode; value: string; tone?: string; tip?: string; symbol?: string; onAsk?: (id: string) => void }> = ({ label, value, tone, tip, symbol, onAsk }) => (
  <div className="flex items-center justify-between gap-2">
    <span className="text-[var(--ink-muted)] inline-flex items-center">{label}{tip && <InfoTip id={tip} symbol={symbol} onAsk={onAsk} />}</span>
    <span className={`font-mono-num font-semibold ${tone || 'text-[var(--ink-primary)]'}`}>{value}</span>
  </div>
);
