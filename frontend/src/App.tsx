import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, BarChart3, Building2, Compass, HelpCircle, History, Layers, Lock, Sliders, Star } from 'lucide-react';
import {
  addUserWatchlist,
  analyzeStock,
  fetchAuthMe,
  fetchPortfolioSymbol,
  fetchTopBuys,
  fetchTrendingTickers,
  fetchUserWatchlist,
  logoutUser,
  removeUserWatchlist,
  syncUserWatchlist,
} from './api';
import { AskExplainerDrawer } from './components/AskExplainerDrawer';
import { AuthModal } from './components/AuthModal';
import { BacktestSection } from './components/BacktestSection';
import { BusinessModelSection } from './components/BusinessModelSection';
import { DisciplinePanel } from './components/DisciplinePanel';
import { EarningsBacklogSection } from './components/EarningsBacklogSection';
import { MacroImpactSection } from './components/MacroImpactSection';
import { MultiLensCard } from './components/MultiLensCard';
import { PortfolioSection } from './components/PortfolioSection';
import { PriceEventsChart } from './components/PriceEventsChart';
import { RiskAnalyticsSection } from './components/RiskAnalyticsSection';
import { SearchHeader } from './components/SearchHeader';
import { SellReadinessHero } from './components/SellReadinessHero';
import { WatchlistCompareModal } from './components/WatchlistCompareModal';
import { WatchlistSection } from './components/WatchlistSection';
import { WhatIfLabSection } from './components/WhatIfLabSection';
import type { AnalysisResponse, AuthUser, DisciplineConfig, TopBuysResponse, TrendingResponse } from './types';

type TabKey = 'overview' | 'business' | 'earnings' | 'macro' | 'whatif' | 'backtest' | 'watchlist' | 'portfolio';

const PUBLIC_TABS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
  { key: 'overview', label: 'Overview & Signals', icon: <Compass className="w-3.5 h-3.5" /> },
  { key: 'business', label: 'Core Business & Moat', icon: <Building2 className="w-3.5 h-3.5" /> },
  { key: 'earnings', label: 'Order Book & Insiders', icon: <Layers className="w-3.5 h-3.5" /> },
  { key: 'macro', label: 'Macro & Risk', icon: <BarChart3 className="w-3.5 h-3.5" /> },
  { key: 'whatif', label: 'What-If Lab', icon: <Sliders className="w-3.5 h-3.5" /> },
  { key: 'backtest', label: 'Backtest', icon: <History className="w-3.5 h-3.5" /> },
];

const DEFAULT_DISCIPLINE: DisciplineConfig = {
  shares: '',
  costBasis: '',
  entryDate: '',
  targetReturnPct: '',
  lossLimitPct: '',
  riskAppetite: 'balanced',
};

