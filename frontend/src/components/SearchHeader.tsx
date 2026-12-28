import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Bookmark,
  Flame,
  HelpCircle,
  Landmark,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  Search,
  Star,
  Sun,
  Target,
  TrendingDown,
  TrendingUp,
  User,
  X,
} from 'lucide-react';
import { searchStocks } from '../api';
import type { AuthUser, SearchResult, TopBuysResponse, TrendingCategoryKey, TrendingResponse } from '../types';

type StripTab = 'watchlist' | 'top_buys' | TrendingCategoryKey;

const STRIP_TABS: { key: StripTab; label: string; icon?: React.ReactNode }[] = [
  { key: 'watchlist', label: 'Watchlist', icon: <Star className="w-3 h-3" /> },
  { key: 'top_buys', label: 'Top 20 Buys', icon: <TrendingUp className="w-3 h-3 text-emerald-500" /> },
  { key: 'yahoo_trending', label: 'Yahoo Trending', icon: <Flame className="w-3 h-3 text-orange-500" /> },
  { key: 'most_actives', label: 'Most Active' },
  { key: 'day_gainers', label: 'Gainers', icon: <TrendingUp className="w-3 h-3 text-emerald-500" /> },
  { key: 'day_losers', label: 'Losers', icon: <TrendingDown className="w-3 h-3 text-rose-500" /> },
  { key: 'congress_top', label: 'Congress', icon: <Landmark className="w-3 h-3 text-[var(--accent-gold)]" /> },
  { key: 'reddit_trending', label: 'Reddit' },
];

export interface ActiveStockContext {
  symbol: string;
  name: string;
  price: number;
  dayChangePct: number;
  actionZone: string;
  buyScore: number;
  sellScore: number;
  tierColor: 'rose' | 'amber' | 'slate' | 'emerald';
}

interface SearchHeaderProps {
  currentSymbol: string;
  loading: boolean;
  dark: boolean;
  watchlist: string[];
  watchlistCount: number;
  trending: TrendingResponse | null;
  trendingLoading: boolean;
  topBuys?: TopBuysResponse | null;
  topBuysLoading?: boolean;
  activeStock?: ActiveStockContext | null;
  showActiveBar?: boolean;
  user: AuthUser | null;
  onToggleDark: () => void;
  onSelectSymbol: (sym: string, refresh?: boolean) => void;
  onToggleWatchlist: (sym: string) => void;
  onRemoveWatchlist: (sym: string) => void;
  onRefreshTrending: () => void;
  onRefreshTopBuys?: () => void;
  onScrollTop?: () => void;
  onOpenWatchlist: () => void;
  onJumpDiscipline: () => void;
  onOpenGuide: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
}

