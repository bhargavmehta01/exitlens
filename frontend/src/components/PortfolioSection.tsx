import React, { useEffect, useMemo, useRef, useState } from 'react';
import type * as echarts from 'echarts';
import { AlertTriangle, Bell, CheckCircle2, Link2, RefreshCw, ShieldAlert, ShieldCheck, Trash2, Upload } from 'lucide-react';
import {
  deletePortfolioAccount,
  deleteSchwabConnection,
  fetchAlertSettings,
  fetchPortfolio,
  fetchSchwabStatus,
  importSchwabCsv,
  saveAlertSettings,
  sendTestWebhook,
  startSchwabConnect,
  syncAllSchwab,
  syncSchwabConnection,
} from '../api';
import type { AlertSettings, PortfolioDashboard, SchwabStatus } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { FilterPills, SortableTh, sortRows, TableSearchInput, toggleSort, type SortState } from './TableControls';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';

type HoldingSortKey = 'symbol' | 'shares' | 'avg_cost' | 'market_value' | 'unrealized_pl_pct' | 'action_zone' | 'buy_score' | 'sell_score' | 'days_to_earnings';
type HoldingQuickFilter = 'all' | 'winners' | 'losers' | 'earnings';
type PortfolioSubView = 'all' | 'holdings' | 'alerts' | 'tax' | 'factors' | 'connect';

function zoneBadgeClass(zone: string): string {
  const z = zone.toLowerCase();
  if (z.includes('exit') || z.includes('sell')) return 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35';
  if (z.includes('trim')) return 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/35';
  if (z.includes('buy') || z.includes('accumulate')) return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35';
  if (z.includes('unavailable')) return 'bg-slate-500/10 text-[var(--ink-muted)] border-[var(--border-subtle)]';
  return 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] border-[var(--border-subtle)]';
}

interface Props {
  dark: boolean;
  onSelectSymbol: (sym: string) => void;
  onAskMetric: (id: string) => void;
}

