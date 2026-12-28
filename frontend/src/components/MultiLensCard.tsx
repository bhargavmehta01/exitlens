import React from 'react';
import { Compass } from 'lucide-react';
import type { LensCard } from '../types';
import { InfoTip } from './InfoTip';

interface Props {
  lenses: LensCard[];
  symbol?: string;
  onAskMetric?: (id: string) => void;
}

const SIG_STYLE: Record<LensCard['signal'], string> = {
  Buy: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
  Hold: 'bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-500/30',
  Trim: 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/35',
  Sell: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35',
};

export const MultiLensCard: React.FC<Props> = ({ lenses, symbol, onAskMetric }) => (
  <section className="card-surface p-5 sm:p-6">
    <div className="flex items-center justify-between flex-wrap gap-2 mb-4">
      <div>
        <div className="flex items-center gap-1.5">
          <Compass className="w-4 h-4 text-[var(--accent-gold)]" />
          <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
            5-Lens Buy / Sell Scorecard
            <InfoTip id="multi_lens" symbol={symbol} onAsk={onAskMetric} />
          </h3>
        </div>
        <p className="text-xs text-[var(--ink-muted)]">
          Multi-perspective quantitative rules inspired by value, growth, reverse-DCF, momentum, and event-risk lenses
        </p>
      </div>
    </div>

    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3">
      {lenses.map((l) => (
        <div key={l.name} className="subtle-surface p-3.5 flex flex-col justify-between gap-2.5">
          <div>
            <div className="flex items-center justify-between gap-1.5">
              <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase tracking-wider border ${SIG_STYLE[l.signal]}`}>
                {l.signal}
              </span>
              <span className="font-mono-num text-[10px] text-[var(--ink-muted)]">
                B:{l.score_buy} · S:{l.score_sell}
              </span>
            </div>
            <div className="text-sm font-semibold text-[var(--ink-primary)] mt-2 leading-tight">{l.name}</div>
            <div className="text-[10px] text-[var(--accent-gold)] font-medium">{l.subtitle}</div>
            <p className="text-[11px] text-[var(--ink-muted)] leading-relaxed mt-2">{l.rationale}</p>
          </div>
          <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-[var(--border-subtle)]">
            <div>
              <div className="text-[9px] uppercase text-[var(--ink-muted)]">Buy</div>
              <div className="w-full h-1.5 rounded-full bg-[var(--bg-card)] overflow-hidden mt-0.5">
                <div className="h-full bg-emerald-500 rounded-full" style={{ width: `${l.score_buy}%` }} />
              </div>
            </div>
            <div>
              <div className="text-[9px] uppercase text-[var(--ink-muted)]">Sell</div>
              <div className="w-full h-1.5 rounded-full bg-[var(--bg-card)] overflow-hidden mt-0.5">
                <div className="h-full bg-rose-500 rounded-full" style={{ width: `${l.score_sell}%` }} />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>
  </section>
);
