import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Columns2, Plus, RefreshCw, Star, Trash2 } from 'lucide-react';
import { fetchWatchlistDashboard } from '../api';
import type { WatchlistDashboardResponse } from '../types';
import { InfoTip } from './InfoTip';
import { FilterPills, SortableTh, sortRows, TableSearchInput, toggleSort, type SortState } from './TableControls';
import { clsTone, fmtPct, fmtPrice } from '../utils/format';

type WlSortKey = 'symbol' | 'price' | 'day_change_pct' | 'range_52w_pct' | 'action_zone' | 'buy_score' | 'sell_score' | 'prob_up_30d_pct' | 'target_upside_pct' | 'days_to_earnings';
type WlQuickFilter = 'all' | 'buy' | 'trim' | 'earnings';

function zoneBadgeClass(zone: string): string {
  const z = zone.toLowerCase();
  if (z.includes('exit') || z.includes('sell')) return 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35';
  if (z.includes('trim')) return 'bg-amber-500/12 text-amber-800 dark:text-amber-200 border-amber-500/35';
  if (z.includes('buy') || z.includes('accumulate')) return 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35';
  return 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] border-[var(--border-subtle)]';
}

interface Props {
  watchlist: string[];
  onAddSymbol: (sym: string) => void;
  onRemoveSymbol: (sym: string) => void;
  onSelectSymbol: (sym: string) => void;
  onOpenCompare: () => void;
  onAskMetric: (id: string) => void;
}