export const PortfolioSection: React.FC<Props> = ({ dark, onSelectSymbol, onAskMetric }) => {
  const [pf, setPf] = useState<PortfolioDashboard | null>(null);
  const [schwab, setSchwab] = useState<SchwabStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [ownerLabel, setOwnerLabel] = useState('Mine');
  const [acctName, setAcctName] = useState('Schwab Positions');
  const [schwabLabel, setSchwabLabel] = useState('Bhargav Schwab');
  const [schwabOwner, setSchwabOwner] = useState('Mine');
  const [syncingAll, setSyncingAll] = useState(false);
  const [subView, setSubView] = useState<PortfolioSubView>('all');
  const [showAlertCfg, setShowAlertCfg] = useState(false);
  const swrTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [alertCfg, setAlertCfg] = useState<AlertSettings>({
    sell_threshold: 62,
    buy_threshold: 68,
    earnings_days: 14,
    schwab_reauth_days: 2,
    tax_rate_pct: 24,
    webhook_url: '',
    enabled: true,
  });
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Holdings table filter & sort state
  const [zoneFilter, setZoneFilter] = useState<string>('all');
  const [acctFilter, setAcctFilter] = useState<string>('all');
  const [sectorFilter, setSectorFilter] = useState<string>('all');
  const [quickFilter, setQuickFilter] = useState<HoldingQuickFilter>('all');
  const [holdingQuery, setHoldingQuery] = useState('');
  const [holdingSort, setHoldingSort] = useState<SortState<HoldingSortKey>>({ key: 'market_value', dir: 'desc' });

  const actionZoneOptions = useMemo(() => {
    const hs = pf?.holdings || [];
    const counts = new Map<string, number>();
    for (const h of hs) {
      counts.set(h.action_zone, (counts.get(h.action_zone) || 0) + 1);
    }
    const toneFor = (z: string): 'emerald' | 'rose' | 'amber' | 'sky' | undefined => {
      const l = z.toLowerCase();
      if (l.includes('exit') || l.includes('sell')) return 'rose';
      if (l.includes('trim')) return 'amber';
      if (l.includes('buy') || l.includes('accumulate')) return 'emerald';
      return undefined;
    };
    return [
      { key: 'all', label: 'All Zones', count: hs.length },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([z, cnt]) => ({ key: z, label: z, count: cnt, tone: toneFor(z) })),
    ];
  }, [pf?.holdings]);

  const accountFilterOptions = useMemo(() => {
    const s = new Set<string>();
    for (const h of pf?.holdings || []) {
      for (const a of h.accounts) s.add(a);
    }
    return Array.from(s).sort();
  }, [pf?.holdings]);

  const sectorFilterOptions = useMemo(() => {
    const s = new Set<string>();
    for (const h of pf?.holdings || []) {
      if (h.sector) s.add(h.sector);
    }
    return Array.from(s).sort();
  }, [pf?.holdings]);

  const hasHoldingFilters =
    zoneFilter !== 'all' || acctFilter !== 'all' || sectorFilter !== 'all' || quickFilter !== 'all' || holdingQuery.trim() !== '';

  const filteredHoldings = useMemo(() => {
    const q = holdingQuery.trim().toLowerCase();
    const list = (pf?.holdings || []).filter((h) => {
      if (zoneFilter !== 'all' && h.action_zone !== zoneFilter) return false;
      if (acctFilter !== 'all' && !h.accounts.includes(acctFilter)) return false;
      if (sectorFilter !== 'all' && h.sector !== sectorFilter) return false;
      if (quickFilter === 'winners' && !(h.unrealized_pl_pct !== null && h.unrealized_pl_pct > 0)) return false;
      if (quickFilter === 'losers' && !(h.unrealized_pl_pct !== null && h.unrealized_pl_pct < 0)) return false;
      if (quickFilter === 'earnings' && !(h.days_to_earnings !== null && h.days_to_earnings >= 0 && h.days_to_earnings <= 35)) return false;
      if (q) {
        const hay = `${h.symbol} ${h.name} ${h.sector} ${h.accounts.join(' ')} ${h.action_zone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const getters: Record<HoldingSortKey, (h: PortfolioDashboard['holdings'][0]) => string | number | null | undefined> = {
      symbol: (h) => h.symbol,
      shares: (h) => h.shares,
      avg_cost: (h) => h.avg_cost,
      market_value: (h) => h.market_value,
      unrealized_pl_pct: (h) => h.unrealized_pl_pct,
      action_zone: (h) => h.action_zone,
      buy_score: (h) => h.buy_score,
      sell_score: (h) => h.sell_score,
      days_to_earnings: (h) => h.days_to_earnings,
    };
    return sortRows(list, getters[holdingSort.key], holdingSort.dir);
  }, [pf?.holdings, zoneFilter, acctFilter, sectorFilter, quickFilter, holdingQuery, holdingSort]);

  const onHoldingSort = (k: HoldingSortKey) => setHoldingSort((p) => toggleSort(p, k, k === 'symbol' || k === 'action_zone' || k === 'days_to_earnings' ? 'asc' : 'desc'));

  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const reload = async (forceRefresh = false) => {
    if (swrTimerRef.current) clearTimeout(swrTimerRef.current);
    setLoading(true);
    try {
      const [p, s, aCfg] = await Promise.all([
        fetchPortfolio(forceRefresh),
        fetchSchwabStatus(),
        fetchAlertSettings().catch(() => null),
      ]);
      setPf(p);
      setSchwab(s);
      if (aCfg) setAlertCfg(aCfg);
      if (p.refreshing) {
        swrTimerRef.current = setTimeout(() => reload(false), 6000);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Failed to load portfolio.');
    } finally {
      setLoading(false);
    }
  };

  const handleSyncAll = async () => {
    setSyncingAll(true);
    setMsg(null); setErr(null);
    try {
      const r = await syncAllSchwab();
      if (r.errors.length > 0) {
        setErr(r.errors.map((x) => `${x.label}: ${x.error}`).join(' · '));
      }
      setMsg(`Synced ${r.synced.length} Schwab login(s). Refreshing holdings & real-time quotes…`);
      await reload(true);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Sync all failed.');
    } finally {
      setSyncingAll(false);
    }
  };

  useEffect(() => {
    reload();
    return () => {
      if (swrTimerRef.current) clearTimeout(swrTimerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCsv = async (file: File) => {
    setMsg(null); setErr(null);
    try {
      const res = await importSchwabCsv(file, acctName, ownerLabel);
      setMsg(`Imported ${res.total_positions} positions across ${res.accounts_imported.length} account(s).`);
      await reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'CSV import failed.');
    }
  };

  const handleSchwabConnect = async () => {
    setMsg(null); setErr(null);
    try {
      const url = await startSchwabConnect(schwabLabel, schwabOwner);
      window.location.href = url;
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Schwab OAuth failed.');
    }
  };

  const handleSchwabSync = async (id: number) => {
    setMsg(null); setErr(null);
    try {
      const r = await syncSchwabConnection(id);
      setMsg(`Synced ${r.synced_accounts.length} Schwab account(s).`);
      await reload();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Sync failed.');
    }
  };

  const sectorOption = useMemo<echarts.EChartsOption>(() => {
    const sw = pf?.sector_weights || [];
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'item', valueFormatter: (v) => (typeof v === 'number' ? fmtMoney(v) : '—') },
      series: [
        {
          type: 'pie',
          radius: ['46%', '72%'],
          data: sw.map((x) => ({ name: x.sector, value: x.value })),
          label: { color: textColor, fontSize: 11, formatter: '{b}\n{d}%' },
        },
      ],
    };
  }, [pf?.sector_weights, textColor]);

  const optOption = useMemo<echarts.EChartsOption>(() => {
    const alloc = pf?.optimizer?.allocation || [];
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 48, right: 16, top: 34, bottom: alloc.length > 10 ? 52 : 28 },
      xAxis: { type: 'category', data: alloc.map((a) => a.symbol), axisLabel: { color: textColor, fontSize: 10, interval: 0, rotate: alloc.length > 10 ? 35 : 0 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridColor } } },
      series: [
        { name: 'Current %', type: 'bar', data: alloc.map((a) => a.current_pct), itemStyle: { color: dark ? '#475569' : '#1e293b', borderRadius: [4, 4, 0, 0] } },
        { name: 'Optimal % (Max Sharpe)', type: 'bar', data: alloc.map((a) => a.optimal_pct), itemStyle: { color: '#10b981', borderRadius: [4, 4, 0, 0] } },
      ],
    };
  }, [pf?.optimizer, dark, textColor, gridColor]);

  if (loading && !pf) {
    return <div className="card-surface p-8 text-center text-xs text-[var(--ink-muted)] font-mono-num">Loading your private portfolio &amp; live Fulcrum scores…</div>;
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
        <div>
          <span className="text-[11px] uppercase tracking-[0.14em] text-emerald-600 dark:text-emerald-400 font-semibold inline-flex items-center gap-1">
            <ShieldCheck className="w-3.5 h-3.5" /> Private · Only Visible to Your Account
          </span>
          <h2 className="font-serif-display text-3xl text-[var(--ink-primary)] mt-0.5">
            My Household Portfolio (Schwab 3-Account Hub)
          </h2>
        </div>
        <div className="flex items-center gap-2 flex-wrap self-start">
          {pf?.refreshing && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/25">
              Syncing latest quotes in background…
            </span>
          )}
          {pf?.quote_source === 'schwab_realtime' && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
              ● Live Schwab Quotes ({pf.realtime_quote_count})
            </span>
          )}
          {(schwab?.connections || []).length > 0 && (
            <button onClick={handleSyncAll} disabled={syncingAll} className="px-3 py-1.5 rounded-lg text-xs border border-emerald-500/40 bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 inline-flex items-center gap-1.5 cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${syncingAll ? 'animate-spin' : ''}`} /> {syncingAll ? 'Syncing…' : 'Sync All Schwab'}
            </button>
          )}
          <button onClick={() => reload(true)} className="px-3 py-1.5 rounded-lg text-xs border border-[var(--border-subtle)] bg-[var(--bg-card)] inline-flex items-center gap-1.5 cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {msg && <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-800 dark:text-emerald-200 flex items-center gap-2"><CheckCircle2 className="w-4 h-4" />{msg}</div>}
      {err && <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-700 dark:text-rose-300 flex items-center gap-2"><AlertTriangle className="w-4 h-4" />{err}</div>}

      {/* Macro Liquidity Posture Strip */}
      {pf?.liquidity_regime && (
        <div className="card-surface px-4 py-3 flex items-center justify-between flex-wrap gap-3 text-xs border-l-4 border-l-sky-500">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="font-semibold text-[var(--ink-primary)] inline-flex items-center">
              US Net Liquidity Regime:
              <InfoTip id="liq_net_liquidity" onAsk={onAskMetric} />
            </span>
            <span className={`px-2.5 py-0.5 rounded-full font-mono-num font-bold border ${
              pf.liquidity_regime.score_100 >= 65
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                : pf.liquidity_regime.score_100 >= 45
                  ? 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/30'
                  : 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
            }`}>
              {pf.liquidity_regime.score_100}/100 · {pf.liquidity_regime.cycle_phase}
            </span>
            <span className="text-[var(--ink-muted)]">{pf.liquidity_regime.portfolio_tilt}</span>
          </div>
          <div className="font-mono-num text-[11px] text-[var(--ink-muted)] flex items-center gap-3">
            {pf.liquidity_regime.net_liq_t != null && <span>Net Liq: <strong className="text-[var(--ink-primary)]">${pf.liquidity_regime.net_liq_t.toFixed(2)}T</strong></span>}
            {pf.liquidity_regime.chg_13w_b != null && <span>13W: <strong className={clsTone(pf.liquidity_regime.chg_13w_b)}>{pf.liquidity_regime.chg_13w_b > 0 ? '+' : ''}${pf.liquidity_regime.chg_13w_b.toFixed(0)}B</strong></span>}
            {pf.liquidity_regime.move != null && <span>^MOVE: <strong className="text-[var(--ink-primary)]">{pf.liquidity_regime.move.toFixed(1)}</strong></span>}
          </div>
        </div>
      )}

      {/* Summary Cards */}
      {pf && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <Stat label="Total Value" tip="pf_total_value" onAsk={onAskMetric} value={fmtMoney(pf.summary.total_value)} />
            <Stat label="Unrealized P&L" tip="pf_unrealized_pl" onAsk={onAskMetric} value={fmtMoney(pf.summary.unrealized_pl)} sub={fmtPct(pf.summary.unrealized_pl_pct)} tone={clsTone(pf.summary.unrealized_pl)} />
            <Stat label="Cash Reserve" tip="pf_cash_reserve" onAsk={onAskMetric} value={fmtMoney(pf.summary.cash_value)} sub={`${pf.summary.cash_pct}% of total`} />
            <Stat label="Top-3 Concentration" tip="portfolio_concentration" onAsk={onAskMetric} value={`${pf.summary.top3_pct}%`} sub={`Top-1: ${pf.summary.top1_pct}%`} />
            <Stat label="Portfolio Vol / Sharpe" tip="portfolio_vol_sharpe" onAsk={onAskMetric} value={pf.optimizer.available ? `${pf.optimizer.portfolio_vol_pct}% / ${pf.optimizer.portfolio_sharpe}` : '—'} />
            <Stat label="Imminent Earnings" tip="imminent_earnings" onAsk={onAskMetric} value={`${pf.summary.imminent_earnings_count}`} sub="holdings ≤35d" />
          </div>

          {/* Quick Sub-View Tabs — puts Alerts & Wash-Sale Guard 1 click away at the top */}
          <div className="flex items-center gap-1.5 flex-wrap pt-1">
            {([
              { key: 'all', label: 'All Sections' },
              { key: 'holdings', label: `Holdings (${pf.holdings.length})` },
              { key: 'alerts', label: `Alerts & Watchdog (${(pf.alerts || []).length})` },
              { key: 'tax', label: `Tax & Wash-Sale (${pf.tax_guard?.wash_sale_hazards?.length || 0})` },
              { key: 'factors', label: 'FF5 Factors & Optimizer' },
              { key: 'connect', label: 'Schwab Connect' },
            ] as { key: PortfolioSubView; label: string }[]).map((v) => (
              <button
                key={v.key}
                type="button"
                onClick={() => setSubView(v.key)}
                className={`px-3 py-1 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                  subView === v.key
                    ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-semibold'
                    : 'bg-[var(--bg-card)] text-[var(--ink-muted)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {v.label}
              </button>
            ))}
          </div>

          {subView === 'all' && ((pf.alerts || []).length > 0 || (pf.tax_guard?.wash_sale_hazards?.length || 0) > 0) && (
            <div className="subtle-surface px-4 py-2.5 flex items-center justify-between flex-wrap gap-2 text-xs border-l-4 border-l-amber-500">
              <div className="flex items-center gap-2 flex-wrap">
                <Bell className="w-3.5 h-3.5 text-amber-500" />
                <span>
                  <strong className="text-[var(--ink-primary)]">{(pf.alerts || []).length} active alert{(pf.alerts || []).length === 1 ? '' : 's'}</strong>
                  {' '}· <strong className="text-[var(--ink-primary)]">{pf.tax_guard?.wash_sale_hazards?.length || 0} wash-sale overlap{(pf.tax_guard?.wash_sale_hazards?.length || 0) === 1 ? '' : 's'}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setSubView('alerts')} className="px-2.5 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] font-medium cursor-pointer">
                  Open Alerts &amp; Webhook →
                </button>
                <button type="button" onClick={() => setSubView('tax')} className="px-2.5 py-1 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[11px] font-medium cursor-pointer">
                  Open Tax &amp; Wash-Sale →
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Import / Connect Cards: Schwab CSV + Official OAuth2 API */}
      {(subView === 'all' || subView === 'connect') && (
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Instant Schwab CSV Import */}
        <div className="card-surface p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Upload className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Schwab Positions CSV (Instant)</h3>
          </div>
          <p className="text-xs text-[var(--ink-muted)]">
            Works immediately today with single-account or multi-account <strong>&ldquo;All Accounts&rdquo;</strong> CSV exports from Schwab.com → Accounts → Positions → Export.
          </p>
          <div className="grid grid-cols-2 gap-2.5 text-xs">
            <input value={acctName} onChange={(e) => setAcctName(e.target.value)} placeholder="Account label" className="px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
            <select value={ownerLabel} onChange={(e) => setOwnerLabel(e.target.value)} className="px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]">
              <option value="Mine">Mine</option>
              <option value="Wife">Wife</option>
              <option value="Joint">Joint</option>
              <option value="Family">Family (All)</option>
            </select>
          </div>
          <input ref={fileRef} type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => e.target.files?.[0] && handleCsv(e.target.files[0])} />
          <button onClick={() => fileRef.current?.click()} className="w-full py-2.5 rounded-xl text-xs font-semibold bg-slate-900 text-amber-100 hover:bg-slate-800 cursor-pointer inline-flex items-center justify-center gap-1.5">
            <Upload className="w-3.5 h-3.5" /> Upload Schwab CSV
          </button>
        </div>

        {/* Official Schwab Trader API OAuth2 */}
        <div className="card-surface p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Link2 className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Official Schwab API (Live Sync)</h3>
            </div>
            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${schwab?.configured ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' : 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30'}`}>
              {schwab?.configured ? 'Ready' : 'Keys Needed'}
            </span>
          </div>

          {schwab?.configured ? (
            <>
              <p className="text-xs text-[var(--ink-muted)]">
                Add both your login and your wife&apos;s login separately to sync all 3 accounts automatically (Schwab requires 1-click re-auth every 7 days).
              </p>
              <div className="grid grid-cols-2 gap-2.5 text-xs">
                <input value={schwabLabel} onChange={(e) => setSchwabLabel(e.target.value)} placeholder="Connection label" className="px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
                <select value={schwabOwner} onChange={(e) => setSchwabOwner(e.target.value)} className="px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]">
                  <option value="Mine">Mine</option>
                  <option value="Wife">Wife</option>
                  <option value="Joint">Joint</option>
                </select>
              </div>
              <button onClick={handleSchwabConnect} className="w-full py-2.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer">
                Connect Schwab Login (OAuth2)
              </button>
            </>
          ) : (
            <div className="subtle-surface p-3 text-[11px] text-[var(--ink-muted)] space-y-1">
              <div><strong className="text-[var(--ink-primary)]">To enable live Schwab API sync:</strong></div>
              <div>1. Register a free app at <code className="font-mono-num">developer.schwab.com</code> (Accounts &amp; Trading Production).</div>
              <div>2. Set callback URL to <code className="font-mono-num">{schwab?.callback_url}</code>.</div>
              <div>3. Add <code className="font-mono-num">SCHWAB_APP_KEY</code> &amp; <code className="font-mono-num">SCHWAB_APP_SECRET</code> to <code className="font-mono-num">/opt/stocks/.env</code>.</div>
            </div>
          )}

          {(schwab?.connections || []).length > 0 && (
            <div className="space-y-1.5 pt-2 border-t border-[var(--border-subtle)]">
              {schwab!.connections.map((c) => {
                const expiring = c.days_until_reauth <= 2;
                return (
                  <div key={c.id} className={`flex items-center justify-between text-xs subtle-surface px-3 py-2 ${expiring ? 'border border-amber-500/40' : ''}`}>
                    <div>
                      <strong>{c.label}</strong> <span className="text-[var(--ink-muted)]">({c.owner_label})</span>
                      <div className={`text-[10px] font-mono-num ${expiring ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-[var(--ink-muted)]'}`}>
                        {c.days_until_reauth <= 0 ? 'Session expired — click Reconnect' : `${c.days_until_reauth}d left before 7-day re-auth`}
                      </div>
                    </div>
                    <div className="flex gap-1.5">
                      <button onClick={() => handleSchwabSync(c.id)} className="px-2 py-1 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] cursor-pointer text-[11px]">Sync</button>
                      <button
                        onClick={async () => {
                          setMsg(null); setErr(null);
                          try {
                            const u = await startSchwabConnect(c.label, c.owner_label);
                            window.location.href = u;
                          } catch (e) {
                            setErr(e instanceof Error ? e.message : 'Reconnect failed.');
                          }
                        }}
                        className="px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700 cursor-pointer text-[11px]"
                      >
                        Reconnect
                      </button>
                      <button onClick={async () => { await deleteSchwabConnection(c.id); reload(true); }} className="p-1 text-rose-500 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      )}

      {/* Connected Accounts Strip */}
      {(subView === 'all' || subView === 'connect' || subView === 'holdings') && (pf?.accounts || []).length > 0 && (
        <div className="flex gap-2.5 flex-wrap">
          {pf!.accounts.map((a) => (
            <div key={a.id} className="subtle-surface px-3.5 py-2 text-xs flex items-center gap-3">
              <div>
                <div className="font-semibold text-[var(--ink-primary)]">{a.account_name} <span className="text-[var(--accent-gold)]">· {a.owner_label}</span></div>
                <div className="text-[10px] font-mono-num text-[var(--ink-muted)]">Cash: {fmtMoney(a.cash_balance)} · {a.provider}</div>
              </div>
              <button onClick={async () => { await deletePortfolioAccount(a.id); reload(true); }} className="text-[var(--ink-muted)] hover:text-rose-500 cursor-pointer" title="Remove account">
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Combined Holdings Table */}
      {(pf?.holdings || []).length > 0 && (
        <>
          {(subView === 'all' || subView === 'holdings') && (
          <div className="card-surface p-5 sm:p-6 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Combined Holdings × Live Fulcrum Signals
                <InfoTip id="pf_combined_holdings" onAsk={onAskMetric} />
              </h3>
              <div className="flex items-center gap-2 text-[11px] font-mono-num text-[var(--ink-muted)]">
                <span>Showing {filteredHoldings.length} of {pf!.holdings.length}</span>
                {hasHoldingFilters && (
                  <button
                    type="button"
                    onClick={() => {
                      setZoneFilter('all');
                      setAcctFilter('all');
                      setSectorFilter('all');
                      setQuickFilter('all');
                      setHoldingQuery('');
                    }}
                    className="font-sans text-[11px] font-medium text-[var(--accent-gold)] hover:underline cursor-pointer"
                  >
                    Clear filters
                  </button>
                )}
              </div>
            </div>

            {/* Action Zone Filter Pills */}
            <FilterPills options={actionZoneOptions} value={zoneFilter} onChange={setZoneFilter} />

            {/* Search, Account, Sector & Quick Filters */}
            <div className="flex items-center flex-wrap gap-2">
              <TableSearchInput
                value={holdingQuery}
                onChange={setHoldingQuery}
                placeholder="Search ticker, name, account, sector…"
                className="w-full sm:w-64"
              />
              <select
                value={acctFilter}
                onChange={(e) => setAcctFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg text-[11px] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] cursor-pointer max-w-[220px]"
              >
                <option value="all">All Accounts</option>
                {accountFilterOptions.map((a) => (
                  <option key={a} value={a}>{a}</option>
                ))}
              </select>
              <select
                value={sectorFilter}
                onChange={(e) => setSectorFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg text-[11px] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] cursor-pointer"
              >
                <option value="all">All Sectors</option>
                {sectorFilterOptions.map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <FilterPills
                options={[
                  { key: 'all', label: 'All' },
                  { key: 'winners', label: 'Winners (+)', tone: 'emerald' },
                  { key: 'losers', label: 'Losers (−)', tone: 'rose' },
                  { key: 'earnings', label: 'Earnings ≤35d', tone: 'amber' },
                ]}
                value={quickFilter}
                onChange={setQuickFilter}
              />
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-[10px] text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                    <SortableTh label="Ticker / Accounts" sortKey="symbol" sort={holdingSort} onToggle={onHoldingSort} className="py-2" />
                    <SortableTh label="Shares" sortKey="shares" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 px-2" />
                    <SortableTh label="Avg Cost" sortKey="avg_cost" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 px-2" />
                    <SortableTh label="Value (Wt%)" sortKey="market_value" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 px-2" />
                    <SortableTh label="P&L %" sortKey="unrealized_pl_pct" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 px-2" />
                    <SortableTh label="Action Zone" sortKey="action_zone" sort={holdingSort} onToggle={onHoldingSort} align="center" className="py-2 px-2" />
                    <SortableTh label="Buy" sortKey="buy_score" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 px-1" />
                    <SortableTh label="Sell" sortKey="sell_score" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 px-1" />
                    <SortableTh label="Earnings" sortKey="days_to_earnings" sort={holdingSort} onToggle={onHoldingSort} align="right" className="py-2 pl-2" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
                  {filteredHoldings.length === 0 ? (
                    <tr>
                      <td colSpan={9} className="py-6 text-center font-sans text-xs text-[var(--ink-muted)]">
                        No holdings match your current filters.
                      </td>
                    </tr>
                  ) : (
                    filteredHoldings.map((h) => (
                      <tr key={h.symbol} className="hover:bg-[var(--bg-subtle)]/50">
                        <td className="py-2 font-sans">
                          <div className="flex items-baseline flex-wrap gap-x-1.5">
                            <button onClick={() => onSelectSymbol(h.symbol)} className="font-mono-num font-bold text-[var(--ink-primary)] hover:text-[var(--accent-gold)] cursor-pointer">
                              {h.symbol} →
                            </button>
                            {h.name && h.name !== h.symbol && (
                              <span className="text-[11px] font-medium text-[var(--ink-primary)] truncate max-w-[200px]" title={h.name}>
                                {h.name}
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-[var(--ink-muted)]">{h.sector} · {h.accounts.join(', ')}</div>
                        </td>
                        <td className="py-2 px-2 text-right">{h.shares}</td>
                        <td className="py-2 px-2 text-right">{fmtPrice(h.avg_cost)}</td>
                        <td className="py-2 px-2 text-right">{fmtMoney(h.market_value)} <span className="text-[var(--ink-muted)]">({h.weight_pct}%)</span></td>
                        <td className={`py-2 px-2 text-right font-semibold ${clsTone(h.unrealized_pl_pct)}`}>{fmtPct(h.unrealized_pl_pct)}</td>
                        <td className="py-2 px-2 text-center font-sans whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${zoneBadgeClass(h.action_zone)}`}>{h.action_zone}</span>
                        </td>
                        <td className="py-2 px-1 text-right text-emerald-700 dark:text-emerald-300">{h.buy_score ?? '—'}</td>
                        <td className="py-2 px-1 text-right text-rose-700 dark:text-rose-300">{h.sell_score ?? '—'}</td>
                        <td className="py-2 pl-2 text-right">{h.days_to_earnings !== null && h.days_to_earnings !== undefined ? `${h.days_to_earnings}d` : '—'}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}

          {/* Sector Allocation & PyPortfolioOpt */}
          {(subView === 'all' || subView === 'factors') && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <div className="lg:col-span-5 card-surface p-5 sm:p-6">
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)] mb-2">
                Sector Exposure
                <InfoTip id="sector_exposure" onAsk={onAskMetric} />
              </h3>
              <EChartBox option={sectorOption} height={250} />
            </div>

            <div className="lg:col-span-7 card-surface p-5 sm:p-6 space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                  Optimal Weights vs Current
                  <InfoTip id="pyportfolioopt" onAsk={onAskMetric} />
                </h3>
                {pf!.optimizer.available && (
                  <span className="text-[11px] font-mono-num text-[var(--ink-muted)]">
                    Covering {pf!.optimizer.included_count ?? pf!.optimizer.allocation?.length ?? 0} holdings · Sharpe: {pf!.optimizer.portfolio_sharpe} → <strong className="text-emerald-600 dark:text-emerald-400">{pf!.optimizer.optimal_sharpe}</strong> · Vol: {pf!.optimizer.portfolio_vol_pct}% → {pf!.optimizer.optimal_vol_pct}%
                  </span>
                )}
              </div>
              {pf!.optimizer.available ? (
                <>
                  <EChartBox option={optOption} height={260} />
                  {(pf!.optimizer.high_correlation_pairs || []).length > 0 && (
                    <div className="text-[11px] subtle-surface p-3 text-[var(--ink-muted)]">
                      <strong className="text-amber-600 dark:text-amber-400">High-overlap pairs (r ≥ 0.72):</strong>{' '}
                      {pf!.optimizer.high_correlation_pairs!.map((p) => `${p.a}↔${p.b} (${p.corr})`).join(' · ')}
                    </div>
                  )}
                </>
              ) : (
                <div className="text-xs text-[var(--ink-muted)] py-10">Add at least 2 equity holdings to run risk &amp; correlation optimization.</div>
              )}
            </div>
          </div>
          )}

          {/* Fama-French 5-Factor + Momentum Attribution */}
          {(subView === 'all' || subView === 'factors') && pf?.factors?.available && (
            <div className="card-surface p-5 sm:p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                    Fama-French 5-Factor + Momentum Attribution
                    <InfoTip id="ff5_attribution" onAsk={onAskMetric} />
                  </h3>
                  <p className="text-xs text-[var(--ink-muted)]">
                    {pf.factors.data_source} · {pf.factors.n_days} trading days ({pf.factors.date_range})
                  </p>
                </div>
                <div className="flex items-center gap-3 font-mono-num text-xs">
                  <span className="inline-flex items-center">
                    Ann. Alpha: <strong className={`ml-1 ${clsTone(pf.factors.ann_alpha_pct ?? 0)}`}>{(pf.factors.ann_alpha_pct ?? 0) > 0 ? '+' : ''}{pf.factors.ann_alpha_pct}%</strong>
                    <InfoTip id="ff5_alpha" onAsk={onAskMetric} />
                  </span>
                  <span>R²: <strong>{Math.round((pf.factors.r_squared ?? 0) * 100)}%</strong></span>
                  {pf.factors.gold_corr != null && (
                    <span>GLD r: <strong>{pf.factors.gold_corr}</strong></span>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
                {(pf.factors.factors || []).map((f) => (
                  <div key={f.key} className={`subtle-surface p-3 border ${f.significant ? 'border-amber-500/35' : 'border-transparent'}`} title={f.interpretation}>
                    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">{f.key}</div>
                    <div className={`font-mono-num text-lg font-bold mt-0.5 ${f.beta >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
                      {f.beta > 0 ? '+' : ''}{f.beta.toFixed(2)}
                    </div>
                    <div className="text-[10px] font-mono-num text-[var(--ink-muted)]">t={f.t_stat} {f.significant ? '★' : ''}</div>
                  </div>
                ))}
              </div>
              {(pf.factors.crowding_warnings || []).length > 0 && (
                <div className="subtle-surface p-3 text-[11px] space-y-1 border-l-4 border-l-amber-500">
                  <div className="font-semibold text-amber-700 dark:text-amber-300">Hidden Factor Crowding Warnings</div>
                  {pf.factors.crowding_warnings!.map((w, i) => (
                    <div key={i} className="text-[var(--ink-muted)]">• {w}</div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Automated Alerts & Watchdog + Tax-Loss / Cross-Account Wash-Sale Guard */}
          {(subView === 'all' || subView === 'alerts' || subView === 'tax') && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            {/* Alerts & Webhook Watchdog */}
            {(subView === 'all' || subView === 'alerts') && (
            <div className={`${subView === 'alerts' ? 'lg:col-span-12' : 'lg:col-span-6'} card-surface p-5 sm:p-6 space-y-3`}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Bell className="w-4 h-4 text-[var(--accent-gold)]" />
                  <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                    Alerts &amp; Watchdog ({(pf?.alerts || []).length})
                    <InfoTip id="alerts_watchdog" onAsk={onAskMetric} />
                  </h3>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAlertCfg((v) => !v)}
                  className="px-2.5 py-1 rounded-lg text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] cursor-pointer"
                >
                  {showAlertCfg ? 'Hide Settings' : 'Configure Webhook'}
                </button>
              </div>

              {showAlertCfg && (
                <div className="subtle-surface p-3.5 space-y-2.5 text-xs">
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <label className="space-y-0.5"><span className="text-[10px] text-[var(--ink-muted)]">Sell ≥</span><input type="number" value={alertCfg.sell_threshold} onChange={(e) => setAlertCfg({ ...alertCfg, sell_threshold: Number(e.target.value) })} className="w-full px-2 py-1 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono-num" /></label>
                    <label className="space-y-0.5"><span className="text-[10px] text-[var(--ink-muted)]">Buy ≥</span><input type="number" value={alertCfg.buy_threshold} onChange={(e) => setAlertCfg({ ...alertCfg, buy_threshold: Number(e.target.value) })} className="w-full px-2 py-1 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono-num" /></label>
                    <label className="space-y-0.5"><span className="text-[10px] text-[var(--ink-muted)]">Earnings ≤d</span><input type="number" value={alertCfg.earnings_days} onChange={(e) => setAlertCfg({ ...alertCfg, earnings_days: Number(e.target.value) })} className="w-full px-2 py-1 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono-num" /></label>
                    <label className="space-y-0.5"><span className="text-[10px] text-[var(--ink-muted)]">Tax Rate %</span><input type="number" value={alertCfg.tax_rate_pct} onChange={(e) => setAlertCfg({ ...alertCfg, tax_rate_pct: Number(e.target.value) })} className="w-full px-2 py-1 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] font-mono-num" /></label>
                  </div>
                  <input
                    type="url"
                    value={alertCfg.webhook_url}
                    onChange={(e) => setAlertCfg({ ...alertCfg, webhook_url: e.target.value })}
                    placeholder="Discord, Slack, or https://ntfy.sh/your-topic webhook URL"
                    className="w-full px-2.5 py-1.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
                  />
                  <div className="flex gap-2 flex-wrap">
                    <button
                      type="button"
                      onClick={async () => {
                        setMsg(null); setErr(null);
                        try {
                          const saved = await saveAlertSettings(alertCfg);
                          setAlertCfg(saved);
                          setMsg('Alert thresholds & webhook saved.');
                          await reload(true);
                        } catch (e) { setErr(e instanceof Error ? e.message : 'Save failed.'); }
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-900 text-amber-100 text-[11px] font-semibold cursor-pointer"
                    >
                      Save Settings
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        setMsg(null); setErr(null);
                        try {
                          await sendTestWebhook(alertCfg);
                          setMsg('Test alert sent to your webhook!');
                        } catch (e) { setErr(e instanceof Error ? e.message : 'Test webhook failed.'); }
                      }}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[11px] cursor-pointer"
                    >
                      Send Test Alert
                    </button>
                  </div>
                </div>
              )}

              {(pf?.alerts || []).length === 0 ? (
                <div className="text-xs text-[var(--ink-muted)] py-4">All clear — no holdings currently trigger your thresholds.</div>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                  {pf!.alerts!.map((a) => (
                    <div key={a.key} className={`subtle-surface px-3 py-2 text-xs border-l-4 ${a.severity === 'high' ? 'border-l-rose-500' : a.severity === 'medium' ? 'border-l-amber-500' : 'border-l-emerald-500'}`}>
                      <div className="flex items-center justify-between gap-2">
                        <strong className="text-[var(--ink-primary)]">{a.symbol ? <button onClick={() => onSelectSymbol(a.symbol!)} className="hover:text-[var(--accent-gold)] cursor-pointer">{a.title}</button> : a.title}</strong>
                        <span className="text-[9px] uppercase font-mono-num text-[var(--ink-muted)]">{a.category}</span>
                      </div>
                      <div className="text-[11px] text-[var(--ink-muted)] mt-0.5">{a.detail}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
            )}

            {/* Tax-Loss Harvesting & Cross-Account Wash-Sale Guard */}
            {(subView === 'all' || subView === 'tax') && (
            <div className={`${subView === 'tax' ? 'lg:col-span-12' : 'lg:col-span-6'} card-surface p-5 sm:p-6 space-y-3`}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-amber-500" />
                  <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                    Tax-Loss &amp; Wash-Sale Guard
                    <InfoTip id="tax_wash_sale" onAsk={onAskMetric} />
                  </h3>
                </div>
                {pf?.tax_guard && (
                  <span className="text-[11px] font-mono-num text-[var(--ink-muted)]">
                    Harvestable: <strong className="text-rose-600 dark:text-rose-400">{fmtMoney(-pf.tax_guard.total_harvestable_loss)}</strong> (~{fmtMoney(pf.tax_guard.est_total_tax_offset)} tax offset)
                  </span>
                )}
              </div>

              {pf?.tax_guard && (
                <div className="space-y-3 text-xs">
                  {pf.tax_guard.wash_sale_hazards.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[10px] uppercase tracking-wider font-semibold text-amber-700 dark:text-amber-300">
                        Cross-Account Wash-Sale Overlaps ({pf.tax_guard.wash_sale_hazards.length})
                      </div>
                      {pf.tax_guard.wash_sale_hazards.map((wz) => (
                        <div key={wz.symbol} className={`subtle-surface px-3 py-2 border-l-4 ${wz.severity === 'high' ? 'border-l-rose-500' : 'border-l-amber-500'}`}>
                          <div className="flex items-center justify-between gap-2">
                            <button onClick={() => onSelectSymbol(wz.symbol)} className="font-mono-num font-bold text-[var(--ink-primary)] hover:text-[var(--accent-gold)] cursor-pointer">{wz.symbol}</button>
                            <span className="text-[10px] font-semibold uppercase text-rose-600 dark:text-rose-400">{wz.severity}</span>
                          </div>
                          <div className="text-[10px] text-[var(--ink-muted)]">{wz.reason}</div>
                          <div className="text-[10px] text-[var(--ink-muted)] truncate">{wz.accounts.join(' · ')}</div>
                        </div>
                      ))}
                    </div>
                  )}

                  {pf.tax_guard.harvest_candidates.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="text-[10px] uppercase tracking-wider font-semibold text-[var(--ink-muted)]">
                        Unrealized Loss Lots (est. @ {pf.tax_guard.tax_rate_pct}% tax rate)
                      </div>
                      <div className="max-h-40 overflow-y-auto space-y-1 pr-1">
                        {pf.tax_guard.harvest_candidates.slice(0, 8).map((hc, idx) => (
                          <div key={`${hc.symbol}-${idx}`} className="subtle-surface px-3 py-1.5 flex items-center justify-between gap-2">
                            <div>
                              <span className="font-mono-num font-bold text-[var(--ink-primary)]">{hc.symbol}</span>
                              <span className="ml-1.5 text-[10px] text-[var(--ink-muted)]">{hc.account_name}</span>
                              {hc.wash_sale_risk && <span className="ml-1.5 px-1.5 py-0.5 rounded text-[9px] bg-amber-500/20 text-amber-800 dark:text-amber-200">Wash Risk</span>}
                            </div>
                            <div className="font-mono-num text-right">
                              <span className="text-rose-600 dark:text-rose-400 font-semibold">{fmtMoney(hc.unrealized_loss)}</span>
                              <span className="ml-1.5 text-[10px] text-emerald-600 dark:text-emerald-400">+{fmtMoney(hc.est_tax_offset)}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : (
                    <div className="text-xs text-[var(--ink-muted)]">No unrealized loss lots ≥ $50 detected.</div>
                  )}
                  <div className="text-[10px] text-[var(--ink-muted)]">{pf.tax_guard.note}</div>
                </div>
              )}
            </div>
            )}
          </div>
          )}
        </>
      )}
    </section>
  );
};

const Stat: React.FC<{ label: string; value: string; sub?: string; tone?: string; tip?: string; onAsk?: (id: string) => void }> = ({ label, value, sub, tone, tip, onAsk }) => (
  <div className="card-surface px-4 py-3">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
      {label}
      {tip && <InfoTip id={tip} onAsk={onAsk} />}
    </div>
    <div className={`font-mono-num text-lg font-semibold mt-0.5 ${tone || 'text-[var(--ink-primary)]'}`}>{value}</div>
    {sub && <div className="text-[10px] text-[var(--ink-muted)] font-mono-num">{sub}</div>}
  </div>
);
