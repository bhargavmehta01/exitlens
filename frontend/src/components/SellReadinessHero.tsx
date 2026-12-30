import React from 'react';
import { AlertTriangle, Calendar, ExternalLink, Star, TrendingDown, TrendingUp } from 'lucide-react';
import type { AnalysisResponse, DisciplineConfig } from '../types';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';
import { InfoTip } from './InfoTip';

interface Props {
  data: AnalysisResponse;
  discipline?: DisciplineConfig;
  isWatchlisted?: boolean;
  onToggleWatchlist?: () => void;
  onAskMetric?: (id: string) => void;
  onJumpTab?: (tab: 'earnings' | 'macro', anchorId?: string) => void;
}

const TIER_STYLES = {
  rose: { ring: '#e11d48', badge: 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30' },
  amber: { ring: '#d97706', badge: 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30' },
  slate: { ring: '#64748b', badge: 'bg-slate-500/12 text-slate-700 dark:text-slate-300 border-slate-500/30' },
  emerald: { ring: '#059669', badge: 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30' },
};

export const SellReadinessHero: React.FC<Props> = ({ data, discipline, isWatchlisted, onToggleWatchlist, onAskMetric, onJumpTab }) => {
  const { company, quote, sell_readiness: sr, buy_readiness: br, earnings_playbook, technicals, high_52w_synthesis: h52 } = data;
  const style = TIER_STYLES[sr.color] || TIER_STYLES.slate;
  const nxt = earnings_playbook.next_earnings;

  const cost = discipline ? parseFloat(discipline.costBasis) || 0 : 0;
  const tgt = discipline ? parseFloat(discipline.targetReturnPct) || 0 : 0;
  const gainPct = cost > 0 ? (quote.price / cost - 1) * 100 : null;
  const targetHit = tgt > 0 && gainPct !== null && gainPct >= tgt;

  const upsidePct = quote.target_mean_price && quote.price ? (quote.target_mean_price / quote.price - 1) * 100 : null;
  const lo52 = quote.fifty_two_week_low;
  const hi52 = quote.fifty_two_week_high;
  const has52w = lo52 !== null && hi52 !== null && hi52 > lo52;
  const pos52w = has52w ? Math.max(0, Math.min(100, ((quote.price - lo52) / (hi52 - lo52)) * 100)) : 50;
  const pctFromLow = lo52 && lo52 > 0 ? ((quote.price / lo52) - 1) * 100 : null;
  const pctFromHigh = hi52 && hi52 > 0 ? ((quote.price / hi52) - 1) * 100 : null;
  const analystSub = [
    upsidePct !== null ? `${fmtPct(upsidePct)}` : null,
    quote.analyst_count ? `${quote.analyst_count} analysts` : null,
    quote.target_low_price && quote.target_high_price ? `$${Math.round(quote.target_low_price)}–$${Math.round(quote.target_high_price)}` : null,
  ].filter(Boolean).join(' · ');

  return (
    <section className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-7 card-surface p-6 flex flex-col justify-between gap-4">
        <div>
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-mono-num text-xs font-semibold px-2.5 py-0.5 rounded-md bg-[var(--accent-gold-soft)] text-[var(--ink-primary)] border border-[var(--accent-gold)]/30">
                  {company.symbol}
                </span>
                {onToggleWatchlist && (
                  <button
                    type="button"
                    onClick={onToggleWatchlist}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium border transition cursor-pointer ${
                      isWatchlisted
                        ? 'bg-amber-400/15 border-amber-400/45 text-amber-800 dark:text-amber-200'
                        : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] hover:border-[var(--accent-gold)]/45'
                    }`}
                    title={isWatchlisted ? `Remove ${company.symbol} from saved watchlist` : `Save ${company.symbol} to watchlist`}
                  >
                    <Star className={`w-3 h-3 ${isWatchlisted ? 'fill-amber-400 text-amber-400' : ''}`} />
                    {isWatchlisted ? 'Watchlisted' : 'Save to Watchlist'}
                  </button>
                )}
                <span className="text-xs text-[var(--ink-muted)]">
                  {company.exchange || 'US'} · {company.sector || 'Equity'}
                  {company.industry ? ` · ${company.industry}` : ''}
                </span>
                {company.website && (
                  <a href={company.website} target="_blank" rel="noreferrer" className="text-xs text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1">
                    Site <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
              <h1 className="font-serif-display text-4xl sm:text-5xl tracking-tight mt-2 text-[var(--ink-primary)]">
                {company.name}
              </h1>
              <div className="flex items-center gap-2 flex-wrap mt-2">
                <span className="px-2.5 py-0.5 rounded-full text-[11px] font-medium bg-[var(--bg-subtle)] text-[var(--ink-primary)] border border-[var(--border-subtle)]">
                  52W × Quality: <strong>{h52.label}</strong>
                  <InfoTip id="high_52w_quality" symbol={company.symbol} onAsk={onAskMetric} />
                </span>
                {targetHit && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/35">
                    Target Return Hit (+{gainPct?.toFixed(1)}%)
                  </span>
                )}
                {data.business_model.competitive_moat.peer_pe_premium_flag && (
                  <span className="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                    Fwd P/E {data.business_model.competitive_moat.fpe_vs_peer_ratio}x Peers
                    <InfoTip id="peer_pe_flag" symbol={company.symbol} onAsk={onAskMetric} />
                  </span>
                )}
              </div>
            </div>

            <div className="text-left sm:text-right">
              <div className="font-mono-num text-3xl sm:text-4xl font-semibold text-[var(--ink-primary)]">{fmtPrice(quote.price)}</div>
              <div className={`font-mono-num text-sm font-medium inline-flex items-center gap-1 mt-0.5 ${clsTone(quote.day_change_pct)}`}>
                {quote.day_change_pct >= 0 ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                {fmtPct(quote.day_change_pct)} today
              </div>
            </div>
          </div>

          {nxt.date && (
            <div className={`mt-4 px-3.5 py-2 rounded-xl border flex items-center justify-between flex-wrap gap-2 text-xs ${
              nxt.is_imminent ? 'bg-amber-500/10 border-amber-500/35 text-amber-900 dark:text-amber-200' : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--ink-muted)]'
            }`}>
              <div className="flex items-center gap-2">
                {nxt.is_imminent ? <AlertTriangle className="w-4 h-4 shrink-0" /> : <Calendar className="w-4 h-4 shrink-0" />}
                <span>
                  Next earnings: <strong className="font-mono-num text-[var(--ink-primary)]">{nxt.date}{nxt.is_estimate ? ' (est.)' : ''}</strong>
                  {nxt.days_away !== null && <span className="ml-1.5">({nxt.days_away >= 0 ? `in ${nxt.days_away}d` : `${Math.abs(nxt.days_away)}d ago`})</span>}
                </span>
              </div>
              <div className="font-mono-num">
                {nxt.eps_avg !== null && nxt.eps_avg !== undefined && <span>EPS: ${nxt.eps_avg.toFixed(2)}</span>}
                {nxt.rev_avg !== null && nxt.rev_avg !== undefined && <span className="ml-3">Rev: {fmtMoney(nxt.rev_avg, 2)}</span>}
              </div>
            </div>
          )}
        </div>

        {/* 52-Week Price Range Bar */}
        {has52w && (
          <div className="rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] px-3.5 py-2.5 space-y-1.5">
            <div className="flex items-center justify-between text-[11px] flex-wrap gap-1">
              <span className="font-semibold text-[var(--ink-primary)] inline-flex items-center">
                52-Week Range
                <InfoTip id="range_52w" symbol={company.symbol} onAsk={onAskMetric} />
              </span>
              <span className="font-mono-num text-[10px] text-[var(--ink-muted)]">
                {pos52w.toFixed(0)}% of range
                {pctFromLow !== null && <span className="ml-2 text-emerald-600 dark:text-emerald-400">+{pctFromLow.toFixed(1)}% vs low</span>}
                {pctFromHigh !== null && <span className="ml-2 text-rose-600 dark:text-rose-400">{pctFromHigh.toFixed(1)}% vs high</span>}
              </span>
            </div>
            <div className="flex items-center gap-2.5 font-mono-num text-xs">
              <span className="text-[var(--ink-muted)] shrink-0">{fmtPrice(lo52)}</span>
              <div className="relative flex-1 h-2 rounded-full bg-gradient-to-r from-emerald-500/25 via-amber-400/25 to-rose-500/30 border border-[var(--border-subtle)]">
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-slate-900 dark:bg-amber-300 border-2 border-white dark:border-slate-900 shadow"
                  style={{ left: `${pos52w}%` }}
                  title={`Current: ${fmtPrice(quote.price)} (${pos52w.toFixed(0)}% of 52W range)`}
                />
              </div>
              <span className="text-[var(--ink-muted)] shrink-0">{fmtPrice(hi52)}</span>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-[var(--border-subtle)]">
          <MetricCell label="Market Cap" tip="market_cap" symbol={company.symbol} onAsk={onAskMetric} value={fmtMoney(quote.market_cap)} />
          <MetricCell label="Fwd P/E · EV/Rev" tip="fwd_pe_ev_rev" symbol={company.symbol} onAsk={onAskMetric} value={`${quote.forward_pe ? quote.forward_pe.toFixed(1) + 'x' : '—'} · ${quote.ev_to_revenue ? quote.ev_to_revenue.toFixed(1) + 'x' : '—'}`} />
          <MetricCell label="Rev DCF Implied G" tip="reverse_dcf" symbol={company.symbol} onAsk={onAskMetric} value={data.reverse_dcf.available ? `${data.reverse_dcf.implied_10y_growth_pct}%/yr` : '—'} sub="10Y priced in" />
          <MetricCell label="Analyst Target" tip="analyst_target" symbol={company.symbol} onAsk={onAskMetric} value={quote.target_mean_price ? fmtPrice(quote.target_mean_price) : '—'} sub={analystSub || undefined} tone={upsidePct !== null ? clsTone(upsidePct) : undefined} />
          <MetricCell label="1M / 3M Return" tip="momentum_returns" symbol={company.symbol} onAsk={onAskMetric} value={`${fmtPct(technicals.ret_1m_pct)} / ${fmtPct(technicals.ret_3m_pct)}`} />
          <MetricCell label="RSI (14) · OBV" tip="rsi_obv" symbol={company.symbol} onAsk={onAskMetric} value={`${technicals.rsi14?.toFixed(0) ?? '—'} · ${technicals.obv_trend === 'accumulation' ? 'Acc' : 'Dist'}`} />
          <MetricCell label="Insider (Form 4)" tip="form4_insiders" symbol={company.symbol} onAsk={onAskMetric} value={data.insiders.signal.replace('_', ' ')} tone={data.insiders.signal.includes('buy') ? 'text-emerald-600 dark:text-emerald-400' : data.insiders.signal.includes('sell') ? 'text-rose-600 dark:text-rose-400' : undefined} />
          <MetricCell label="60D Backtest Sell Hit" tip="backtest_sell_hit" symbol={company.symbol} onAsk={onAskMetric} value={data.backtest.horizons?.['60']?.sell_hit_rate_pct !== null && data.backtest.horizons?.['60']?.sell_hit_rate_pct !== undefined ? `${data.backtest.horizons['60'].sell_hit_rate_pct}%` : '—'} sub={`Sharpe ${data.risk_profile.sharpe_5y ?? '—'}`} />
        </div>

        {/* AI & Event Intelligence Strip — surfaces 30D TabPFN, Options Implied Move & 8-K Tone right up front */}
        {(data.direction_30d?.available || data.options_flow?.available || data.earnings_tone?.available) && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--border-subtle)] text-xs">
            {data.direction_30d?.available && (
              <button
                type="button"
                onClick={() => onJumpTab?.('macro', 'direction-30d')}
                className="text-left subtle-surface px-3 py-2 hover:border-sky-500/50 transition cursor-pointer"
                title="Click to open full 30-Day Direction Probability card in Macro & Risk"
              >
                <div className="text-[10px] uppercase tracking-wider text-sky-600 dark:text-sky-400 font-semibold">
                  30D Direction {data.direction_30d.tabpfn_active ? '· TabPFN' : ''} →
                </div>
                <div className="font-mono-num text-sm font-bold text-[var(--ink-primary)] mt-0.5">
                  P(Up): {data.direction_30d.prob_up_30d_pct}%
                </div>
                <div className="text-[10px] text-[var(--ink-muted)] truncate">
                  {data.direction_30d.conviction_tier} · AUC {data.direction_30d.roc_auc}
                </div>
              </button>
            )}
            {data.options_flow?.available && (
              <button
                type="button"
                onClick={() => onJumpTab?.('earnings', 'options-flow')}
                className="text-left subtle-surface px-3 py-2 hover:border-amber-500/50 transition cursor-pointer"
                title="Click to open full Options Implied Move & Skew card in Order Book & Insiders"
              >
                <div className="text-[10px] uppercase tracking-wider text-amber-700 dark:text-amber-300 font-semibold">
                  Options Implied Move →
                </div>
                <div className="font-mono-num text-sm font-bold text-[var(--ink-primary)] mt-0.5">
                  ±{data.options_flow.implied_move_pct}% <span className="text-[10px] font-normal text-[var(--ink-muted)]">by {data.options_flow.expiration}</span>
                </div>
                <div className="text-[10px] text-[var(--ink-muted)] truncate">
                  IV {data.options_flow.atm_iv_pct ?? '—'}% · P/C {data.options_flow.put_call_oi_ratio ?? '—'} · Skew {data.options_flow.skew_25d_pct ?? '—'}pp
                </div>
              </button>
            )}
            {data.earnings_tone?.available && (
              <button
                type="button"
                onClick={() => onJumpTab?.('earnings', 'earnings-tone')}
                className="text-left subtle-surface px-3 py-2 hover:border-emerald-500/50 transition cursor-pointer"
                title="Click to open SEC 8-K Earnings Release & Guidance Tone card in Order Book & Insiders"
              >
                <div className="text-[10px] uppercase tracking-wider text-emerald-700 dark:text-emerald-300 font-semibold">
                  8-K Mgmt Tone ({data.earnings_tone.engine === 'finbert_wsp' ? 'FinBERT' : 'Lex'}) →
                </div>
                <div className="font-mono-num text-sm font-bold text-[var(--ink-primary)] mt-0.5">
                  {(data.earnings_tone.latest_tone_100 ?? 0) > 0 ? '+' : ''}{data.earnings_tone.latest_tone_100}
                  {data.earnings_tone.qoq_delta != null && (
                    <span className="ml-1.5 text-[10px] font-normal text-[var(--ink-muted)]">
                      QoQ {data.earnings_tone.qoq_delta > 0 ? '+' : ''}{data.earnings_tone.qoq_delta}
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-[var(--ink-muted)] truncate">
                  {data.earnings_tone.guidance_posture}
                </div>
              </button>
            )}
          </div>
        )}
      </div>

      {/* Dual Buy vs Sell Readiness Card */}
      <div className="lg:col-span-5 card-surface p-6 flex flex-col gap-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="text-[11px] uppercase tracking-[0.12em] text-[var(--ink-muted)] font-semibold flex items-center">
              Dual Entry / Exit Verdict
              <InfoTip id="buy_score" symbol={company.symbol} onAsk={onAskMetric} />
              <InfoTip id="sell_score" symbol={company.symbol} onAsk={onAskMetric} />
            </div>
            <div className={`inline-block mt-1.5 px-3 py-1 rounded-full text-xs font-semibold border ${style.badge}`}>
              {br.action_zone}
            </div>
          </div>

          <div className="flex items-center gap-3 font-mono-num">
            <MiniRing score={br.score} label="BUY" color="#10b981" />
            <MiniRing score={sr.score} label="SELL" color={style.ring} />
          </div>
        </div>

        <p className="text-xs leading-relaxed text-[var(--ink-muted)]">{sr.action_guidance}</p>

        <div className="flex flex-col gap-2 pt-1 border-t border-[var(--border-subtle)]">
          {sr.pillars.map((p) => {
            const pBar = p.score >= 70 ? 'bg-rose-500' : p.score >= 55 ? 'bg-amber-500' : p.score <= 32 ? 'bg-emerald-500' : 'bg-slate-400';
            return (
              <div key={p.key} title={p.summary}>
                <div className="flex items-center justify-between text-xs mb-1">
                  <span className="font-medium text-[var(--ink-primary)]">
                    {p.label} <span className="text-[var(--ink-muted)] font-normal">({p.weight}%)</span>
                  </span>
                  <span className="font-mono-num font-semibold text-[var(--ink-primary)]">{p.score}</span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                  <div className={`h-full rounded-full ${pBar}`} style={{ width: `${p.score}%` }} />
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};

const MiniRing: React.FC<{ score: number; label: string; color: string }> = ({ score, label, color }) => {
  const r = 28;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - Math.max(0, Math.min(100, score)) / 100);
  return (
    <div className="relative w-18 h-18 shrink-0">
      <svg viewBox="0 0 72 72" className="w-full h-full -rotate-90">
        <circle cx="36" cy="36" r={r} stroke="currentColor" strokeOpacity="0.12" strokeWidth="7" fill="none" />
        <circle cx="36" cy="36" r={r} stroke={color} strokeWidth="7" strokeLinecap="round" fill="none" strokeDasharray={c} strokeDashoffset={offset} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="text-lg font-bold text-[var(--ink-primary)]">{score}</span>
        <span className="text-[8px] font-semibold text-[var(--ink-muted)] mt-0.5">{label}</span>
      </div>
    </div>
  );
};

const MetricCell: React.FC<{ label: string; value: string; sub?: string; tone?: string; tip?: string; symbol?: string; onAsk?: (id: string) => void }> = ({ label, value, sub, tone, tip, symbol, onAsk }) => (
  <div className="flex flex-col">
    <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
      {label}
      {tip && <InfoTip id={tip} symbol={symbol} onAsk={onAsk} />}
    </span>
    <span className={`font-mono-num text-sm font-semibold mt-0.5 capitalize ${tone || 'text-[var(--ink-primary)]'}`}>{value}</span>
    {sub && <span className="text-[10px] text-[var(--ink-muted)] font-mono-num truncate" title={sub}>{sub}</span>}
  </div>
);
