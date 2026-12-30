import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Flame,
  Landmark,
  Layers,
  MessageSquare,
  Newspaper,
  ShieldAlert,
} from 'lucide-react';
import { fetchRecentCongressTrades } from '../api';
import type { AnalysisResponse, PoliticianTrade } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { FilterPills, SortableTh, sortRows, TableSearchInput, toggleSort, type SortState } from './TableControls';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';

type InsiderSortKey = 'date' | 'owner' | 'code' | 'price' | 'value_usd';
type PolSortKey = 'tx_date' | 'politician' | 'tx_type' | 'value_usd';
type PolExtraFilter = 'all' | 'late' | 'House' | 'Senate';
type AnomFilter = 'all' | 'accumulation' | 'distribution' | 'volatility_shock';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
  onAskMetric?: (id: string) => void;
  onSelectTicker?: (symbol: string) => void;
}

type CongressFilter = 'all' | 'buy' | 'sell' | 'D' | 'R';

export const EarningsBacklogSection: React.FC<Props> = ({ data, dark, onAskMetric, onSelectTicker }) => {
  const { earnings_playbook: ep, unclaimed_revenue: ur, insiders, anomalies, news, news_sentiment, politicians } = data;
  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';
  const [polFilter, setPolFilter] = useState<CongressFilter>('all');
  const [polExtra, setPolExtra] = useState<PolExtraFilter>('all');
  const [polQuery, setPolQuery] = useState('');
  const [polSort, setPolSort] = useState<SortState<PolSortKey>>({ key: 'tx_date', dir: 'desc' });
  const [showAllMarket, setShowAllMarket] = useState(false);
  const [allMarketLoading, setAllMarketLoading] = useState(false);
  const [allMarketTrades, setAllMarketTrades] = useState<PoliticianTrade[] | null>(null);
  const [allMarketError, setAllMarketError] = useState<string | null>(null);
  const [allMarketQuery, setAllMarketQuery] = useState('');
  const [allMarketFilter, setAllMarketFilter] = useState<CongressFilter>('all');

  // Form 4 Insider filters
  const [insType, setInsType] = useState<'all' | 'P' | 'S'>('all');
  const [insMinVal, setInsMinVal] = useState<number>(0);
  const [insQuery, setInsQuery] = useState('');
  const [insSort, setInsSort] = useState<SortState<InsiderSortKey>>({ key: 'date', dir: 'desc' });

  // ML Anomaly filter
  const [anomFilter, setAnomFilter] = useState<AnomFilter>('all');

  const toggleAllMarket = async () => {
    const next = !showAllMarket;
    setShowAllMarket(next);
    if (next && !allMarketTrades && !allMarketLoading) {
      setAllMarketLoading(true);
      setAllMarketError(null);
      try {
        const res = await fetchRecentCongressTrades(20);
        setAllMarketTrades(res.trades || []);
      } catch (e) {
        setAllMarketError(e instanceof Error ? e.message : 'Unable to load latest filings.');
      } finally {
        setAllMarketLoading(false);
      }
    }
  };

  const filteredInsiders = useMemo(() => {
    const q = insQuery.trim().toLowerCase();
    const list = (insiders.transactions || []).filter((tx) => {
      if (insType !== 'all' && tx.code !== insType) return false;
      if (insMinVal > 0 && (tx.value_usd || 0) < insMinVal) return false;
      if (q && !`${tx.owner} ${tx.title} ${tx.date}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const getters: Record<InsiderSortKey, (tx: AnalysisResponse['insiders']['transactions'][0]) => string | number | null | undefined> = {
      date: (tx) => tx.date,
      owner: (tx) => tx.owner,
      code: (tx) => tx.code,
      price: (tx) => tx.price,
      value_usd: (tx) => tx.value_usd,
    };
    return sortRows(list, getters[insSort.key], insSort.dir);
  }, [insiders.transactions, insType, insMinVal, insQuery, insSort]);

  const filteredAnomalies = useMemo(() => {
    const list = anomalies.anomalies || [];
    if (anomFilter === 'all') return list.slice(0, 12);
    return list.filter((a) => a.kind === anomFilter).slice(0, 12);
  }, [anomalies.anomalies, anomFilter]);

  const filteredAllMarket = useMemo(() => {
    const q = allMarketQuery.trim().toLowerCase();
    return (allMarketTrades || []).filter((t) => {
      if (allMarketFilter === 'buy' && t.tx_type !== 'buy') return false;
      if (allMarketFilter === 'sell' && t.tx_type !== 'sell') return false;
      if (allMarketFilter === 'D' && t.party !== 'D') return false;
      if (allMarketFilter === 'R' && t.party !== 'R') return false;
      if (q && !`${t.ticker} ${t.politician} ${t.state} ${t.committees.join(' ')}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [allMarketTrades, allMarketFilter, allMarketQuery]);

  const filteredPolTrades = useMemo(() => {
    const q = polQuery.trim().toLowerCase();
    const list = (politicians?.transactions || []).filter((t) => {
      if (polFilter === 'buy' && t.tx_type !== 'buy') return false;
      if (polFilter === 'sell' && t.tx_type !== 'sell') return false;
      if (polFilter === 'D' && t.party !== 'D') return false;
      if (polFilter === 'R' && t.party !== 'R') return false;
      if (polExtra === 'late' && !t.late_filing) return false;
      if (polExtra === 'House' && t.chamber !== 'House') return false;
      if (polExtra === 'Senate' && t.chamber !== 'Senate') return false;
      if (q && !`${t.politician} ${t.state} ${t.chamber} ${t.committees.join(' ')} ${t.tx_date}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const getters: Record<PolSortKey, (tx: PoliticianTrade) => string | number | null | undefined> = {
      tx_date: (tx) => tx.tx_date,
      politician: (tx) => tx.politician,
      tx_type: (tx) => tx.tx_type,
      value_usd: (tx) => tx.value_usd,
    };
    return sortRows(list, getters[polSort.key], polSort.dir);
  }, [politicians?.transactions, polFilter, polExtra, polQuery, polSort]);

  const backlogChartOption = useMemo<echarts.EChartsOption>(() => {
    const rows = ur.series || [];
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', backgroundColor: dark ? '#0f172a' : '#fff', textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 48, top: 38, bottom: 32 },
      xAxis: { type: 'category', data: rows.map((r) => r.label), axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: [
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v}M`) }, splitLine: { lineStyle: { color: gridColor } } },
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { show: false } },
      ],
      series: [
        ...(ur.has_rpo ? [{ name: 'RPO Order Book ($M)', type: 'bar' as const, data: rows.map((r) => (r.rpo !== null ? +(r.rpo / 1e6).toFixed(1) : null)), itemStyle: { color: '#c69749', borderRadius: [4, 4, 0, 0] } }] : []),
        { name: 'Deferred Rev ($M)', type: 'bar', data: rows.map((r) => (r.deferred_revenue !== null ? +(r.deferred_revenue / 1e6).toFixed(1) : null)), itemStyle: { color: dark ? '#334155' : '#1e293b', borderRadius: [4, 4, 0, 0] } },
        { name: 'Rev YoY %', type: 'line', yAxisIndex: 1, data: rows.map((r) => r.rev_yoy_pct), lineStyle: { width: 2, color: '#38bdf8' } },
        { name: ur.has_rpo ? 'RPO YoY %' : 'Deferred YoY %', type: 'line', yAxisIndex: 1, data: rows.map((r) => (ur.has_rpo ? r.rpo_yoy_pct : r.deferred_yoy_pct)), lineStyle: { width: 2.2, color: '#10b981', type: 'dashed' } },
      ],
    };
  }, [ur, dark, textColor, gridColor]);

  const earningsChartOption = useMemo<echarts.EChartsOption>(() => {
    const evs = ep.events.slice(-12);
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 48, right: 20, top: 38, bottom: 32 },
      xAxis: { type: 'category', data: evs.map((e) => e.date.slice(0, 7)), axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridColor } } },
      series: [
        { name: 'Pre-10D Run-Up', type: 'bar', data: evs.map((e) => e.pre_10d_pct), itemStyle: { color: '#64748b' } },
        { name: 'Post-1D Gap', type: 'bar', data: evs.map((e) => e.post_1d_pct), itemStyle: { color: '#c69749' } },
        { name: 'Post-5D Drift', type: 'bar', data: evs.map((e) => e.post_5d_pct), itemStyle: { color: '#10b981' } },
      ],
    };
  }, [ep.events, textColor, gridColor]);

  const insiderBadge = insiders.signal.includes('buy')
    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
    : insiders.signal.includes('sell')
      ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35'
      : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]';

  return (
    <section className="space-y-6">
      {/* Row 1: Order Book (RPO) prioritized + Historical Earnings */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              Order Book (RPO) &amp; Book-to-Bill
              <InfoTip id="rpo" symbol={data.symbol} onAsk={onAskMetric} />
              <InfoTip id="book_to_bill" symbol={data.symbol} onAsk={onAskMetric} />
            </h3>
          </div>
          <div className={`rounded-xl border p-3 text-xs ${ur.verdict === 'building' ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-800 dark:text-emerald-200' : ur.verdict === 'decelerating' ? 'bg-rose-500/12 border-rose-500/35 text-rose-800 dark:text-rose-200' : 'subtle-surface'}`}>
            <div className="font-semibold flex items-center gap-1.5">
              {ur.verdict === 'building' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              {ur.headline}
            </div>
            <p className="mt-1 opacity-90">{ur.explanation}</p>
          </div>
          {ur.available && ur.latest && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
                <Pill label="RPO Order Book" tip="rpo_order_book" symbol={data.symbol} onAsk={onAskMetric} value={ur.latest.rpo ? fmtMoney(ur.latest.rpo) : '—'} sub={fmtPct(ur.latest.rpo_yoy_pct)} />
                <Pill label="Deferred Rev" tip="deferred_rev" symbol={data.symbol} onAsk={onAskMetric} value={fmtMoney(ur.latest.deferred_revenue)} sub={fmtPct(ur.latest.deferred_yoy_pct)} />
                <Pill label="Book-to-Bill" tip="book_to_bill" symbol={data.symbol} onAsk={onAskMetric} value={ur.latest.book_to_bill_x ? `${ur.latest.book_to_bill_x.toFixed(2)}x` : '—'} sub="Billings/Rev" />
                <Pill label="Backlog Cover" tip="backlog_coverage" symbol={data.symbol} onAsk={onAskMetric} value={ur.latest.backlog_coverage_x ? `${ur.latest.backlog_coverage_x.toFixed(2)}x` : '—'} sub="of Q rev" />
              </div>
              <EChartBox option={backlogChartOption} height={240} />
            </>
          )}
        </div>

        <div className="card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Historical Earnings Playbook
                <InfoTip id="earnings_playbook" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">Pre-10D run-up vs post-earnings T+1D gap &amp; T+5D drift</p>
            </div>
            {ep.summary.sell_the_news_flag && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                Sell-the-News Pattern
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
            <Pill label="Beat Rate" tip="earn_beat_rate" symbol={data.symbol} onAsk={onAskMetric} value={ep.summary.beat_rate_pct !== null ? `${ep.summary.beat_rate_pct}%` : '—'} />
            <Pill label="Avg Pre-10D" tip="earn_pre10d" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ep.summary.avg_pre_10d_pct)} tone={clsTone(ep.summary.avg_pre_10d_pct)} />
            <Pill label="Avg Beat T+1" tip="earn_post1d" symbol={data.symbol} onAsk={onAskMetric} value={fmtPct(ep.summary.avg_beat_post_1d_pct)} tone={clsTone(ep.summary.avg_beat_post_1d_pct)} />
            <Pill label="10th-pct Gap" tip="earn_10pct_gap" symbol={data.symbol} onAsk={onAskMetric} value={ep.summary.worst_10pct_gap_pct !== null ? `-${ep.summary.worst_10pct_gap_pct}%` : '—'} />
          </div>
          <EChartBox option={earningsChartOption} height={240} />
        </div>
      </div>

      {/* Row 1.5: Options Implied Move & Skew + SEC 8-K Earnings Release Management Tone */}
      {(data.options_flow?.available || data.earnings_tone?.available) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {data.options_flow?.available && (() => {
            const opt = data.options_flow!;
            return (
              <div id="options-flow" className="card-surface p-5 sm:p-6 space-y-3 scroll-mt-24">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                      Options Implied Move &amp; Skew
                      <InfoTip id="options_implied_move" symbol={data.symbol} onAsk={onAskMetric} />
                    </h3>
                    <p className="text-xs text-[var(--ink-muted)]">
                      {opt.expiration} ({opt.dte} DTE{opt.is_earnings_expiration ? ' · Earnings Exp.' : ''}) · ATM ${opt.atm_strike} Straddle ${opt.atm_straddle}
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                    (opt.iv_hv_ratio ?? 1) >= 1.3
                      ? 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/30'
                      : (opt.iv_hv_ratio ?? 1) <= 0.85
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] border-[var(--border-subtle)]'
                  }`}>
                    {opt.iv_regime}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
                  <Pill label="Implied Move" tip="options_implied_move" symbol={data.symbol} onAsk={onAskMetric} value={`±${opt.implied_move_pct}%`} sub={`$${opt.expected_low}–$${opt.expected_high}`} />
                  <Pill label="ATM IV / HV" tip="options_iv_hv" symbol={data.symbol} onAsk={onAskMetric} value={opt.atm_iv_pct != null ? `${opt.atm_iv_pct}%` : '—'} sub={opt.iv_hv_ratio != null ? `${opt.iv_hv_ratio.toFixed(2)}× vs ${opt.hv30_pct}% HV` : '—'} />
                  <Pill label="P/C OI · Skew" tip="options_pc_skew" symbol={data.symbol} onAsk={onAskMetric} value={opt.put_call_oi_ratio != null ? `${opt.put_call_oi_ratio.toFixed(2)}×` : '—'} sub={opt.skew_25d_pct != null ? `Skew ${opt.skew_25d_pct > 0 ? '+' : ''}${opt.skew_25d_pct}pp` : '—'} />
                  <Pill label="Max Pain" tip="options_implied_move" symbol={data.symbol} onAsk={onAskMetric} value={opt.max_pain_strike != null ? `$${opt.max_pain_strike}` : '—'} sub={`P/C Vol ${opt.put_call_vol_ratio ?? '—'}×`} />
                </div>
                <p className="text-xs text-[var(--ink-muted)] subtle-surface px-3 py-2">{opt.signal_summary}</p>
              </div>
            );
          })()}

          {data.earnings_tone?.available && (() => {
            const et = data.earnings_tone!;
            return (
              <div id="earnings-tone" className="card-surface p-5 sm:p-6 space-y-3 scroll-mt-24">
                <div className="flex items-start justify-between gap-2 flex-wrap">
                  <div>
                    <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                      8-K Earnings Release &amp; Guidance Tone
                      <InfoTip id="sec_8k_tone" symbol={data.symbol} onAsk={onAskMetric} />
                    </h3>
                    <p className="text-xs text-[var(--ink-muted)]">
                      {et.latest_date}{et.prior_date ? ` vs ${et.prior_date}` : ''} · {et.engine === 'finbert_wsp' ? 'FinBERT WSP' : 'Lexicon Fallback'}
                      {et.latest_url && (
                        <> · <a href={et.latest_url} target="_blank" rel="noreferrer" className="text-[var(--accent-gold)] hover:underline">Exhibit 99.1 ↗</a></>
                      )}
                    </p>
                  </div>
                  <span className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                    (et.latest_tone_100 ?? 0) >= 25
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                      : (et.latest_tone_100 ?? 0) < 0
                      ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                      : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] border-[var(--border-subtle)]'
                  }`}>
                    {et.guidance_posture}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs font-mono-num">
                  <Pill label="Latest Tone" tip="sec_8k_tone" symbol={data.symbol} onAsk={onAskMetric} value={`${(et.latest_tone_100 ?? 0) > 0 ? '+' : ''}${et.latest_tone_100}`} tone={clsTone(et.latest_tone_100 ?? 0)} />
                  <Pill label="Prior Quarter" tip="sec_8k_tone" symbol={data.symbol} onAsk={onAskMetric} value={et.prior_tone_100 != null ? `${et.prior_tone_100 > 0 ? '+' : ''}${et.prior_tone_100}` : '—'} />
                  <Pill label="QoQ Shift" tip="sec_8k_tone" symbol={data.symbol} onAsk={onAskMetric} value={et.qoq_delta != null ? `${et.qoq_delta > 0 ? '+' : ''}${et.qoq_delta}` : '—'} tone={clsTone(et.qoq_delta ?? 0)} />
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1 text-[11px]">
                  {(et.quotes || []).slice(0, 5).map((q, idx) => (
                    <div key={idx} className="subtle-surface px-3 py-2 flex items-start justify-between gap-2">
                      <div className="text-[var(--ink-primary)] line-clamp-2">
                        <span className="font-mono text-[9px] uppercase text-[var(--accent-gold)] mr-1.5">{q.kind === 'guidance' ? 'Outlook' : 'Exec'}</span>
                        {q.text}
                      </div>
                      <span className={`shrink-0 px-1.5 py-0.5 rounded text-[9px] font-semibold capitalize ${
                        q.label === 'positive'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : q.label === 'negative'
                          ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                          : 'bg-slate-500/15 text-slate-700 dark:text-slate-300'
                      }`}>{q.label}</span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* Row 2: SEC Form 4 Open-Market Insider Trading + ML Anomalies (surpriver) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-start justify-between flex-wrap gap-2">
            <div>
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                  SEC Form 4 Insider Trading
                  <InfoTip id="form4_insiders" symbol={data.symbol} onAsk={onAskMetric} />
                </h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">{insiders.summary}</p>
            </div>
            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border capitalize ${insiderBadge}`}>
              {insiders.signal.replace('_', ' ')}
            </span>
          </div>

          {insiders.transactions.length > 0 ? (
            <>
              <div className="flex items-center flex-wrap gap-2">
                <TableSearchInput value={insQuery} onChange={setInsQuery} placeholder="Search insider or title…" className="w-44" />
                <FilterPills
                  options={[
                    { key: 'all', label: 'All', count: insiders.transactions.length },
                    { key: 'P', label: 'Buy (P)', count: insiders.transactions.filter((t) => t.code === 'P').length, tone: 'emerald' },
                    { key: 'S', label: 'Sell (S)', count: insiders.transactions.filter((t) => t.code === 'S').length, tone: 'rose' },
                  ]}
                  value={insType}
                  onChange={setInsType}
                />
                <select
                  value={insMinVal}
                  onChange={(e) => setInsMinVal(Number(e.target.value))}
                  className="px-2 py-1 rounded-lg text-[11px] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] cursor-pointer"
                >
                  <option value={0}>Any Value</option>
                  <option value={100000}>≥ $100K</option>
                  <option value={1000000}>≥ $1M</option>
                </select>
                <span className="ml-auto text-[10px] font-mono-num text-[var(--ink-muted)]">
                  {filteredInsiders.length}/{insiders.transactions.length}
                </span>
              </div>
              <div className="overflow-x-auto max-h-72 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[var(--bg-card)]">
                    <tr className="text-[10px] text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                      <SortableTh label="Date" sortKey="date" sort={insSort} onToggle={(k) => setInsSort((p) => toggleSort(p, k, 'desc'))} className="py-2" />
                      <SortableTh label="Insider" sortKey="owner" sort={insSort} onToggle={(k) => setInsSort((p) => toggleSort(p, k, 'asc'))} className="py-2 px-2" />
                      <SortableTh label="Type" sortKey="code" sort={insSort} onToggle={(k) => setInsSort((p) => toggleSort(p, k, 'asc'))} align="center" className="py-2 px-2" />
                      <SortableTh label="Price" sortKey="price" sort={insSort} onToggle={(k) => setInsSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                      <SortableTh label="Value" sortKey="value_usd" sort={insSort} onToggle={(k) => setInsSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 pl-2" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
                    {filteredInsiders.length === 0 ? (
                      <tr><td colSpan={5} className="py-4 text-center font-sans text-[var(--ink-muted)]">No Form 4 trades match filters.</td></tr>
                    ) : (
                      filteredInsiders.map((tx, idx) => (
                        <tr key={idx}>
                          <td className="py-2 text-[var(--ink-muted)]">{tx.date}</td>
                          <td className="py-2 px-2 font-sans">
                            <div className="font-medium text-[var(--ink-primary)] truncate max-w-[180px]">{tx.owner}</div>
                            <div className="text-[10px] text-[var(--ink-muted)] truncate max-w-[180px]">{tx.title}</div>
                          </td>
                          <td className="py-2 px-2 text-center">
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${tx.code === 'P' ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'}`}>
                              {tx.type}
                            </span>
                          </td>
                          <td className="py-2 px-2 text-right">{fmtPrice(tx.price)}</td>
                          <td className="py-2 pl-2 text-right font-semibold">{fmtMoney(tx.value_usd, 1)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <div className="text-xs text-[var(--ink-muted)] py-6">No open-market Form 4 purchases or sales in recent filings.</div>
          )}
        </div>

        <div className="lg:col-span-5 card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-500" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                ML Volume Anomalies
                <InfoTip id="ml_anomalies" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>
            <span className="font-mono-num text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
              {anomalies.recent_count_30d} in last 30d
            </span>
          </div>
          <p className="text-[11px] text-[var(--ink-muted)]">Isolation Forest spikes (inspired by surpriver) flagging unusual institutional flow</p>
          <FilterPills
            options={[
              { key: 'all', label: 'All', count: anomalies.anomalies.length },
              { key: 'accumulation', label: 'Accum.', count: anomalies.anomalies.filter((a) => a.kind === 'accumulation').length, tone: 'sky' },
              { key: 'distribution', label: 'Distrib.', count: anomalies.anomalies.filter((a) => a.kind === 'distribution').length, tone: 'amber' },
              { key: 'volatility_shock', label: 'Vol Shock', count: anomalies.anomalies.filter((a) => a.kind === 'volatility_shock').length },
            ]}
            value={anomFilter}
            onChange={setAnomFilter}
          />
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {filteredAnomalies.map((a, i) => (
              <div key={i} className="subtle-surface px-3 py-2 flex items-center justify-between text-xs font-mono-num">
                <div>
                  <span className="text-[var(--ink-primary)] font-semibold">{a.date}</span>
                  <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] capitalize ${a.kind === 'accumulation' ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300' : a.kind === 'distribution' ? 'bg-orange-500/15 text-orange-600 dark:text-orange-300' : 'bg-purple-500/15 text-purple-600 dark:text-purple-300'}`}>
                    {a.kind.replace('_', ' ')}
                  </span>
                </div>
                <div className="text-right">
                  <span className={clsTone(a.ret_1d_pct)}>{fmtPct(a.ret_1d_pct)}</span>
                  <span className="text-[var(--ink-muted)] ml-2 text-[10px]">z={a.vol_zscore}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Row 3: Capitol Hill (US Congress) Trading & Reddit/Community Radar */}
      {politicians && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-7 card-surface p-5 sm:p-6 space-y-3">
            <div className="flex items-start justify-between flex-wrap gap-2">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Landmark className="w-4 h-4 text-[var(--accent-gold)]" />
                  <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                    US Congress &amp; Politician Trades
                    <InfoTip id="politician_trades" symbol={data.symbol} onAsk={onAskMetric} />
                  </h3>
                </div>
                <p className="text-xs text-[var(--ink-muted)] mt-0.5">{politicians.summary}</p>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <span
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold border capitalize ${
                    politicians.signal.includes('buying')
                      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                      : politicians.signal.includes('selling')
                        ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35'
                        : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]'
                  }`}
                >
                  {politicians.signal.replace('_', ' ')}
                </span>
                <button
                  type="button"
                  onClick={toggleAllMarket}
                  className="px-2.5 py-1 rounded-full text-[11px] font-medium border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--ink-primary)] hover:border-[var(--accent-gold)]/60 inline-flex items-center gap-1 cursor-pointer transition"
                >
                  Latest All-Market
                  {showAllMarket ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
              </div>
            </div>

            {showAllMarket && (
              <div className="subtle-surface p-3 space-y-2 border border-[var(--accent-gold)]/30">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[var(--ink-primary)]">Latest Disclosed Trades Across All Stocks</span>
                  <span className="text-[var(--ink-muted)]">Click any ticker to analyze</span>
                </div>
                {allMarketLoading && <div className="text-xs text-[var(--ink-muted)] py-2">Loading recent STOCK Act disclosures…</div>}
                {allMarketError && <div className="text-xs text-rose-500 py-1">{allMarketError}</div>}
                {!allMarketLoading && !allMarketError && allMarketTrades && (
                  <>
                    <div className="flex items-center flex-wrap gap-2">
                      <TableSearchInput value={allMarketQuery} onChange={setAllMarketQuery} placeholder="Filter ticker or member…" className="w-44" />
                      <FilterPills
                        options={[
                          { key: 'all', label: 'All' },
                          { key: 'buy', label: 'Buys', tone: 'emerald' },
                          { key: 'sell', label: 'Sells', tone: 'rose' },
                          { key: 'D', label: 'Dem', tone: 'sky' },
                          { key: 'R', label: 'Rep', tone: 'rose' },
                        ]}
                        value={allMarketFilter}
                        onChange={setAllMarketFilter}
                      />
                    </div>
                    <div className="max-h-52 overflow-y-auto divide-y divide-[var(--border-subtle)] text-xs">
                      {filteredAllMarket.map((t, i) => (
                      <div key={t.tx_id ?? i} className="py-1.5 flex items-center justify-between gap-2">
                        <div className="min-w-0 flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onSelectTicker?.(t.ticker)}
                            className="font-mono-num font-semibold text-[var(--accent-gold)] hover:underline cursor-pointer shrink-0"
                          >
                            {t.ticker}
                          </button>
                          <span className="truncate text-[var(--ink-primary)]">{t.politician}</span>
                          <span
                            className={`px-1.5 py-0.2 rounded text-[9px] font-bold shrink-0 ${
                              t.party === 'D'
                                ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                : t.party === 'R'
                                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                  : 'bg-[var(--bg-card)] text-[var(--ink-muted)]'
                            }`}
                          >
                            {t.party}-{t.state}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 shrink-0 font-mono-num text-[11px]">
                          <span className={`font-semibold uppercase ${t.tx_type === 'buy' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                            {t.tx_type}
                          </span>
                          <span className="text-[var(--ink-primary)]">{t.size_label}</span>
                          <span className="text-[var(--ink-muted)] text-[10px] hidden sm:inline">{t.tx_date}</span>
                        </div>
                      </div>
                    ))}
                    </div>
                  </>
                )}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
              <Pill
                label="12M Buys / Sells"
                tip="pol_buys_sells"
                symbol={data.symbol}
                onAsk={onAskMetric}
                value={`${politicians.recent_12m_buys} / ${politicians.recent_12m_sells}`}
                sub={`${politicians.unique_buyers_12m}B · ${politicians.unique_sellers_12m}S members`}
              />
              <Pill
                label="12M Est. Volume"
                tip="pol_volume"
                symbol={data.symbol}
                onAsk={onAskMetric}
                value={fmtMoney(politicians.recent_12m_buy_usd, 0)}
                sub={`vs ${fmtMoney(politicians.recent_12m_sell_usd, 0)} sold`}
              />
              <Pill
                label="Party Split (12M)"
                tip="pol_party_split"
                symbol={data.symbol}
                onAsk={onAskMetric}
                value={`D ${politicians.dem_buys_12m}/${politicians.dem_sells_12m} · R ${politicians.rep_buys_12m}/${politicians.rep_sells_12m}`}
                sub={politicians.bipartisan_buying ? 'Bipartisan Buying' : politicians.bipartisan_selling ? 'Bipartisan Selling' : 'B/S count'}
                tone={politicians.bipartisan_buying ? 'text-emerald-600 dark:text-emerald-400' : politicians.bipartisan_selling ? 'text-rose-600 dark:text-rose-400' : undefined}
              />
              <Pill
                label="Avg Filing Lag"
                tip="pol_filing_lag"
                symbol={data.symbol}
                onAsk={onAskMetric}
                value={politicians.avg_reporting_gap_days !== null ? `${politicians.avg_reporting_gap_days.toFixed(0)}d` : '—'}
                sub={politicians.late_filings_12m > 0 ? `${politicians.late_filings_12m} late (>45d)` : 'On-time'}
                tone={politicians.late_filings_12m > 0 ? 'text-amber-600 dark:text-amber-400' : undefined}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-[11px]">
                  {([
                    ['all', 'All'],
                    ['buy', 'Buys'],
                    ['sell', 'Sells'],
                    ['D', 'Dem'],
                    ['R', 'Rep'],
                  ] as [CongressFilter, string][]).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setPolFilter(key)}
                      className={`px-2.5 py-1 rounded-md cursor-pointer transition ${
                        polFilter === key
                          ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm'
                          : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {politicians.issuer_stats?.count_trades ? (
                  <span className="text-[10px] font-mono-num text-[var(--ink-muted)]">
                    Showing {filteredPolTrades.length} · All-time: {politicians.issuer_stats.count_trades} trades
                  </span>
                ) : null}
              </div>
              <div className="flex items-center flex-wrap gap-2">
                <TableSearchInput value={polQuery} onChange={setPolQuery} placeholder="Search member, state, committee…" className="w-52" />
                <FilterPills
                  options={[
                    { key: 'all', label: 'All Filings' },
                    { key: 'late', label: 'Late >45d', tone: 'amber' },
                    { key: 'House', label: 'House' },
                    { key: 'Senate', label: 'Senate' },
                  ]}
                  value={polExtra}
                  onChange={setPolExtra}
                />
              </div>
            </div>

            {filteredPolTrades.length > 0 ? (
              <div className="overflow-x-auto max-h-80 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[var(--bg-card)] z-10">
                    <tr className="text-[10px] text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                      <SortableTh label="Trade Date" sortKey="tx_date" sort={polSort} onToggle={(k) => setPolSort((p) => toggleSort(p, k, 'desc'))} className="py-2" />
                      <SortableTh label="Member / Committees" sortKey="politician" sort={polSort} onToggle={(k) => setPolSort((p) => toggleSort(p, k, 'asc'))} className="py-2 px-2" />
                      <SortableTh label="Action" sortKey="tx_type" sort={polSort} onToggle={(k) => setPolSort((p) => toggleSort(p, k, 'asc'))} align="center" className="py-2 px-2" />
                      <SortableTh label="Est. Bracket" sortKey="value_usd" sort={polSort} onToggle={(k) => setPolSort((p) => toggleSort(p, k, 'desc'))} align="right" className="py-2 px-2" />
                      <th className="text-right py-2 pl-2 uppercase tracking-wider">PTR</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
                    {filteredPolTrades.map((tx, idx) => (
                      <tr key={tx.tx_id ?? idx}>
                        <td className="py-2 whitespace-nowrap">
                          <div className="text-[var(--ink-primary)]">{tx.tx_date || '—'}</div>
                          <div className="text-[10px] flex items-center gap-1">
                            <span className="text-[var(--ink-muted)]">
                              {tx.reporting_gap_days !== null ? `+${tx.reporting_gap_days}d` : '—'}
                            </span>
                            {tx.late_filing && (
                              <span className="px-1 rounded bg-amber-500/20 text-amber-700 dark:text-amber-300 font-semibold text-[9px]">
                                LATE
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-2 font-sans">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-medium text-[var(--ink-primary)]">{tx.politician}</span>
                            <span
                              className={`px-1.5 py-0.2 rounded text-[9px] font-bold ${
                                tx.party === 'D'
                                  ? 'bg-sky-500/15 text-sky-700 dark:text-sky-300'
                                  : tx.party === 'R'
                                    ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                                    : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                              }`}
                            >
                              {tx.party}
                            </span>
                            <span className="text-[10px] text-[var(--ink-muted)]">
                              {tx.chamber} · {tx.state}
                            </span>
                          </div>
                          {tx.committees.length > 0 && (
                            <div className="flex items-center gap-1 flex-wrap mt-0.5">
                              {tx.committees.map((c, ci) => (
                                <span
                                  key={ci}
                                  className="px-1.5 py-0.2 rounded bg-[var(--bg-subtle)] text-[9px] text-[var(--ink-muted)] border border-[var(--border-subtle)] truncate max-w-[190px]"
                                >
                                  {c}
                                </span>
                              ))}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-center whitespace-nowrap">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase ${
                              tx.tx_type === 'buy'
                                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
                                : tx.tx_type === 'sell'
                                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300'
                                  : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)]'
                            }`}
                          >
                            {tx.tx_type}
                          </span>
                          <div className="text-[9px] text-[var(--ink-muted)] font-sans mt-0.5">{tx.owner}</div>
                        </td>
                        <td className="py-2 px-2 text-right whitespace-nowrap font-semibold text-[var(--ink-primary)]">
                          {tx.size_label}
                        </td>
                        <td className="py-2 pl-2 text-right whitespace-nowrap">
                          {tx.filing_url ? (
                            <a
                              href={tx.filing_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-0.5 text-[10px] text-[var(--accent-gold)] hover:underline font-sans font-semibold"
                            >
                              PDF <ExternalLink className="w-3 h-3" />
                            </a>
                          ) : (
                            <span className="text-[var(--ink-muted)]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-xs text-[var(--ink-muted)] py-6">
                No matching US Congress STOCK Act trades found for {data.symbol} under this filter.
              </div>
            )}
          </div>

          <div className="lg:col-span-5 card-surface p-5 sm:p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Flame className="w-4 h-4 text-orange-500" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Reddit &amp; Community Radar
                <InfoTip id="reddit_buzz" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>

            {/* ApeWisdom Reddit Buzz Box */}
            <div className="subtle-surface p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center gap-1">
                  <MessageSquare className="w-3.5 h-3.5 text-orange-500" /> Reddit Ticker Buzz (ApeWisdom)
                  <InfoTip id="reddit_buzz" symbol={data.symbol} onAsk={onAskMetric} />
                </span>
                {politicians.reddit_buzz.in_top_300 && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-orange-500/15 text-orange-700 dark:text-orange-300 font-mono-num">
                    Trending Top 300
                  </span>
                )}
              </div>
              {politicians.reddit_buzz.in_top_300 ? (
                <div className="grid grid-cols-3 gap-2 font-mono-num text-xs">
                  <div>
                    <div className="text-[10px] text-[var(--ink-muted)] font-sans">Rank</div>
                    <div className="text-base font-semibold text-[var(--ink-primary)]">
                      #{politicians.reddit_buzz.rank}
                    </div>
                    {politicians.reddit_buzz.rank_change_24h !== null && (
                      <div className={`text-[10px] ${politicians.reddit_buzz.rank_change_24h >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                        {politicians.reddit_buzz.rank_change_24h >= 0 ? `↑${politicians.reddit_buzz.rank_change_24h}` : `↓${Math.abs(politicians.reddit_buzz.rank_change_24h)}`} 24h
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--ink-muted)] font-sans">Mentions (24h)</div>
                    <div className="text-base font-semibold text-[var(--ink-primary)]">
                      {politicians.reddit_buzz.mentions}
                    </div>
                    {politicians.reddit_buzz.mentions_change_24h !== null && (
                      <div className={`text-[10px] ${politicians.reddit_buzz.mentions_change_24h >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-[var(--ink-muted)]'}`}>
                        {politicians.reddit_buzz.mentions_change_24h >= 0 ? '+' : ''}{politicians.reddit_buzz.mentions_change_24h} vs prior
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="text-[10px] text-[var(--ink-muted)] font-sans">Upvotes</div>
                    <div className="text-base font-semibold text-[var(--ink-primary)]">
                      {politicians.reddit_buzz.upvotes}
                    </div>
                    <div className="text-[10px] text-[var(--ink-muted)]">24h total</div>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-[var(--ink-muted)]">
                  Outside Reddit Top 300 trending tickers right now — relatively quiet retail crowd attention.
                </div>
              )}
              <div className="text-[10px] text-[var(--ink-muted)] leading-snug">{politicians.reddit_buzz.source}</div>
            </div>

            {/* 1-Click Community & Tracker Spots */}
            <div className="space-y-1.5">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">
                1-Click Reddit &amp; Politician Trackers ({data.symbol})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {politicians.spots.map((spot) => (
                  <a
                    key={spot.label}
                    href={spot.url}
                    target="_blank"
                    rel="noreferrer"
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border inline-flex items-center gap-1 transition hover:scale-[1.02] ${
                      spot.category === 'Reddit'
                        ? 'bg-orange-500/10 border-orange-500/30 text-orange-700 dark:text-orange-300 hover:bg-orange-500/20'
                        : 'bg-[var(--accent-gold-soft)] border-[var(--accent-gold)]/35 text-[var(--ink-primary)] hover:border-[var(--accent-gold)]'
                    }`}
                  >
                    {spot.label}
                    <ExternalLink className="w-2.5 h-2.5 opacity-70" />
                  </a>
                ))}
              </div>
            </div>

            {/* Congress & Lawmaker News */}
            <div className="space-y-2">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">
                Congress &amp; Lawmaker Headlines
              </div>
              {politicians.congress_news.length > 0 ? (
                <div className="space-y-1.5 max-h-52 overflow-y-auto">
                  {politicians.congress_news.slice(0, 5).map((item, idx) => (
                    <a
                      key={idx}
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className="subtle-surface px-3 py-2 hover:border-[var(--accent-gold)]/50 transition flex items-start justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-[var(--ink-primary)] leading-snug">{item.title}</div>
                        <div className="text-[10px] text-[var(--ink-muted)] font-mono-num mt-0.5">
                          {item.source}{item.date ? ` · ${item.date}` : ''}
                        </div>
                      </div>
                      <ExternalLink className="w-3 h-3 shrink-0 opacity-40 mt-0.5" />
                    </a>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[var(--ink-muted)]">No recent lawmaker trade headlines found for {data.symbol}.</div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* News with Financial Sentiment Scoring */}
      <div className="card-surface p-5 sm:p-6">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Newspaper className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              Recent Catalysts &amp; Headline Sentiment
              <InfoTip id="news_sentiment" symbol={data.symbol} onAsk={onAskMetric} />
            </h3>
          </div>
          {news_sentiment && (
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border font-mono-num ${
              news_sentiment.label === 'Bullish'
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                : news_sentiment.label === 'Bearish'
                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                  : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]'
            }`}>
              {news_sentiment.label} ({news_sentiment.score_100 > 0 ? '+' : ''}{news_sentiment.score_100}) · {news_sentiment.positive_count}+ / {news_sentiment.negative_count}−
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {news.slice(0, 6).map((n, i) => (
            <a key={i} href={n.url || '#'} target="_blank" rel="noreferrer" className="subtle-surface p-3 hover:border-[var(--accent-gold)]/50 transition flex items-start justify-between gap-2 text-xs">
              <div>
                <div className="font-medium text-[var(--ink-primary)] leading-snug">{n.title}</div>
                <div className="text-[10px] text-[var(--ink-muted)] mt-1 font-mono-num flex items-center gap-2">
                  <span>{n.publisher} {n.date ? `· ${n.date}` : ''}</span>
                  {n.sentiment && n.sentiment !== 'neutral' && (
                    <span className={`px-1.5 rounded uppercase text-[9px] font-semibold ${n.sentiment === 'positive' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
                      {n.sentiment}
                    </span>
                  )}
                </div>
              </div>
              <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-40" />
            </a>
          ))}
        </div>
      </div>
    </section>
  );
};

const Pill: React.FC<{ label: string; value: string; sub?: string; tone?: string; tip?: string; symbol?: string; onAsk?: (id: string) => void }> = ({ label, value, sub, tone, tip, symbol, onAsk }) => (
  <div className="subtle-surface px-3 py-2">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-sans inline-flex items-center">{label}{tip && <InfoTip id={tip} symbol={symbol} onAsk={onAsk} />}</div>
    <div className={`font-mono-num text-sm font-semibold mt-0.5 ${tone || 'text-[var(--ink-primary)]'}`}>{value}</div>
    {sub && <div className="font-mono-num text-[10px] text-[var(--ink-muted)]">{sub}</div>}
  </div>
);
