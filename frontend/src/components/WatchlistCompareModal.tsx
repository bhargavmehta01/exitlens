import React, { useEffect, useState } from 'react';
import { Plus, Trash2, X } from 'lucide-react';
import { compareStocks } from '../api';
import type { CompareItem } from '../types';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';

interface Props {
  open: boolean;
  onClose: () => void;
  watchlist: string[];
  currentSymbol: string;
  onAdd: (sym: string) => void;
  onRemove: (sym: string) => void;
  onSelect: (sym: string) => void;
}

export const WatchlistCompareModal: React.FC<Props> = ({
  open,
  onClose,
  watchlist,
  currentSymbol,
  onAdd,
  onRemove,
  onSelect,
}) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [rows, setRows] = useState<CompareItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [newTicker, setNewTicker] = useState('');

  const handleQuickAdd = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newTicker.trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, '');
    if (!cleaned) return;
    onAdd(cleaned);
    setNewTicker('');
    if (selected.length < 3 && !selected.includes(cleaned)) {
      const next = [...selected, cleaned];
      setSelected(next);
      runCompare(next);
    }
  };

  useEffect(() => {
    if (open && watchlist.length >= 1) {
      const initial = selected.length ? selected : watchlist.slice(0, 3);
      setSelected(initial);
      runCompare(initial);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, watchlist.length]);

  const runCompare = async (syms: string[]) => {
    if (!syms.length) {
      setRows([]);
      return;
    }
    setLoading(true);
    try {
      const res = await compareStocks(syms);
      setRows(res);
    } finally {
      setLoading(false);
    }
  };

  const toggleSelect = (sym: string) => {
    const next = selected.includes(sym)
      ? selected.filter((s) => s !== sym)
      : [...selected, sym].slice(0, 3);
    setSelected(next);
    runCompare(next);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="card-surface w-full max-w-4xl max-h-[88vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-serif-display text-3xl text-[var(--ink-primary)]">Watchlist &amp; Side-by-Side Compare</h2>
            <p className="text-xs text-[var(--ink-muted)]">Select up to 3 tickers to compare moat, order book, valuation, and backtest accuracy</p>
          </div>
          <button onClick={onClose} className="p-2 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--ink-muted)] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Watchlist pills */}
        <div className="flex items-center gap-2 flex-wrap">
          <form onSubmit={handleQuickAdd} className="inline-flex items-center gap-1">
            <input
              type="text"
              value={newTicker}
              onChange={(e) => setNewTicker(e.target.value)}
              placeholder="+ Add ticker (e.g. NVDA)"
              maxLength={10}
              className="w-40 px-2.5 py-1 rounded-full text-xs bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-gold)]/50 font-mono-num uppercase"
            />
            <button
              type="submit"
              className="p-1 rounded-full bg-[var(--accent-gold-soft)] border border-[var(--accent-gold)]/40 text-[var(--ink-primary)] cursor-pointer"
              title="Add ticker to watchlist"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </form>
          {!watchlist.includes(currentSymbol) && (
            <button
              onClick={() => onAdd(currentSymbol)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full text-xs font-medium bg-[var(--accent-gold-soft)] border border-[var(--accent-gold)]/40 text-[var(--ink-primary)] cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add {currentSymbol}
            </button>
          )}
          {watchlist.map((sym) => {
            const active = selected.includes(sym);
            return (
              <div
                key={sym}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs border transition ${
                  active
                    ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40'
                    : 'bg-[var(--bg-subtle)] text-[var(--ink-primary)] border-[var(--border-subtle)]'
                }`}
              >
                <button onClick={() => toggleSelect(sym)} className="font-mono-num font-semibold cursor-pointer">
                  {sym}
                </button>
                <button
                  onClick={() => {
                    onRemove(sym);
                    setSelected((s) => s.filter((x) => x !== sym));
                  }}
                  className="opacity-60 hover:opacity-100 cursor-pointer"
                  title={`Remove ${sym}`}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        {loading ? (
          <div className="py-12 text-center text-xs text-[var(--ink-muted)] font-mono-num">
            Loading comparison across {selected.join(', ')}…
          </div>
        ) : rows.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--ink-muted)]">
                  <th className="text-left py-2 pr-3 font-semibold uppercase text-[10px]">Metric</th>
                  {rows.map((r) => (
                    <th key={r.symbol} className="text-right py-2 px-3">
                      <button
                        onClick={() => {
                          onSelect(r.symbol);
                          onClose();
                        }}
                        className="font-mono-num text-sm font-bold text-[var(--ink-primary)] hover:text-[var(--accent-gold)] cursor-pointer"
                      >
                        {r.symbol}
                      </button>
                      <div className="text-[10px] font-normal text-[var(--ink-muted)]">{r.name}</div>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
                <CmpRow label="Price" vals={rows.map((r) => fmtPrice(r.price))} />
                <CmpRow label="Market Cap" vals={rows.map((r) => fmtMoney(r.market_cap))} />
                <CmpRow label="Action Zone" vals={rows.map((r) => r.action_zone || '—')} />
                <CmpRow label="Buy / Sell Score" vals={rows.map((r) => `${r.buy_score ?? '—'} / ${r.sell_score ?? '—'}`)} />
                <CmpRow label="52W High × Quality" vals={rows.map((r) => r.high_52w_label || '—')} />
                <CmpRow label="Revenue YoY" vals={rows.map((r) => fmtPct(r.rev_yoy_pct))} toneVals={rows.map((r) => r.rev_yoy_pct)} />
                <CmpRow label="RPO Order Book YoY" vals={rows.map((r) => fmtPct(r.rpo_yoy_pct))} toneVals={rows.map((r) => r.rpo_yoy_pct)} />
                <CmpRow label="COGS % of Rev (lower better)" vals={rows.map((r) => fmtPct(r.cogs_pct_rev, false))} />
                <CmpRow label="Gross Margin" vals={rows.map((r) => fmtPct(r.gross_margin_pct, false))} />
                <CmpRow label="Operating Margin" vals={rows.map((r) => fmtPct(r.op_margin_pct))} toneVals={rows.map((r) => r.op_margin_pct)} />
                <CmpRow label="FCF Margin" vals={rows.map((r) => fmtPct(r.fcf_margin_pct))} toneVals={rows.map((r) => r.fcf_margin_pct)} />
                <CmpRow label="Forward P/E" vals={rows.map((r) => (r.forward_pe ? `${r.forward_pe.toFixed(1)}x${r.peer_pe_premium_flag ? ' ⚠' : ''}` : '—'))} />
                <CmpRow label="Rev DCF Implied 10Y Growth" vals={rows.map((r) => fmtPct(r.implied_10y_growth_pct, false))} />
                <CmpRow label="Cash % of Assets" vals={rows.map((r) => (r.cash_pct_of_assets !== null && r.cash_pct_of_assets !== undefined ? `${r.cash_pct_of_assets.toFixed(1)}%${r.cash_is_material ? '' : ' (<10%)'}` : '—'))} />
                <CmpRow label="Insider Signal (Form 4)" vals={rows.map((r) => r.insider_signal || '—')} />
                <CmpRow label="60D Backtest Sell Hit" vals={rows.map((r) => (r.backtest_60d_sell_hit_pct !== null && r.backtest_60d_sell_hit_pct !== undefined ? `${r.backtest_60d_sell_hit_pct}%` : '—'))} />
                <CmpRow label="5Y Sharpe Ratio" vals={rows.map((r) => (r.sharpe_5y !== null && r.sharpe_5y !== undefined ? r.sharpe_5y.toFixed(2) : '—'))} />
              </tbody>
            </table>
          </div>
        ) : (
          <div className="py-10 text-center text-xs text-[var(--ink-muted)]">Add tickers to compare them side by side.</div>
        )}
      </div>
    </div>
  );
};

const CmpRow: React.FC<{ label: string; vals: string[]; toneVals?: (number | null | undefined)[] }> = ({
  label,
  vals,
  toneVals,
}) => (
  <tr>
    <td className="py-2 pr-3 font-sans text-[var(--ink-muted)]">{label}</td>
    {vals.map((v, i) => (
      <td key={i} className={`py-2 px-3 text-right ${toneVals ? clsTone(toneVals[i]) : 'text-[var(--ink-primary)]'}`}>
        {v}
      </td>
    ))}
  </tr>
);
