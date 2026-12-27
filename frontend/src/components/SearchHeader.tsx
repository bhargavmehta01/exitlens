import React, { useEffect, useRef, useState } from 'react';
import { Moon, RefreshCw, Search, Sun, Wallet } from 'lucide-react';
import { searchStocks } from '../api';
import type { SearchResult } from '../types';

const QUICK_TICKERS = [
  { symbol: 'NET', label: 'Cloudflare' },
  { symbol: 'NVDA', label: 'Nvidia' },
  { symbol: 'AAPL', label: 'Apple' },
  { symbol: 'MSFT', label: 'Microsoft' },
  { symbol: 'CRWD', label: 'CrowdStrike' },
  { symbol: 'JPM', label: 'JPMorgan' },
];

interface SearchHeaderProps {
  currentSymbol: string;
  loading: boolean;
  dark: boolean;
  onToggleDark: () => void;
  onSelectSymbol: (sym: string, refresh?: boolean) => void;
  onTogglePosition: () => void;
  positionOpen: boolean;
}

export const SearchHeader: React.FC<SearchHeaderProps> = ({
  currentSymbol,
  loading,
  dark,
  onToggleDark,
  onSelectSymbol,
  onTogglePosition,
  positionOpen,
}) => {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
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
        const hits = await searchStocks(q);
        setResults(hits);
        setOpen(true);
      } finally {
        setSearching(false);
      }
    }, 220);
    return () => clearTimeout(timer);
  }, [query]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = query.trim();
    if (!cleaned) return;
    if (results.length > 0 && cleaned.length > 5) {
      pick(results[0].symbol);
    } else {
      pick(cleaned.toUpperCase());
    }
  };

  const pick = (sym: string) => {
    setQuery('');
    setResults([]);
    setOpen(false);
    onSelectSymbol(sym);
  };

  return (
    <header className="sticky top-0 z-30 backdrop-blur-md bg-[var(--bg-canvas)]/90 border-b border-[var(--border-subtle)]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-col gap-2.5">
        <div className="flex items-center gap-3 flex-wrap sm:flex-nowrap">
          {/* Brand */}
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
                <path
                  d="M5 23 L12 15 L18 19 L27 8"
                  stroke="#e0b973"
                  strokeWidth="2.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle cx="27" cy="8" r="2.6" fill="#e0b973" />
              </svg>
            </div>
            <div className="leading-tight">
              <div className="font-serif-display text-2xl tracking-tight text-[var(--ink-primary)]">ExitLens</div>
              <div className="text-[10px] uppercase tracking-[0.14em] text-[var(--ink-muted)] -mt-0.5">
                Sell-Timing &amp; Macro Research
              </div>
            </div>
          </a>

          {/* Search bar */}
          <div ref={boxRef} className="relative flex-1 min-w-[200px] max-w-xl sm:ml-4">
            <form onSubmit={handleSubmit} className="relative flex items-center">
              <Search className="w-4 h-4 text-[var(--ink-muted)] absolute left-3.5 pointer-events-none" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => {
                  if (results.length > 0) setOpen(true);
                }}
                placeholder="Search ticker or company name (e.g. NET, Cloudflare, NVDA)..."
                className="w-full pl-10 pr-20 py-2 rounded-xl text-sm bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-gold)]/50"
              />
              <button
                type="submit"
                className="absolute right-1.5 px-3 py-1 rounded-lg text-xs font-medium bg-slate-900 text-amber-100 hover:bg-slate-800 dark:bg-amber-400/20 dark:text-amber-200 dark:hover:bg-amber-400/30 transition cursor-pointer"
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
                        <span className="font-mono-num font-semibold text-sm text-[var(--ink-primary)]">
                          {item.symbol}
                        </span>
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

          {/* Right actions */}
          <div className="flex items-center gap-2 ml-auto">
            <button
              onClick={onTogglePosition}
              className={`px-3 py-2 rounded-xl text-xs font-medium border flex items-center gap-1.5 transition cursor-pointer ${
                positionOpen
                  ? 'bg-[var(--accent-gold-soft)] border-[var(--accent-gold)]/50 text-[var(--ink-primary)]'
                  : 'bg-[var(--bg-card)] border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
              }`}
              title="Simulate your own position & partial trims"
            >
              <Wallet className="w-3.5 h-3.5" />
              <span className="hidden md:inline">My Position</span>
            </button>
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

        {/* Quick ticker pills */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
          <span className="text-[11px] text-[var(--ink-muted)] mr-1 shrink-0">Quick load:</span>
          {QUICK_TICKERS.map((qt) => {
            const active = currentSymbol === qt.symbol;
            return (
              <button
                key={qt.symbol}
                onClick={() => onSelectSymbol(qt.symbol)}
                className={`px-2.5 py-1 rounded-full text-xs whitespace-nowrap transition cursor-pointer border ${
                  active
                    ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-medium'
                    : 'bg-[var(--bg-card)] text-[var(--ink-muted)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)] hover:border-[var(--accent-gold)]/50'
                }`}
              >
                <span className="font-mono-num">{qt.symbol}</span>
                <span className="opacity-70 ml-1 hidden sm:inline">· {qt.label}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
};
