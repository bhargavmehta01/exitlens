import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, BarChart3, Building2, Compass, History, Layers, Sliders } from 'lucide-react';
import { analyzeStock } from './api';
import { BacktestSection } from './components/BacktestSection';
import { BusinessModelSection } from './components/BusinessModelSection';
import { DisciplinePanel } from './components/DisciplinePanel';
import { EarningsBacklogSection } from './components/EarningsBacklogSection';
import { MacroImpactSection } from './components/MacroImpactSection';
import { MultiLensCard } from './components/MultiLensCard';
import { PriceEventsChart } from './components/PriceEventsChart';
import { RiskAnalyticsSection } from './components/RiskAnalyticsSection';
import { SearchHeader } from './components/SearchHeader';
import { SellReadinessHero } from './components/SellReadinessHero';
import { WatchlistCompareModal } from './components/WatchlistCompareModal';
import { WhatIfLabSection } from './components/WhatIfLabSection';
import type { AnalysisResponse, DisciplineConfig } from './types';

type TabKey = 'overview' | 'business' | 'earnings' | 'macro' | 'whatif' | 'backtest';

const TABS: { key: TabKey; label: string; icon: React.ReactNode }[] = [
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
  const [tab, setTab] = useState<TabKey>('overview');
  const [data, setData] = useState<AnalysisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('exitlens_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });
  const [watchlistOpen, setWatchlistOpen] = useState(false);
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

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('exitlens_theme', dark ? 'dark' : 'light');
  }, [dark]);

  const loadTicker = async (sym: string, refresh = false) => {
    const clean = sym.toUpperCase().trim();
    setSymbol(clean);
    setLoading(true);
    setError(null);
    const url = new URL(window.location.href);
    url.searchParams.set('ticker', clean);
    window.history.replaceState({}, '', url.toString());
    try {
      setData(await analyzeStock(clean, refresh));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to fetch analysis.');
    } finally {
      setLoading(false);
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

  const addWatchlist = (sym: string) => {
    const next = Array.from(new Set([...watchlist, sym.toUpperCase()]));
    setWatchlist(next);
    localStorage.setItem('exitlens_watchlist', JSON.stringify(next));
  };

  const removeWatchlist = (sym: string) => {
    const next = watchlist.filter((x) => x !== sym);
    setWatchlist(next);
    localStorage.setItem('exitlens_watchlist', JSON.stringify(next));
  };

  const jumpDiscipline = () => {
    setTab('overview');
    setTimeout(() => disciplineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
  };

  return (
    <div className="min-h-screen flex flex-col">
      <SearchHeader
        currentSymbol={symbol}
        loading={loading}
        dark={dark}
        watchlistCount={watchlist.length}
        onToggleDark={() => setDark((d) => !d)}
        onSelectSymbol={loadTicker}
        onOpenWatchlist={() => setWatchlistOpen(true)}
        onJumpDiscipline={jumpDiscipline}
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
            <SellReadinessHero data={data} discipline={currentDiscipline} />

            {/* Sticky Tab Bar */}
            <nav className="flex items-center gap-1.5 overflow-x-auto pb-1 border-b border-[var(--border-subtle)]">
              {TABS.map((t) => (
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
                  <DisciplinePanel data={data} config={currentDiscipline} onChange={updateDiscipline} />
                </div>
                <PriceEventsChart data={data} dark={dark} />
                <MultiLensCard lenses={data.multi_lens} />
              </div>
            )}

            {tab === 'business' && <BusinessModelSection data={data} dark={dark} />}

            {tab === 'earnings' && <EarningsBacklogSection data={data} dark={dark} />}

            {tab === 'macro' && (
              <div className="space-y-8">
                <MacroImpactSection data={data} dark={dark} />
                <RiskAnalyticsSection data={data} dark={dark} />
              </div>
            )}

            {tab === 'whatif' && <WhatIfLabSection data={data} dark={dark} />}

            {tab === 'backtest' && <BacktestSection data={data} dark={dark} />}
          </div>
        ) : null}
      </main>

      <WatchlistCompareModal
        open={watchlistOpen}
        onClose={() => setWatchlistOpen(false)}
        watchlist={watchlist}
        currentSymbol={symbol}
        onAdd={addWatchlist}
        onRemove={removeWatchlist}
        onSelect={loadTicker}
      />

      <footer className="border-t border-[var(--border-subtle)] mt-10 py-6 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
          <div>
            <strong className="text-[var(--ink-primary)]">ExitLens v2</strong> · SEC EDGAR (XBRL, 10-Q/K, Form 4), NYFed, BLS &amp; Yahoo Finance.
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
      Fetching SEC filings, 10-Q excerpts, Form 4 insiders, ML anomalies, macro regimes &amp; point-in-time backtest for {symbol}…
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 h-72 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
      <div className="lg:col-span-5 h-72 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
    </div>
    <div className="h-96 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
  </div>
);

export default App;