export function App() {
  const [symbol, setSymbol] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('ticker') || 'NET').toUpperCase();
  });
  const [tab, setTab] = useState<TabKey>(() => {
    const params = new URLSearchParams(window.location.search);
    const t = params.get('tab') as TabKey | null;
    return t && ['overview', 'business', 'earnings', 'macro', 'whatif', 'backtest', 'watchlist', 'portfolio'].includes(t) ? t : 'overview';
  });
  const [data, setData] = useState<AnalysisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('exitlens_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [schwabMatch, setSchwabMatch] = useState<{ held: boolean; shares?: number; avg_cost?: number | null; accounts?: string[] } | null>(null);
  const [askOpen, setAskOpen] = useState(false);
  const [askMetricId, setAskMetricId] = useState<string | null>(null);
  const [watchlistOpen, setWatchlistOpen] = useState(false);
  const [trending, setTrending] = useState<TrendingResponse | null>(null);
  const [trendingLoading, setTrendingLoading] = useState(false);
  const [topBuys, setTopBuys] = useState<TopBuysResponse | null>(null);
  const [topBuysLoading, setTopBuysLoading] = useState(false);
  const [watchlist, setWatchlist] = useState<string[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('exitlens_watchlist') || 'null');
      return Array.isArray(saved) && saved.length ? saved : ['NET', 'CRWD', 'AAPL'];
    } catch {
      return ['NET', 'CRWD', 'AAPL'];
    }
  });
  const [disciplines, setDisciplines] = useState<Record<string, DisciplineConfig>>(() => {
    try {
      return JSON.parse(localStorage.getItem('exitlens_discipline_v2') || '{}');
    } catch {
      return {};
    }
  });
  const disciplineRef = useRef<HTMLDivElement | null>(null);
  const heroRef = useRef<HTMLDivElement | null>(null);
  const [heroOutOfView, setHeroOutOfView] = useState(false);

  useEffect(() => {
    if (!data || tab === 'portfolio') {
      setHeroOutOfView(false);
      return;
    }
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        setHeroOutOfView(!entries[0].isIntersecting);
      },
      { threshold: 0, rootMargin: '-120px 0px 0px 0px' }
    );
    obs.observe(el);
    return () => obs.disconnect();
  }, [data, tab]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('exitlens_theme', dark ? 'dark' : 'light');
  }, [dark]);

  const persistLocalWatchlist = (syms: string[]) => {
    setWatchlist(syms);
    localStorage.setItem('exitlens_watchlist', JSON.stringify(syms));
  };

  const syncWatchlistForUser = async () => {
    try {
      const serverList = await fetchUserWatchlist();
      if (serverList.length > 0) {
        persistLocalWatchlist(serverList);
      } else if (watchlist.length > 0) {
        const seeded = await syncUserWatchlist(watchlist);
        persistLocalWatchlist(seeded);
      }
    } catch {
      // keep localStorage copy if offline
    }
  };

  const loadTrending = async (refresh = false) => {
    setTrendingLoading(true);
    try {
      setTrending(await fetchTrendingTickers(refresh));
    } catch {
      // silent degradation
    } finally {
      setTrendingLoading(false);
    }
  };

  const loadTopBuys = async (refresh = false) => {
    setTopBuysLoading(true);
    try {
      const res = await fetchTopBuys(20, refresh);
      setTopBuys(res);
      if (res.scanning && res.items.length < 20) {
        setTimeout(() => {
          fetchTopBuys(20, false).then(setTopBuys).catch(() => {});
        }, 12000);
      }
    } catch {
      // silent degradation
    } finally {
      setTopBuysLoading(false);
    }
  };

  useEffect(() => {
    loadTrending(false);
    loadTopBuys(false);
    fetchAuthMe().then((u) => {
      setUser(u);
      if (!u && tab === 'portfolio') setTab('overview');
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (user) {
      syncWatchlistForUser();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  useEffect(() => {
    if (user && symbol) {
      fetchPortfolioSymbol(symbol).then(setSchwabMatch).catch(() => setSchwabMatch(null));
    } else {
      setSchwabMatch(null);
    }
  }, [user, symbol]);

  const analysisCacheRef = useRef<Map<string, AnalysisResponse>>(new Map());

  const loadTicker = async (sym: string, refresh = false) => {
    const clean = sym.toUpperCase().trim();
    setSymbol(clean);
    setError(null);
    const url = new URL(window.location.href);
    url.searchParams.set('ticker', clean);
    window.history.replaceState({}, '', url.toString());

    const mem = !refresh ? analysisCacheRef.current.get(clean) : undefined;
    if (mem) {
      setData(mem);
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const fresh = await analyzeStock(clean, refresh);
      analysisCacheRef.current.set(clean, fresh);
      setData(fresh);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch analysis.');
    } finally {
      setLoading(false);
    }
  };

  const handleJumpTab = (targetTab: 'earnings' | 'macro', anchorId?: string) => {
    setTab(targetTab);
    if (anchorId) {
      setTimeout(() => {
        document.getElementById(anchorId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 120);
    }
  };

  useEffect(() => {
    loadTicker(symbol);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const currentDiscipline = disciplines[symbol] || DEFAULT_DISCIPLINE;
  const updateDiscipline = (next: DisciplineConfig) => {
    const updated = { ...disciplines, [symbol]: next };
    setDisciplines(updated);
    localStorage.setItem('exitlens_discipline_v2', JSON.stringify(updated));
  };

  const openAskForMetric = (metricId: string) => {
    setAskMetricId(metricId);
    setAskOpen(true);
  };

  const handleLogout = async () => {
    await logoutUser();
    setUser(null);
    setSchwabMatch(null);
    if (tab === 'portfolio') setTab('overview');
  };

  const addWatchlist = (sym: string) => {
    const clean = sym.toUpperCase().trim();
    if (!clean) return;
    const next = Array.from(new Set([...watchlist, clean])).slice(0, 30);
    persistLocalWatchlist(next);
    if (user) {
      addUserWatchlist(clean).then((s) => persistLocalWatchlist(s)).catch(() => {});
    }
  };

  const removeWatchlist = (sym: string) => {
    const clean = sym.toUpperCase().trim();
    const next = watchlist.filter((x) => x !== clean);
    persistLocalWatchlist(next);
    if (user) {
      removeUserWatchlist(clean).then((s) => persistLocalWatchlist(s)).catch(() => {});
    }
  };

  const toggleWatchlist = (sym: string) => {
    const clean = sym.toUpperCase().trim();
    if (watchlist.includes(clean)) removeWatchlist(clean);
    else addWatchlist(clean);
  };

  const watchlistTab = { key: 'watchlist' as TabKey, label: `My Watchlist (${watchlist.length})`, icon: <Star className="w-3.5 h-3.5 text-amber-400" /> };
  const tabs = user
    ? [...PUBLIC_TABS, watchlistTab, { key: 'portfolio' as TabKey, label: 'My Portfolio', icon: <Lock className="w-3.5 h-3.5 text-emerald-500" /> }]
    : [...PUBLIC_TABS, watchlistTab];

  return (
    <div className="min-h-screen flex flex-col">
      <SearchHeader
        currentSymbol={symbol}
        loading={loading}
        dark={dark}
        watchlist={watchlist}
        watchlistCount={watchlist.length}
        trending={trending}
        trendingLoading={trendingLoading}
        topBuys={topBuys}
        topBuysLoading={topBuysLoading}
        onRefreshTopBuys={() => loadTopBuys(true)}
        activeStock={
          data
            ? {
                symbol: data.symbol,
                name: data.company.name,
                price: data.quote.price,
                dayChangePct: data.quote.day_change_pct,
                actionZone: data.buy_readiness.action_zone,
                buyScore: data.buy_readiness.score,
                sellScore: data.sell_readiness.score,
                tierColor: data.sell_readiness.color,
              }
            : null
        }
        showActiveBar={Boolean(data && tab !== 'portfolio' && tab !== 'watchlist' && heroOutOfView)}
        onScrollTop={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        user={user}
        onToggleDark={() => setDark((d) => !d)}
        onSelectSymbol={(s, ref) => {
          if (tab === 'portfolio' || tab === 'watchlist') setTab('overview');
          loadTicker(s, ref);
        }}
        onToggleWatchlist={toggleWatchlist}
        onRemoveWatchlist={removeWatchlist}
        onRefreshTrending={() => loadTrending(true)}
        onOpenWatchlist={() => setWatchlistOpen(true)}
        onJumpDiscipline={() => {
          setTab('overview');
          setTimeout(() => disciplineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
        }}
        onOpenGuide={() => {
          setAskMetricId(null);
          setAskOpen(true);
        }}
        onOpenAuth={() => setAuthOpen(true)}
        onLogout={handleLogout}
      />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {error && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading && !data ? (
          <LoadingSkeleton symbol={symbol} />
        ) : data ? (
          <div className={`space-y-6 transition-opacity ${loading ? 'opacity-60 pointer-events-none' : 'opacity-100'}`}>
            {tab !== 'portfolio' && tab !== 'watchlist' && (
              <div ref={heroRef}>
                <SellReadinessHero
                  data={data}
                  discipline={currentDiscipline}
                  isWatchlisted={watchlist.includes(symbol)}
                  onToggleWatchlist={() => toggleWatchlist(symbol)}
                  onAskMetric={openAskForMetric}
                  onJumpTab={handleJumpTab}
                />
              </div>
            )}

            <nav className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[var(--border-subtle)]">
              {tabs.map((t) => (
                <button
                  key={t.key}
                  onClick={() => setTab(t.key)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-t-xl text-xs font-medium whitespace-nowrap transition cursor-pointer border-b-2 ${
                    tab === t.key
                      ? 'border-[var(--accent-gold)] text-[var(--ink-primary)] bg-[var(--accent-gold-soft)]/60 font-semibold'
                      : 'border-transparent text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:bg-[var(--bg-subtle)]/60'
                  }`}
                >
                  {t.icon}
                  {t.label}
                </button>
              ))}
            </nav>

            {tab === 'overview' && (
              <div className="space-y-6">
                <div ref={disciplineRef}>
                  <DisciplinePanel data={data} config={currentDiscipline} onChange={updateDiscipline} schwabMatch={schwabMatch} onAskMetric={openAskForMetric} />
                </div>
                <PriceEventsChart data={data} dark={dark} onAskMetric={openAskForMetric} />
                <MultiLensCard lenses={data.multi_lens} symbol={data.symbol} onAskMetric={openAskForMetric} />
              </div>
            )}

            {tab === 'business' && <BusinessModelSection data={data} dark={dark} onAskMetric={openAskForMetric} />}
            {tab === 'earnings' && (
              <EarningsBacklogSection
                data={data}
                dark={dark}
                onAskMetric={openAskForMetric}
                onSelectTicker={(sym) => loadTicker(sym)}
              />
            )}
            {tab === 'macro' && (
              <div className="space-y-8">
                <MacroImpactSection data={data} dark={dark} onAskMetric={openAskForMetric} />
                <RiskAnalyticsSection data={data} dark={dark} onAskMetric={openAskForMetric} />
              </div>
            )}
            {tab === 'whatif' && <WhatIfLabSection data={data} dark={dark} />}
            {tab === 'backtest' && <BacktestSection data={data} dark={dark} />}
            {tab === 'watchlist' && (
              <WatchlistSection
                watchlist={watchlist}
                onAddSymbol={addWatchlist}
                onRemoveSymbol={removeWatchlist}
                onSelectSymbol={(sym) => {
                  setTab('overview');
                  loadTicker(sym);
                }}
                onOpenCompare={() => setWatchlistOpen(true)}
                onAskMetric={openAskForMetric}
              />
            )}
            {tab === 'portfolio' && user && (
              <PortfolioSection
                dark={dark}
                onSelectSymbol={(sym) => {
                  setTab('overview');
                  loadTicker(sym);
                }}
                onAskMetric={openAskForMetric}
              />
            )}
          </div>
        ) : null}
      </main>

      {/* Floating Ask & Understand pill */}
      <button
        onClick={() => {
          setAskMetricId(null);
          setAskOpen(true);
        }}
        className="fixed bottom-5 right-5 z-40 px-4 py-2.5 rounded-full bg-slate-900 text-amber-100 dark:bg-amber-400 dark:text-slate-950 shadow-xl border border-amber-400/40 text-xs font-semibold inline-flex items-center gap-1.5 hover:scale-105 transition cursor-pointer"
      >
        <HelpCircle className="w-4 h-4" />
        Understand Any Metric
      </button>

      <AskExplainerDrawer open={askOpen} initialMetricId={askMetricId} data={data} onClose={() => setAskOpen(false)} />

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={(u) => {
          setUser(u);
          setTab('portfolio');
        }}
      />

      <WatchlistCompareModal
        open={watchlistOpen}
        onClose={() => setWatchlistOpen(false)}
        watchlist={watchlist}
        currentSymbol={symbol}
        onAdd={addWatchlist}
        onRemove={removeWatchlist}
        onSelect={(sym) => {
          setTab('overview');
          loadTicker(sym);
        }}
      />

      <footer className="border-t border-[var(--border-subtle)] mt-10 py-6 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
          <div>
            <strong className="text-[var(--ink-primary)]">Fulcrum v3</strong> · SEC EDGAR (XBRL, 10-Q/K Diff, Form 4), NYFed, BLS, Yahoo Finance &amp; Optional Private Schwab Sync.
          </div>
          <div className="max-w-xl sm:text-right">
            {data?.disclaimer || 'Educational and analytical research only. Not personalized financial, tax, or investment advice.'}
          </div>
        </div>
      </footer>
    </div>
  );
}

const LoadingSkeleton: React.FC<{ symbol: string }> = ({ symbol }) => (
  <div className="space-y-5 animate-pulse">
    <div className="text-xs font-mono-num text-[var(--ink-muted)]">
      Fetching SEC filings, QoQ risk diff, Form 4 insiders, ML anomalies, Monte Carlo cone &amp; point-in-time backtest for {symbol}…
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 h-72 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
      <div className="lg:col-span-5 h-72 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
    </div>
    <div className="h-96 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
  </div>
);

export default App;
