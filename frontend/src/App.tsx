import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { analyzeStock } from './api';
import { BusinessModelSection } from './components/BusinessModelSection';
import { EarningsBacklogSection } from './components/EarningsBacklogSection';
import { MacroImpactSection } from './components/MacroImpactSection';
import { PriceEventsChart } from './components/PriceEventsChart';
import { SearchHeader } from './components/SearchHeader';
import { SeasonalityChecklist } from './components/SeasonalityChecklist';
import { SellReadinessHero } from './components/SellReadinessHero';
import type { AnalysisResponse } from './types';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from './utils/format';

interface PositionEntry {
  shares: string;
  costBasis: string;
}

export function App() {
  const [symbol, setSymbol] = useState<string>(() => {
    const params = new URLSearchParams(window.location.search);
    return (params.get('ticker') || 'NET').toUpperCase();
  });
  const [data, setData] = useState<AnalysisResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('exitlens_theme');
    if (saved) return saved === 'dark';
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  });
  const [positionOpen, setPositionOpen] = useState(false);
  const [positions, setPositions] = useState<Record<string, PositionEntry>>(() => {
    try {
      return JSON.parse(localStorage.getItem('exitlens_positions') || '{}');
    } catch {
      return {};
    }
  });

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
      const res = await analyzeStock(clean, refresh);
      setData(res);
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

  const currentPos = positions[symbol] || { shares: '', costBasis: '' };
  const updatePos = (field: 'shares' | 'costBasis', val: string) => {
    const next = { ...positions, [symbol]: { ...currentPos, [field]: val } };
    setPositions(next);
    localStorage.setItem('exitlens_positions', JSON.stringify(next));
  };

  const sharesNum = parseFloat(currentPos.shares) || 0;
  const costNum = parseFloat(currentPos.costBasis) || 0;
  const curPrice = data?.quote.price || 0;
  const marketValue = sharesNum * curPrice;
  const costTotal = sharesNum * costNum;
  const gainUsd = marketValue - costTotal;
  const gainPct = costTotal > 0 ? (gainUsd / costTotal) * 100 : null;

  return (
    <div className="min-h-screen flex flex-col">
      <SearchHeader
        currentSymbol={symbol}
        loading={loading}
        dark={dark}
        onToggleDark={() => setDark((d) => !d)}
        onSelectSymbol={loadTicker}
        positionOpen={positionOpen}
        onTogglePosition={() => setPositionOpen((v) => !v)}
      />

      {/* Optional My Position / Trim Simulator Drawer */}
      {positionOpen && data && (
        <div className="bg-[var(--bg-card)] border-b border-[var(--border-subtle)]">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col lg:flex-row lg:items-center gap-4 justify-between">
            <div className="flex items-center gap-3 flex-wrap">
              <span className="text-xs font-semibold uppercase tracking-wider text-[var(--accent-gold)]">
                {symbol} Trim Simulator (saved locally)
              </span>
              <input
                type="number"
                min="0"
                step="any"
                placeholder="Shares"
                value={currentPos.shares}
                onChange={(e) => updatePos('shares', e.target.value)}
                className="w-28 px-3 py-1.5 text-xs font-mono-num rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
              />
              <input
                type="number"
                min="0"
                step="any"
                placeholder="Avg Cost ($)"
                value={currentPos.costBasis}
                onChange={(e) => updatePos('costBasis', e.target.value)}
                className="w-32 px-3 py-1.5 text-xs font-mono-num rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
              />
              <button
                onClick={() => setPositionOpen(false)}
                className="p-1 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
                title="Close"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {sharesNum > 0 && (
              <div className="flex items-center gap-5 flex-wrap text-xs font-mono-num">
                <div>
                  <span className="text-[var(--ink-muted)]">Value: </span>
                  <strong className="text-[var(--ink-primary)]">{fmtMoney(marketValue)}</strong>
                </div>
                {costNum > 0 && (
                  <div className={clsTone(gainUsd)}>
                    P&amp;L: <strong>{gainUsd >= 0 ? '+' : ''}{fmtMoney(gainUsd)}</strong> ({fmtPct(gainPct)})
                  </div>
                )}
                <div className="flex items-center gap-2 text-[var(--ink-muted)]">
                  <span>Trim 25%: <strong className="text-[var(--ink-primary)]">{fmtMoney(marketValue * 0.25)}</strong></span>
                  <span>· 50%: <strong className="text-[var(--ink-primary)]">{fmtMoney(marketValue * 0.5)}</strong></span>
                  <span>· @ {fmtPrice(curPrice)}</span>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-8">
        {error && (
          <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-sm text-rose-700 dark:text-rose-300 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {loading && !data ? (
          <LoadingSkeleton symbol={symbol} />
        ) : data ? (
          <div className={`space-y-8 transition-opacity ${loading ? 'opacity-60 pointer-events-none' : 'opacity-100'}`}>
            <SellReadinessHero data={data} />
            <PriceEventsChart data={data} dark={dark} />
            <BusinessModelSection data={data} dark={dark} />
            <MacroImpactSection data={data} dark={dark} />
            <EarningsBacklogSection data={data} dark={dark} />
            <SeasonalityChecklist data={data} dark={dark} />
          </div>
        ) : null}
      </main>

      <footer className="border-t border-[var(--border-subtle)] mt-12 py-6 px-4 sm:px-6">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs text-[var(--ink-muted)]">
          <div>
            <strong className="text-[var(--ink-primary)]">ExitLens</strong> · Data: SEC EDGAR (XBRL &amp; 8-K), NYFed EFFR, BLS CPI &amp; Yahoo Finance.
          </div>
          <div className="max-w-xl sm:text-right">
            {data?.disclaimer ||
              'Educational and analytical research only. Not personalized financial, tax, or investment advice.'}
          </div>
        </div>
      </footer>
    </div>
  );
}

const LoadingSkeleton: React.FC<{ symbol: string }> = ({ symbol }) => (
  <div className="space-y-5 animate-pulse">
    <div className="text-xs font-mono-num text-[var(--ink-muted)]">
      Fetching live SEC EDGAR filings, NYFed rates, BLS CPI &amp; 5Y market history for {symbol}…
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 h-72 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
      <div className="lg:col-span-5 h-72 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
    </div>
    <div className="h-96 rounded-2xl bg-[var(--bg-card)] border border-[var(--border-subtle)]" />
  </div>
);

export default App;