export const WatchlistSection: React.FC<Props> = ({
  watchlist,
  onAddSymbol,
  onRemoveSymbol,
  onSelectSymbol,
  onOpenCompare,
  onAskMetric,
}) => {
  const [data, setData] = useState<WatchlistDashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [addInput, setAddInput] = useState('');
  const [zoneFilter, setZoneFilter] = useState('all');
  const [sectorFilter, setSectorFilter] = useState('all');
  const [quickFilter, setQuickFilter] = useState<WlQuickFilter>('all');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortState<WlSortKey>>({ key: 'buy_score', dir: 'desc' });
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const wlKey = watchlist.join(',');

  const load = async (forceRefresh = false) => {
    if (pollRef.current) clearTimeout(pollRef.current);
    setLoading(true);
    try {
      const res = await fetchWatchlistDashboard(watchlist, forceRefresh);
      setData(res);
      if (res.refreshing) {
        pollRef.current = setTimeout(() => load(false), 6000);
      }
    } catch {
      // non-blocking
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load(false);
    return () => {
      if (pollRef.current) clearTimeout(pollRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wlKey]);

  const handleAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const sym = addInput.trim().toUpperCase();
    if (!sym) return;
    onAddSymbol(sym);
    setAddInput('');
  };

  const zoneOptions = useMemo(() => {
    const items = data?.items || [];
    const counts = new Map<string, number>();
    for (const it of items) counts.set(it.action_zone, (counts.get(it.action_zone) || 0) + 1);
    return [
      { key: 'all', label: 'All Zones', count: items.length },
      ...Array.from(counts.entries())
        .sort((a, b) => b[1] - a[1])
        .map(([z, c]) => ({
          key: z,
          label: z,
          count: c,
          tone: (z.toLowerCase().includes('exit') || z.toLowerCase().includes('sell') ? 'rose' : z.toLowerCase().includes('trim') ? 'amber' : z.toLowerCase().includes('buy') || z.toLowerCase().includes('accumulate') ? 'emerald' : undefined) as 'emerald' | 'rose' | 'amber' | undefined,
        })),
    ];
  }, [data?.items]);

  const sectorOptions = useMemo(() => {
    const s = new Set<string>();
    for (const it of data?.items || []) if (it.sector) s.add(it.sector);
    return Array.from(s).sort();
  }, [data?.items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (data?.items || []).filter((it) => {
      if (zoneFilter !== 'all' && it.action_zone !== zoneFilter) return false;
      if (sectorFilter !== 'all' && it.sector !== sectorFilter) return false;
      if (quickFilter === 'buy' && !it.action_zone.toLowerCase().includes('buy') && !it.action_zone.toLowerCase().includes('accumulate')) return false;
      if (quickFilter === 'trim' && !it.action_zone.toLowerCase().includes('trim') && !it.action_zone.toLowerCase().includes('exit')) return false;
      if (quickFilter === 'earnings' && (it.days_to_earnings === null || it.days_to_earnings < 0 || it.days_to_earnings > 35)) return false;
      if (q && !`${it.symbol} ${it.name} ${it.sector} ${it.action_zone}`.toLowerCase().includes(q)) return false;
      return true;
    });
    const getters: Record<WlSortKey, (x: typeof list[number]) => string | number | null | undefined> = {
      symbol: (x) => x.symbol,
      price: (x) => x.price,
      day_change_pct: (x) => x.day_change_pct,
      range_52w_pct: (x) => x.range_52w_pct,
      action_zone: (x) => x.action_zone,
      buy_score: (x) => x.buy_score,
      sell_score: (x) => x.sell_score,
      prob_up_30d_pct: (x) => x.prob_up_30d_pct,
      target_upside_pct: (x) => x.target_upside_pct,
      days_to_earnings: (x) => x.days_to_earnings,
    };
    return sortRows(list, getters[sort.key], sort.dir);
  }, [data?.items, zoneFilter, sectorFilter, quickFilter, query, sort]);

  const onSort = (k: WlSortKey) => setSort((p) => toggleSort(p, k, k === 'symbol' || k === 'action_zone' || k === 'days_to_earnings' ? 'asc' : 'desc'));

  return (
    <section className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-3">
        <div>
          <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold inline-flex items-center gap-1">
            <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400" /> Saved Radar &amp; Candidate Screening
          </span>
          <h2 className="font-serif-display text-3xl text-[var(--ink-primary)] mt-0.5 inline-flex items-center gap-1">
            My Watchlist Hub
            <InfoTip id="watchlist_hub" onAsk={onAskMetric} />
          </h2>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {data?.quote_source === 'schwab_realtime' && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30">
              ● Live Schwab Quotes ({data.realtime_quote_count})
            </span>
          )}
          {data?.refreshing && (
            <span className="px-2.5 py-1 rounded-full text-[10px] font-medium bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/25">
              Refreshing in background…
            </span>
          )}
          <button onClick={onOpenCompare} className="px-3 py-1.5 rounded-lg text-xs border border-[var(--border-subtle)] bg-[var(--bg-card)] inline-flex items-center gap-1.5 cursor-pointer">
            <Columns2 className="w-3.5 h-3.5" /> Compare Top 3
          </button>
          <button onClick={() => load(true)} className="px-3 py-1.5 rounded-lg text-xs border border-[var(--border-subtle)] bg-[var(--bg-card)] inline-flex items-center gap-1.5 cursor-pointer">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <WlStat label="Watched Tickers" value={`${data.summary.total}`} />
          <WlStat label="Buy / Accumulate" value={`${data.summary.strong_buys}`} tone="text-emerald-600 dark:text-emerald-400" />
          <WlStat label="Trim / Exit Watch" value={`${data.summary.trim_watch}`} tone="text-rose-600 dark:text-rose-400" />
          <WlStat label="Earnings ≤ 35d" value={`${data.summary.imminent_earnings}`} tone="text-amber-600 dark:text-amber-400" />
          <WlStat label="Avg Buy / Sell" value={`${data.summary.avg_buy_score} / ${data.summary.avg_sell_score}`} />
        </div>
      )}

      <div className="card-surface p-5 sm:p-6 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <form onSubmit={handleAdd} className="flex items-center gap-2">
            <input
              type="text"
              value={addInput}
              onChange={(e) => setAddInput(e.target.value.toUpperCase())}
              placeholder="Add ticker (e.g. NVDA, AVGO)…"
              className="px-3 py-1.5 rounded-lg text-xs bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] w-52 focus:outline-none focus:border-[var(--accent-gold)]"
            />
            <button type="submit" className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-amber-100 hover:bg-slate-800 inline-flex items-center gap-1 cursor-pointer">
              <Plus className="w-3.5 h-3.5" /> Add
            </button>
          </form>
          <span className="text-[11px] font-mono-num text-[var(--ink-muted)]">
            Showing {filtered.length} of {data?.items.length ?? watchlist.length}
          </span>
        </div>

        <FilterPills options={zoneOptions} value={zoneFilter} onChange={setZoneFilter} />

        <div className="flex items-center flex-wrap gap-2">
          <TableSearchInput value={query} onChange={setQuery} placeholder="Search ticker, name, sector…" className="w-full sm:w-64" />
          <select value={sectorFilter} onChange={(e) => setSectorFilter(e.target.value)} className="px-2.5 py-1 rounded-lg text-[11px] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] cursor-pointer">
            <option value="all">All Sectors</option>
            {sectorOptions.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <FilterPills
            options={[
              { key: 'all', label: 'All' },
              { key: 'buy', label: 'Buy Zones', tone: 'emerald' },
              { key: 'trim', label: 'Trim Watch', tone: 'rose' },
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
                <SortableTh label="Ticker / Company" sortKey="symbol" sort={sort} onToggle={onSort} className="py-2" />
                <SortableTh label="Price" sortKey="price" sort={sort} onToggle={onSort} align="right" className="py-2 px-2" />
                <SortableTh label="Day %" sortKey="day_change_pct" sort={sort} onToggle={onSort} align="right" className="py-2 px-2" />
                <SortableTh label="52W Pos" sortKey="range_52w_pct" sort={sort} onToggle={onSort} align="right" className="py-2 px-2" />
                <SortableTh label="Action Zone" sortKey="action_zone" sort={sort} onToggle={onSort} align="center" className="py-2 px-2" />
                <SortableTh label="Buy" sortKey="buy_score" sort={sort} onToggle={onSort} align="right" className="py-2 px-1" />
                <SortableTh label="Sell" sortKey="sell_score" sort={sort} onToggle={onSort} align="right" className="py-2 px-1" />
                <SortableTh label="30D Up%" sortKey="prob_up_30d_pct" sort={sort} onToggle={onSort} align="right" className="py-2 px-2" />
                <SortableTh label="Target %" sortKey="target_upside_pct" sort={sort} onToggle={onSort} align="right" className="py-2 px-2" />
                <SortableTh label="Earnings" sortKey="days_to_earnings" sort={sort} onToggle={onSort} align="right" className="py-2 px-2" />
                <th className="py-2 pl-2 text-right"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
              {loading && !data ? (
                <tr><td colSpan={11} className="py-8 text-center font-sans text-xs text-[var(--ink-muted)]">Loading live watchlist signals…</td></tr>
              ) : filtered.length === 0 ? (
                <tr><td colSpan={11} className="py-8 text-center font-sans text-xs text-[var(--ink-muted)]">No watched stocks match your filters. Add a ticker above!</td></tr>
              ) : (
                filtered.map((it) => (
                  <tr key={it.symbol} className="hover:bg-[var(--bg-subtle)]/50">
                    <td className="py-2 font-sans">
                      <div className="flex items-baseline flex-wrap gap-x-1.5">
                        <button onClick={() => onSelectSymbol(it.symbol)} className="font-mono-num font-bold text-[var(--ink-primary)] hover:text-[var(--accent-gold)] cursor-pointer">
                          {it.symbol} →
                        </button>
                        {it.name && it.name !== it.symbol && (
                          <span className="text-[11px] font-medium text-[var(--ink-primary)] truncate max-w-[180px]" title={it.name}>{it.name}</span>
                        )}
                      </div>
                      <div className="text-[10px] text-[var(--ink-muted)]">
                        {it.sector}
                        {it.implied_move_pct != null && <span className="ml-1.5 text-amber-700 dark:text-amber-300">· ±{it.implied_move_pct}% opts</span>}
                      </div>
                    </td>
                    <td className="py-2 px-2 text-right">{fmtPrice(it.price)}</td>
                    <td className={`py-2 px-2 text-right font-semibold ${clsTone(it.day_change_pct ?? 0)}`}>{fmtPct(it.day_change_pct)}</td>
                    <td className="py-2 px-2 text-right text-[var(--ink-muted)]">{it.range_52w_pct != null ? `${it.range_52w_pct}%` : '—'}</td>
                    <td className="py-2 px-2 text-center font-sans whitespace-nowrap">
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${zoneBadgeClass(it.action_zone)}`}>{it.action_zone}</span>
                    </td>
                    <td className="py-2 px-1 text-right text-emerald-700 dark:text-emerald-300">{it.buy_score ?? '—'}</td>
                    <td className="py-2 px-1 text-right text-rose-700 dark:text-rose-300">{it.sell_score ?? '—'}</td>
                    <td className="py-2 px-2 text-right" title={it.conviction_tier || 'Open ticker to compute TabPFN 30D'}>
                      {it.prob_up_30d_pct != null ? (
                        <span className={it.prob_up_30d_pct >= 56 ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : it.prob_up_30d_pct <= 44 ? 'text-rose-600 dark:text-rose-400 font-semibold' : 'text-[var(--ink-muted)]'}>
                          {it.prob_up_30d_pct}%
                        </span>
                      ) : (
                        <button onClick={() => onSelectSymbol(it.symbol)} className="text-[10px] font-sans text-sky-600 dark:text-sky-400 hover:underline cursor-pointer">Open</button>
                      )}
                    </td>
                    <td className={`py-2 px-2 text-right ${clsTone(it.target_upside_pct ?? 0)}`}>{fmtPct(it.target_upside_pct)}</td>
                    <td className="py-2 px-2 text-right">{it.days_to_earnings != null ? `${it.days_to_earnings}d` : '—'}</td>
                    <td className="py-2 pl-2 text-right">
                      <button onClick={() => onRemoveSymbol(it.symbol)} className="text-[var(--ink-muted)] hover:text-rose-500 cursor-pointer" title={`Remove ${it.symbol}`}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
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

const WlStat: React.FC<{ label: string; value: string; tone?: string }> = ({ label, value, tone }) => (
  <div className="card-surface px-4 py-3">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">{label}</div>
    <div className={`font-mono-num text-lg font-semibold mt-0.5 ${tone || 'text-[var(--ink-primary)]'}`}>{value}</div>
  </div>
);