export const SearchHeader: React.FC<SearchHeaderProps> = ({
  currentSymbol,
  loading,
  dark,
  watchlist,
  watchlistCount,
  trending,
  trendingLoading,
  topBuys,
  topBuysLoading,
  activeStock,
  showActiveBar,
  user,
  onToggleDark,
  onSelectSymbol,
  onToggleWatchlist,
  onRemoveWatchlist,
  onRefreshTrending,
  onRefreshTopBuys,
  onScrollTop,
  onOpenWatchlist,
  onJumpDiscipline,
  onOpenGuide,
  onOpenAuth,
  onLogout,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [stripTab, setStripTab] = useState<StripTab>('watchlist');
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setResults([]);
      setSearching(false);
      return;
    }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        setResults(await searchStocks(q));
        setOpen(true);
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [query]);

  const pick = (sym: string) => {
    setQuery('');
    setResults([]);
    setOpen(false);
    onSelectSymbol(sym);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    if (results.length > 0 && cleaned.length > 5) pick(results[0].symbol);
    else pick(cleaned.toUpperCase());
  };

  const activeTrendingItems =
    stripTab !== 'watchlist' && stripTab !== 'top_buys' && trending?.categories
      ? trending.categories[stripTab] || []
      : [];

  return (
    <header className="sticky top-0 z-30 backdrop-blur-md bg-[var(--bg-canvas)]/92 border-b border-[var(--border-subtle)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-col gap-2.5">
        <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap">
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              onSelectSymbol('NET');
            }}
            className="flex items-center gap-2.5 shrink-0"
          >
            <div className="w-9 h-9 rounded-xl bg-slate-900 dark:bg-amber-400/15 border border-amber-500/30 grid place-items-center">
              <svg viewBox="0 0 32 32" className="w-5 h-5" fill="none">
                <path d="M5 23 L12 15 L18 19 L27 8" stroke="#e0b973" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
                <circle cx="27" cy="8" r="2.6" fill="#e0b973" />
              </svg>
            </div>
            <div className="leading-tight">
              <div className="font-serif-display text-2xl tracking-tight text-[var(--ink-primary)]">ExitLens</div>
              <div className="text-[10px] uppercase tracking-[0.14em] text-[var(--ink-muted)] -mt-0.5">
                v3 · Entry, Exit &amp; Backtest
              </div>
            </div>
          </a>

          <div ref={boxRef} className="relative flex-1 min-w-[200px] max-w-xl sm:ml-4">
            <form onSubmit={handleSubmit} className="relative flex items-center">
              <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => results.length > 0 && setOpen(true)}
                placeholder="Search ticker or company (e.g. NET, Cloudflare, NVDA)..."
                className="w-full pl-10 pr-20 py-2 rounded-xl text-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-gold)]/50"
              />
              <button
                type="submit"
                className="absolute right-1.5 px-3 py-1 rounded-lg text-xs font-medium bg-slate-900 text-amber-100 hover:bg-slate-800 dark:bg-amber-400/20 dark:text-amber-200 transition cursor-pointer"
              >
                Analyze
              </button>
            </form>

            {open && (results.length > 0 || searching) && (
              <div className="absolute left-0 right-0 mt-1.5 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] shadow-xl overflow-hidden z-40">
                {searching && results.length === 0 ? (
                  <div className="px-4 py-3 text-xs text-[var(--ink-muted)]">Searching markets &amp; SEC filings…</div>
                ) : (
                  results.map((item) => (
                    <button
                      key={`${item.symbol}-${item.exchange}`}
                      onClick={() => pick(item.symbol)}
                      className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-[var(--bg-subtle)] transition cursor-pointer border-b last:border-b-0 border-[var(--border-subtle)]"
                    >
                      <div className="min-w-0">
                        <span className="font-mono-num font-semibold text-sm text-[var(--ink-primary)]">{item.symbol}</span>
                        <span className="ml-2 text-xs text-[var(--ink-muted)] truncate">{item.name}</span>
                      </div>
                      <span className="text-[10px] uppercase tracking-wider px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--ink-muted)] ml-2 shrink-0">
                        {item.exchange || item.type || 'EQ'}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 ml-auto">
            <button onClick={onOpenGuide} className="px-2.5 py-2 rounded-xl text-xs font-medium border bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] flex items-center gap-1 cursor-pointer" title="Understand any metric">
              <HelpCircle className="w-3.5 h-3.5 text-[var(--accent-gold)]" />
              <span className="hidden lg:inline">Guide</span>
            </button>
            <button
              onClick={onOpenWatchlist}
              className="px-2.5 py-2 rounded-xl text-xs font-medium border bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-primary)] hover:border-[var(--accent-gold)]/50 flex items-center gap-1.5 transition cursor-pointer"
            >
              <Bookmark className="w-3.5 h-3.5 text-[var(--accent-gold)]" />
              <span className="hidden md:inline">Compare</span>
              <span className="font-mono-num text-[10px] px-1.5 rounded bg-[var(--bg-subtle)]">{watchlistCount}</span>
            </button>
            <button
              onClick={onJumpDiscipline}
              className="px-2.5 py-2 rounded-xl text-xs font-medium border bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] flex items-center gap-1.5 transition cursor-pointer"
            >
              <Target className="w-3.5 h-3.5" />
              <span className="hidden xl:inline">Discipline</span>
            </button>
            {user ? (
              <button onClick={onLogout} className="px-2.5 py-2 rounded-xl text-xs font-medium border bg-emerald-500/10 border-emerald-500/30 text-emerald-700 dark:text-emerald-300 flex items-center gap-1 cursor-pointer" title={`Signed in as ${user.email} — click to sign out`}>
                <User className="w-3.5 h-3.5" />
                <span className="hidden sm:inline max-w-[80px] truncate">{user.display_name}</span>
                <LogOut className="w-3 h-3 opacity-70" />
              </button>
            ) : (
              <button onClick={onOpenAuth} className="px-2.5 py-2 rounded-xl text-xs font-semibold border border-[var(--accent-gold)]/45 bg-[var(--accent-gold-soft)] text-[var(--ink-primary)] flex items-center gap-1 cursor-pointer">
                <User className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Sign In</span>
              </button>
            )}
            <button
              onClick={() => onSelectSymbol(currentSymbol, true)}
              disabled={loading}
              className="p-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-50 transition cursor-pointer"
              title="Refresh live data"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={onToggleDark}
              className="p-2 rounded-xl bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] transition cursor-pointer"
              title={dark ? 'Light mode' : 'Dark mode'}
            >
              {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Saved Watchlist & Live Trending Strip */}
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-1 overflow-x-auto pb-0.5">
            {STRIP_TABS.map((t) => {
              const active = stripTab === t.key;
              return (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setStripTab(t.key)}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] whitespace-nowrap transition cursor-pointer ${
                    active
                      ? 'bg-[var(--accent-gold-soft)] text-[var(--ink-primary)] font-semibold border border-[var(--accent-gold)]/40'
                      : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]/70 border border-transparent'
                  }`}
                >
                  {t.icon}
                  {t.label}
                  {t.key === 'watchlist' && (
                    <span className="font-mono-num text-[10px] opacity-80">({watchlist.length})</span>
                  )}
                </button>
              );
            })}
            {stripTab === 'top_buys' && (
              <div className="ml-auto flex items-center gap-2 shrink-0">
                {topBuys?.scanning && (
                  <span className="text-[10px] font-mono-num text-[var(--accent-gold)] whitespace-nowrap">
                    Scanning {topBuys.scanned_count}/{topBuys.universe_size}…
                  </span>
                )}
                <button
                  type="button"
                  onClick={onRefreshTopBuys}
                  disabled={topBuysLoading}
                  className="p-1 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-40 cursor-pointer shrink-0"
                  title="Rescan Top 20 Buy Stocks"
                >
                  <RefreshCw className={`w-3 h-3 ${topBuysLoading || topBuys?.scanning ? 'animate-spin' : ''}`} />
                </button>
              </div>
            )}
            {stripTab !== 'watchlist' && stripTab !== 'top_buys' && (
              <button
                type="button"
                onClick={onRefreshTrending}
                disabled={trendingLoading}
                className="ml-auto p-1 rounded-md text-[var(--ink-muted)] hover:text-[var(--ink-primary)] disabled:opacity-40 cursor-pointer shrink-0"
                title="Refresh live trending tickers"
              >
                <RefreshCw className={`w-3 h-3 ${trendingLoading ? 'animate-spin' : ''}`} />
              </button>
            )}
            {stripTab === 'watchlist' && (
              <span className="ml-auto text-[10px] text-[var(--ink-muted)] whitespace-nowrap hidden sm:inline">
                {user ? 'Synced to account' : 'Saved in browser'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {stripTab === 'watchlist' ? (
              <>
                {!watchlist.includes(currentSymbol) && (
                  <button
                    type="button"
                    onClick={() => onToggleWatchlist(currentSymbol)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-semibold whitespace-nowrap bg-[var(--accent-gold-soft)] text-[var(--ink-primary)] border border-[var(--accent-gold)]/50 hover:border-[var(--accent-gold)] transition cursor-pointer shrink-0"
                  >
                    <Plus className="w-3 h-3" />
                    Save {currentSymbol}
                  </button>
                )}
                {watchlist.length === 0 ? (
                  <span className="text-[11px] text-[var(--ink-muted)] py-1">
                    No saved tickers yet — click Save {currentSymbol} or star any stock from Trending.
                  </span>
                ) : (
                  watchlist.map((sym) => {
                    const active = currentSymbol === sym;
                    return (
                      <div
                        key={sym}
                        className={`inline-flex items-center rounded-full text-xs whitespace-nowrap transition border shrink-0 ${
                          active
                            ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-medium'
                            : 'bg-[var(--bg-card)] text-[var(--ink-muted)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectSymbol(sym)}
                          className="pl-2.5 pr-1 py-1 font-mono-num cursor-pointer"
                        >
                          {sym}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveWatchlist(sym);
                          }}
                          title={`Remove ${sym} from watchlist`}
                          aria-label={`Remove ${sym} from watchlist`}
                          className="pr-2 pl-0.5 py-1 opacity-55 hover:opacity-100 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    );
                  })
                )}
              </>
            ) : stripTab === 'top_buys' ? (
              (topBuys?.items || []).length === 0 ? (
                <span className="text-[11px] text-[var(--ink-muted)] py-1">
                  {topBuys?.scanning ? `Scanning 45-stock universe (${topBuys.scanned_count}/${topBuys.universe_size}) — top picks appear shortly…` : 'Click refresh to scan Top 20 Buy candidates.'}
                </span>
              ) : (
                (topBuys?.items || []).map((item, idx) => {
                  const active = currentSymbol === item.symbol;
                  const saved = watchlist.includes(item.symbol);
                  const tip = `#${idx + 1} · ${item.name} · ${item.action_zone} (Buy ${item.buy_score} / Sell ${item.sell_score}) · ${item.sector}${item.price ? ` · $${item.price.toFixed(2)}` : ''}${item.target_upside_pct != null ? ` · Analyst ${item.target_upside_pct >= 0 ? '+' : ''}${item.target_upside_pct}%` : ''}`;
                  return (
                    <div
                      key={item.symbol}
                      title={tip}
                      className={`inline-flex items-center rounded-full text-xs whitespace-nowrap transition border shrink-0 ${
                        active
                          ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-medium'
                          : 'bg-[var(--bg-card)] text-[var(--ink-primary)] border-[var(--border-subtle)] hover:border-emerald-500/50'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleWatchlist(item.symbol);
                        }}
                        title={saved ? `Remove ${item.symbol} from watchlist` : `Save ${item.symbol} to watchlist`}
                        className="pl-2 pr-0.5 py-1 cursor-pointer"
                      >
                        <Star className={`w-3 h-3 ${saved ? 'fill-amber-400 text-amber-400' : 'text-[var(--ink-muted)] opacity-60 hover:opacity-100'}`} />
                      </button>
                      <button
                        type="button"
                        onClick={() => onSelectSymbol(item.symbol)}
                        className="pl-1 pr-2.5 py-1 inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <span className="font-mono-num text-[10px] text-[var(--ink-muted)]">#{idx + 1}</span>
                        <span className="font-mono-num font-semibold">{item.symbol}</span>
                        <span className={`font-mono-num text-[10px] font-semibold ${active ? 'text-emerald-300' : 'text-emerald-600 dark:text-emerald-400'}`}>
                          B{item.buy_score}
                        </span>
                        <span className={`font-mono-num text-[10px] ${active ? 'text-rose-300' : 'text-rose-600/80 dark:text-rose-400/80'}`}>
                          /S{item.sell_score}
                        </span>
                      </button>
                    </div>
                  );
                })
              )
            ) : trendingLoading && activeTrendingItems.length === 0 ? (
              <span className="text-[11px] text-[var(--ink-muted)] py-1">Loading live market movers…</span>
            ) : activeTrendingItems.length === 0 ? (
              <span className="text-[11px] text-[var(--ink-muted)] py-1">Feed temporarily unavailable — click refresh to retry.</span>
            ) : (
              activeTrendingItems.map((item) => {
                const active = currentSymbol === item.symbol;
                const saved = watchlist.includes(item.symbol);
                const tip = [
                  item.name && item.name !== item.symbol ? item.name : null,
                  item.price !== null && item.price !== undefined ? `$${item.price.toFixed(2)}` : null,
                  item.meta || null,
                ]
                  .filter(Boolean)
                  .join(' · ');
                return (
                  <div
                    key={item.symbol}
                    title={tip || item.symbol}
                    className={`inline-flex items-center rounded-full text-xs whitespace-nowrap transition border shrink-0 ${
                      active
                        ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-medium'
                        : 'bg-[var(--bg-card)] text-[var(--ink-primary)] border-[var(--border-subtle)] hover:border-[var(--accent-gold)]/50'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onToggleWatchlist(item.symbol);
                      }}
                      title={saved ? `Remove ${item.symbol} from watchlist` : `Save ${item.symbol} to watchlist`}
                      aria-label={saved ? `Unstar ${item.symbol}` : `Star ${item.symbol}`}
                      className="pl-2 pr-0.5 py-1 cursor-pointer"
                    >
                      <Star
                        className={`w-3 h-3 ${
                          saved ? 'fill-amber-400 text-amber-400' : 'text-[var(--ink-muted)] opacity-60 hover:opacity-100'
                        }`}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => onSelectSymbol(item.symbol)}
                      className="pl-1 pr-2.5 py-1 inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <span className="font-mono-num font-medium">{item.symbol}</span>
                      {item.change_pct !== null && item.change_pct !== undefined ? (
                        <span
                          className={`font-mono-num text-[10px] font-semibold ${
                            item.change_pct >= 0
                              ? active
                                ? 'text-emerald-300'
                                : 'text-emerald-600 dark:text-emerald-400'
                              : active
                                ? 'text-rose-300'
                                : 'text-rose-600 dark:text-rose-400'
                          }`}
                        >
                          {item.change_pct >= 0 ? '+' : ''}
                          {item.change_pct.toFixed(1)}%
                        </span>
                      ) : item.meta ? (
                        <span className="font-mono-num text-[10px] text-[var(--ink-muted)] max-w-[92px] truncate">
                          {item.meta.split(' · ')[0]}
                        </span>
                      ) : null}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Prominent Sticky Active-Stock Context Bar when scrolled past hero */}
      {showActiveBar && activeStock && (
        <div className="border-t border-[var(--accent-gold)]/35 bg-slate-900 text-slate-100 dark:bg-[#0f172a]/98 backdrop-blur-md shadow-md">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-2 flex items-center justify-between gap-3 flex-wrap">
            <button
              type="button"
              onClick={onScrollTop}
              className="flex items-center gap-2.5 min-w-0 text-left cursor-pointer group"
              title="Scroll back to top overview"
            >
              <span className="font-mono-num text-xs font-bold px-2 py-0.5 rounded-md bg-amber-400/20 text-amber-300 border border-amber-400/40 shrink-0">
                {activeStock.symbol}
              </span>
              <span className="font-semibold text-sm sm:text-base text-white truncate max-w-[220px] sm:max-w-sm group-hover:text-amber-200 transition">
                {activeStock.name}
              </span>
              <span className="font-mono-num text-xs sm:text-sm text-slate-200 shrink-0">
                ${activeStock.price.toFixed(2)}
              </span>
              <span
                className={`font-mono-num text-xs font-semibold shrink-0 ${
                  activeStock.dayChangePct >= 0 ? 'text-emerald-400' : 'text-rose-400'
                }`}
              >
                {activeStock.dayChangePct >= 0 ? '+' : ''}
                {activeStock.dayChangePct.toFixed(2)}%
              </span>
            </button>

            <div className="flex items-center gap-2 shrink-0">
              <span
                className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold border ${
                  activeStock.tierColor === 'rose'
                    ? 'bg-rose-500/20 text-rose-200 border-rose-400/40'
                    : activeStock.tierColor === 'amber'
                      ? 'bg-amber-500/20 text-amber-200 border-amber-400/40'
                      : activeStock.tierColor === 'emerald'
                        ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/40'
                        : 'bg-slate-700/70 text-slate-200 border-slate-500/40'
                }`}
              >
                {activeStock.actionZone}
              </span>
              <span className="font-mono-num text-[11px] text-slate-300 hidden md:inline">
                B/S <strong className="text-emerald-300">{activeStock.buyScore}</strong> /{' '}
                <strong className="text-rose-300">{activeStock.sellScore}</strong>
              </span>
              <button
                type="button"
                onClick={() => onToggleWatchlist(activeStock.symbol)}
                className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-amber-300 cursor-pointer"
                title={watchlist.includes(activeStock.symbol) ? 'Remove from watchlist' : 'Save to watchlist'}
              >
                <Star
                  className={`w-3.5 h-3.5 ${watchlist.includes(activeStock.symbol) ? 'fill-amber-400 text-amber-400' : ''}`}
                />
              </button>
              <button
                type="button"
                onClick={onScrollTop}
                className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-medium text-slate-100 inline-flex items-center gap-1 cursor-pointer"
              >
                <ArrowUp className="w-3 h-3" /> Top
              </button>
            </div>
          </div>
        </div>
      )}
    </header>
  );
};
