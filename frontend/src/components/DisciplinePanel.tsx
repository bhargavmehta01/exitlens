import React from 'react';
import { AlertTriangle, CheckCircle2, Shield, Target } from 'lucide-react';
import type { AnalysisResponse, DisciplineConfig } from '../types';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';
import { InfoTip } from './InfoTip';

interface Props {
  data: AnalysisResponse;
  config: DisciplineConfig;
  onChange: (next: DisciplineConfig) => void;
  schwabMatch?: { held: boolean; shares?: number; avg_cost?: number | null; accounts?: string[] } | null;
  onAskMetric?: (id: string) => void;
}

export const DisciplinePanel: React.FC<Props> = ({ data, config, onChange, schwabMatch, onAskMetric }) => {
  const price = data.quote.price;
  const shares = parseFloat(config.shares) || 0;
  const cost = parseFloat(config.costBasis) || 0;
  const targetPct = parseFloat(config.targetReturnPct) || 0;
  const lossLimit = parseFloat(config.lossLimitPct) || 0;

  const marketVal = shares * price;
  const gainUsd = cost > 0 && shares > 0 ? marketVal - shares * cost : null;
  const gainPct = cost > 0 ? ((price / cost - 1) * 100) : null;
  const targetHit = targetPct > 0 && gainPct !== null && gainPct >= targetPct;

  // Days to 1-year Long-Term Capital Gains
  let daysToLtcg: number | null = null;
  let isLongTerm = false;
  if (config.entryDate) {
    const heldDays = Math.floor((Date.now() - Date.parse(config.entryDate)) / 86400000);
    if (heldDays >= 365) {
      isLongTerm = true;
      daysToLtcg = 0;
    } else if (heldDays >= 0) {
      daysToLtcg = 365 - heldDays;
    }
  }

  // Exitwise-style 10th-percentile downside stress vs personal loss limit
  const stress20 = data.risk_profile.stress_downside_20d_pct || 0;
  const earnGap = data.earnings_playbook.next_earnings.is_imminent
    ? (data.earnings_playbook.summary.worst_10pct_gap_pct || 0)
    : 0;
  const worstStress = Math.max(stress20, earnGap);
  const stressTrimPct = lossLimit > 0 && worstStress > lossLimit
    ? Math.min(95, Math.ceil(100 * (1 - lossLimit / worstStress)))
    : 0;

  const activeAtrStop = data.technicals.atr_stops[config.riskAppetite];

  return (
    <div className="card-surface p-5 space-y-4 border-l-4 border-l-[var(--accent-gold)]">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <Target className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              My Exit Discipline &amp; Risk Appetite
              <InfoTip id="discipline_panel" symbol={data.symbol} onAsk={onAskMetric} />
            </h3>
          </div>
          <p className="text-xs text-[var(--ink-muted)]">
            Stored strictly in your own browser&apos;s <code className="font-mono-num">localStorage</code> — never uploaded, shared, or linked to any external account.
          </p>
          {schwabMatch?.held && (
            <button
              type="button"
              onClick={() =>
                onChange({
                  ...config,
                  shares: String(schwabMatch.shares ?? config.shares),
                  costBasis: schwabMatch.avg_cost != null ? String(schwabMatch.avg_cost) : config.costBasis,
                })
              }
              className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 cursor-pointer"
            >
              Pull from My Schwab ({schwabMatch.shares} sh @ {schwabMatch.avg_cost ? `$${schwabMatch.avg_cost}` : '—'})
            </button>
          )}
        </div>

        <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 border border-[var(--border-subtle)] text-xs">
          {(['conservative', 'balanced', 'aggressive'] as const).map((level) => (
            <button
              key={level}
              onClick={() => onChange({ ...config, riskAppetite: level })}
              className={`px-2.5 py-1 rounded-md capitalize cursor-pointer transition ${
                config.riskAppetite === level
                  ? 'bg-[var(--bg-card)] text-[var(--ink-primary)] font-semibold shadow-sm'
                  : 'text-[var(--ink-muted)]'
              }`}
            >
              {level}
            </button>
          ))}
        </div>
      </div>

      {/* Inputs row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <Field label="Shares Held">
          <input
            type="number"
            min="0"
            step="any"
            placeholder="e.g. 50"
            value={config.shares}
            onChange={(e) => onChange({ ...config, shares: e.target.value })}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
          />
        </Field>
        <Field label="Entry Avg Cost ($)">
          <input
            type="number"
            min="0"
            step="any"
            placeholder="e.g. 120"
            value={config.costBasis}
            onChange={(e) => onChange({ ...config, costBasis: e.target.value })}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
          />
        </Field>
        <Field label="Entry Date (LTCG Tax)">
          <input
            type="date"
            value={config.entryDate}
            onChange={(e) => onChange({ ...config, entryDate: e.target.value })}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
          />
        </Field>
        <Field label="Target Return (%)">
          <input
            type="number"
            min="0"
            step="any"
            placeholder="e.g. 40"
            value={config.targetReturnPct}
            onChange={(e) => onChange({ ...config, targetReturnPct: e.target.value })}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
          />
        </Field>
        <Field label="Max 20D Loss Limit (%)">
          <input
            type="number"
            min="0.1"
            max="100"
            step="0.5"
            placeholder="e.g. 10"
            value={config.lossLimitPct}
            onChange={(e) => onChange({ ...config, lossLimitPct: e.target.value })}
            className="w-full px-3 py-1.5 rounded-lg text-xs font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
          />
        </Field>
      </div>

      {/* Live discipline verdicts */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        {/* Return Target Check */}
        <div
          className={`rounded-xl border p-3 ${
            targetHit
              ? 'bg-amber-500/12 border-amber-500/40 text-amber-900 dark:text-amber-200'
              : 'subtle-surface text-[var(--ink-muted)]'
          }`}
        >
          <div className="font-semibold flex items-center gap-1.5 text-[var(--ink-primary)]">
            {targetHit ? <AlertTriangle className="w-4 h-4 text-amber-500" /> : <CheckCircle2 className="w-4 h-4 text-emerald-500" />}
            {targetHit ? 'Target Return Hit — Be Disciplined!' : 'Return Target Check'}
          </div>
          <div className="mt-1 font-mono-num">
            {gainPct !== null ? (
              <>
                Current P&amp;L: <strong className={clsTone(gainPct)}>{fmtPct(gainPct)}</strong>
                {gainUsd !== null && ` (${gainUsd >= 0 ? '+' : ''}${fmtMoney(gainUsd)})`}
              </>
            ) : (
              'Enter your average cost to track P&L vs target.'
            )}
          </div>
          {targetHit && (
            <div className="mt-1 text-[11px]">
              You already beat your +{targetPct}% goal. Consider trimming at least your initial principal or setting a tight stop.
            </div>
          )}
        </div>

        {/* Loss-Limit Trim Sizer (Exitwise) */}
        <div
          className={`rounded-xl border p-3 ${
            stressTrimPct > 0
              ? 'bg-rose-500/10 border-rose-500/35 text-rose-800 dark:text-rose-200'
              : 'subtle-surface text-[var(--ink-muted)]'
          }`}
        >
          <div className="font-semibold flex items-center gap-1.5 text-[var(--ink-primary)]">
            <Shield className="w-4 h-4 text-indigo-500" />
            {stressTrimPct > 0 ? `Trim ~${stressTrimPct}% to Fit Loss Limit` : 'Downside Stress Budget'}
            <InfoTip id="stress_10pct" symbol={data.symbol} onAsk={onAskMetric} />
          </div>
          <div className="mt-1 font-mono-num">
            Worst 10% 20D drop: <strong>-{stress20.toFixed(1)}%</strong>
            {earnGap > 0 && ` · Earn gap: -${earnGap.toFixed(1)}%`}
          </div>
          <div className="mt-1 text-[11px]">
            {lossLimit > 0
              ? stressTrimPct > 0
                ? `At a ${lossLimit}% loss limit, scaling exposure down by ~${stressTrimPct}% caps empirical tail risk.`
                : `Empirical 10th-pct drop fits inside your ${lossLimit}% limit.`
              : 'Set a max loss limit % to calculate proportional trim size.'}
          </div>
        </div>

        {/* ATR Trailing Stop & Tax Window */}
        <div className="subtle-surface p-3 text-[var(--ink-muted)]">
          <div className="font-semibold text-[var(--ink-primary)] flex items-center justify-between">
            <span className="inline-flex items-center">ATR Stop ({config.riskAppetite})<InfoTip id="atr_stop" symbol={data.symbol} onAsk={onAskMetric} /></span>
            <span className="font-mono-num text-sm">{activeAtrStop ? fmtPrice(activeAtrStop) : '—'}</span>
          </div>
          <div className="mt-1 text-[11px]">
            {activeAtrStop && (
              <>
                {((activeAtrStop / price - 1) * 100).toFixed(1)}% from current price ({data.technicals.atr14 ? `ATR $${data.technicals.atr14.toFixed(2)}` : ''}).
              </>
            )}
          </div>
          {config.entryDate && (
            <div className={`mt-1 text-[11px] font-mono-num ${isLongTerm ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
              {isLongTerm ? 'Long-term capital gains eligible (≥1 yr held)' : `${daysToLtcg} days left until Long-Term Cap Gains`}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1">
    <span className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold">{label}</span>
    {children}
  </label>
);
