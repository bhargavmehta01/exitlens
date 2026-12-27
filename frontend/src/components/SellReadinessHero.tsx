import React from 'react';
import { AlertTriangle, Calendar, ExternalLink, TrendingDown, TrendingUp } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';

interface Props {
  data: AnalysisResponse;
}

const TIER_STYLES = {
  rose: {
    ring: '#e11d48',
    badge: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30',
    bar: 'bg-rose-500',
  },
  amber: {
    ring: '#d97706',
    badge: 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30',
    bar: 'bg-amber-500',
  },
  slate: {
    ring: '#64748b',
    badge: 'bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-500/30',
    bar: 'bg-slate-500',
  },
  emerald: {
    ring: '#059669',
    badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    bar: 'bg-emerald-500',
  },
};

export const SellReadinessHero: React.FC<Props> = ({ data }) => {
  const { company, quote, sell_readiness: sr, earnings_playbook, technicals } = data;
  const style = TIER_STYLES[sr.color] || TIER_STYLES.slate;
  const nxt = earnings_playbook.next_earnings;

  const pct = Math.max(0, Math.min(100, sr.score));
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference * (1 - pct / 100);

  const upsidePct =
    quote.target_mean_price && quote.price
      ? (quote.target_mean_price / quote.price - 1) * 100
      : null;

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      {/* Left: Company header & live snapshot */}
      <div className="lg:col-span-7 card-surface p-6 flex flex-col justify-between gap-5">
        <div>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <div className="flex items-center gap-2.5 flex-wrap">
                <span className="font-mono-num text-xs font-semibold px-2.5 py-0.5 rounded-md bg-[var(--accent-gold-soft)] text-[var(--ink-primary)] border border-[var(--accent-gold)]/30">
                  {company.symbol}
                </span>
                <span className="text-xs text-[var(--ink-muted)]">
                  {company.exchange || 'US'} · {company.sector || 'Equity'}
                  {company.industry ? ` · ${company.industry}` : ''}
                </span>
                {company.website && (
                  <a
                    href={company.website}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1"
                  >
                    Site <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              <h1 className="font-serif-display text-4xl sm:text-5xl tracking-tight mt-2 text-[var(--ink-primary)]">
                {company.name}
              </h1>
            </div>

            <div className="text-left sm:text-right">
              <div className="font-mono-num text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">
                {fmtPrice(quote.price)}
              </div>
              <div className={`font-mono-num text-sm font-medium inline-flex items-center gap-1 mt-0.5 ${clsTone(quote.day_change_pct)}`}>
                {quote.day_change_pct >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                {fmtPct(quote.day_change_pct)} today
              </div>
            </div>
          </div>

          {/* Earnings countdown alert */}
          {nxt.date && (
            <div
              className={`mt-4 px-3.5 py-2.5 rounded-xl border flex items-center justify-between flex-wrap gap-2 text-xs ${
                nxt.is_imminent
                  ? 'bg-amber-500/10 border-amber-500/35 text-amber-900 dark:text-amber-200'
                  : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--ink-muted)]'
              }`}
            >
              <div className="flex items-center gap-2">
                {nxt.is_imminent ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <Calendar className="w-4 h-4 shrink-0" />}
                <span>
                  Next earnings:{' '}
                  <strong className="font-mono-num text-[var(--ink-primary)]">
                    {nxt.date}
                    {nxt.is_estimate ? ' (est.)' : ''}
                  </strong>
                  {nxt.days_away !== null && (
                    <span className="ml-1.5">
                      ({nxt.days_away >= 0 ? `in ${nxt.days_away} days` : `${Math.abs(nxt.days_away)}d ago`})
                    </span>
                  )}
                </span>
              </div>
              <div className="font-mono-num">
                {nxt.eps_avg !== null && nxt.eps_avg !== undefined && (
                  <span>Cons. EPS: ${nxt.eps_avg.toFixed(2)}</span>
                )}
                {nxt.rev_avg !== null && nxt.rev_avg !== undefined && (
                  <span className="ml-3">Rev: {fmtMoney(nxt.rev_avg, 2)}</span>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Key metrics strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[var(--border-subtle)]">
          <MetricCell label="Market Cap" value={fmtMoney(quote.market_cap)} />
          <MetricCell
            label="Fwd P/E · EV/Rev"
            value={`${quote.forward_pe ? quote.forward_pe.toFixed(1) + 'x' : '—'} · ${quote.ev_to_revenue ? quote.ev_to_revenue.toFixed(1) + 'x' : '—'}`}
          />
          <MetricCell
            label="52W Range"
            value={`${fmtPrice(quote.fifty_two_week_low)}–${fmtPrice(quote.fifty_two_week_high)}`}
            sub={`${fmtPct(technicals.pct_from_52w_high)} vs high`}
          />
          <MetricCell
            label="Analyst Target"
            value={quote.target_mean_price ? fmtPrice(quote.target_mean_price) : '—'}
            sub={upsidePct !== null ? `${fmtPct(upsidePct)} implied` : undefined}
            tone={upsidePct !== null ? (upsidePct > 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400') : undefined}
          />
          <MetricCell label="1M / 3M Return" value={`${fmtPct(technicals.ret_1m_pct)} / ${fmtPct(technicals.ret_3m_pct)}`} />
          <MetricCell label="1Y Return" value={fmtPct(technicals.ret_1y_pct)} tone={clsTone(technicals.ret_1y_pct)} />
          <MetricCell label="RSI (14)" value={technicals.rsi14 !== null ? technicals.rsi14.toFixed(1) : '—'} sub={technicals.rsi14 !== null ? (technicals.rsi14 >= 70 ? 'Overbought' : technicals.rsi14 <= 30 ? 'Oversold' : 'Neutral') : undefined} />
          <MetricCell label="Max 1Y Drawdown" value={fmtPct(technicals.max_dd_1y_pct, false)} sub={`Ann. Vol ${technicals.ann_volatility_pct ?? '—'}%`} />
        </div>
      </div>

      {/* Right: 6-Pillar Sell-Timing Readiness Gauge */}
      <div className="lg:col-span-5 card-surface p-6 flex flex-col gap-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[11px] uppercase tracking-[0.12em] text-[var(--ink-muted)] font-semibold">
              Sell-Timing Readiness Score
            </div>
            <div className={`inline-block mt-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium border ${style.badge}`}>
              {sr.tier}
            </div>
          </div>

          <div className="relative w-28 h-28 shrink-0">
            <svg viewBox="0 0 128 128" className="w-full h-full -rotate-90">
              <circle cx="64" cy="64" r={radius} stroke="currentColor" strokeOpacity="0.12" strokeWidth="10" fill="none" />
              <circle
                cx="64"
                cy="64"
                r={radius}
                stroke={style.ring}
                strokeWidth="10"
                strokeLinecap="round"
                fill="none"
                strokeDasharray={circumference}
                strokeDashoffset={strokeDashoffset}
                style={{ transition: 'stroke-dashoffset 0.7s ease' }}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <span className="font-mono-num text-3xl font-bold text-[var(--ink-primary)]">{sr.score}</span>
              <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">/ 100 risk</span>
            </div>
          </div>
        </div>

        <p className="text-xs leading-relaxed text-[var(--ink-muted)]">{sr.action_guidance}</p>

        {/* 6 pillars */}
        <div className="flex flex-col gap-2.5 pt-1 border-t border-[var(--border-subtle)]">
          {sr.pillars.map((p) => {
            const pBar =
              p.score >= 70 ? 'bg-rose-500' : p.score >= 55 ? 'bg-amber-500' : p.score <= 32 ? 'bg-emerald-500' : 'bg-slate-400';
            return (
              <div key={p.key} title={p.summary}>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-medium text-[var(--ink-primary)]">
                    {p.label} <span className="text-[var(--ink-muted)] font-normal">({p.weight}%)</span>
                  </span>
                  <span className="font-mono-num font-semibold text-[var(--ink-primary)]">{p.score}</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                  <div className={`h-full rounded-full ${pBar} transition-all duration-500`} style={{ width: `${p.score}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

const MetricCell: React.FC<{ label: string; value: string; sub?: string; tone?: string }> = ({
  label,
  value,
  sub,
  tone,
}) => (
  <div className="flex flex-col">
    <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">{label}</span>
    <span className={`font-mono-num text-sm font-semibold mt-0.5 ${tone || 'text-[var(--ink-primary)]'}`}>{value}</span>
    {sub && <span className="text-[10px] text-[var(--ink-muted)] font-mono-num">{sub}</span>}
  </div>
);
