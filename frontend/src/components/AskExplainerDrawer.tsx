import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, MessageCircle, Search, Send, X } from 'lucide-react';
import { GLOSSARY_LIST, METRIC_GLOSSARY } from '../data/glossary';
import type { AnalysisResponse } from '../types';
import { fmtMoney, fmtPct, fmtPrice } from '../utils/format';

interface Props {
  open: boolean;
  initialMetricId?: string | null;
  data: AnalysisResponse | null;
  onClose: () => void;
}

interface ChatMsg {
  role: 'user' | 'assistant';
  text: string;
}

function answerQuestion(qRaw: string, data: AnalysisResponse | null, metricId?: string | null): string {
  const q = (metricId || qRaw).toLowerCase();
  if (!data) {
    const entry = metricId ? METRIC_GLOSSARY[metricId] : GLOSSARY_LIST.find((g) => q.includes(g.term.toLowerCase()));
    return entry
      ? `**${entry.term}** — ${entry.what}\n\nWhy it matters: ${entry.why}\nHow to read it: ${entry.howToRead}`
      : 'Load a stock first and I will explain every metric using that company’s exact live numbers!';
  }

  const s = data.symbol;
  const ue = data.business_model.unit_economics;
  const moat = data.business_model.competitive_moat;
  const rm = data.business_model.rate_cashflow_mechanics;
  const ur = data.unclaimed_revenue;
  const bt60 = data.backtest.horizons?.['60'];

  if (metricId === 'sell_score' || /sell score|should i sell|exit|trim/.test(q)) {
    const top = [...data.sell_readiness.pillars].sort((a, b) => b.score - a.score).slice(0, 2);
    return `${s}'s Sell Readiness Score is **${data.sell_readiness.score}/100** (${data.buy_readiness.action_zone}).\n\nMain drivers pushing sell caution right now:\n• **${top[0].label} (${top[0].score}/100):** ${top[0].summary}\n• **${top[1].label} (${top[1].score}/100):** ${top[1].summary}\n\nGuidance: ${data.sell_readiness.action_guidance}`;
  }
  if (metricId === 'buy_score' || /buy score|good buy|entry|accumulate/.test(q)) {
    return `${s}'s Buy Readiness Score is **${data.buy_readiness.score}/100** (${data.buy_readiness.action_zone}).\n\n${data.buy_readiness.bull_signals.length ? 'Constructive signals:\n• ' + data.buy_readiness.bull_signals.join('\n• ') : 'No overwhelming buy-zone triggers right now — watch for a quality pullback or accelerating RPO order book.'}`;
  }
  if (metricId === 'reverse_dcf' || /reverse dcf|priced in|implied growth|valuation/.test(q)) {
    const r = data.reverse_dcf;
    return r.available
      ? `At **${fmtPrice(data.quote.price)}**, Reverse DCF shows the market is pricing **~${r.implied_10y_growth_pct}%/yr revenue growth for 10 years** (assuming ${r.assumed_fcf_margin_pct}% FCF margin and ${r.assumed_wacc_pct}% WACC).\n\nCompare that against ${s}'s actual YoY revenue growth (**${fmtPct(ue.revenue_growth_yoy_pct)}**). When implied growth sits far above actual growth, expectations are tight and misses hurt harder.`
      : `Reverse DCF needs positive enterprise value and revenue to solve implied growth for ${s}.`;
  }
  if (metricId === 'rpo' || metricId === 'deferred_rev' || metricId === 'book_to_bill' || /rpo|order book|backlog|deferred|billings/.test(q)) {
    const lat = ur.latest;
    return ur.available && lat
      ? `For ${s}: **${ur.headline}**\n• RPO (multi-year order book): ${lat.rpo ? fmtMoney(lat.rpo) : 'N/A'} (${fmtPct(lat.rpo_yoy_pct)} YoY)\n• Deferred Revenue: ${fmtMoney(lat.deferred_revenue)} (${fmtPct(lat.deferred_yoy_pct)} YoY)\n• Book-to-Bill: ${lat.book_to_bill_x ? lat.book_to_bill_x.toFixed(2) + 'x' : 'N/A'} · Recognized Revenue YoY: ${fmtPct(lat.rev_yoy_pct)}.\n\n${ur.explanation}`
      : `${s} does not report material upfront RPO or deferred revenue in SEC XBRL — focus on margins, cash flow, and peer trends instead.`;
  }
  if (metricId === 'cogs_pct' || metricId === 'gross_margin' || /cogs|procurement|cost|moat|margin/.test(q)) {
    return `${s}'s COGS is **${fmtPct(moat.company_cogs_pct, false)}** of revenue (peer median: ${fmtPct(moat.peer_median_cogs_pct, false)}), giving Gross Margin **${fmtPct(moat.company_gross_margin_pct, false)}** vs **${fmtPct(moat.peer_median_gross_margin_pct, false)}** peers.\n\n${moat.cost_summary}`;
  }
  if (metricId === 'cash_gate' || /cash|rate hike|interest|treasury/.test(q)) {
    return `${s}'s cash & ST investments are **${rm.cash_pct_of_assets ?? '—'}% of total assets** (${rm.cash_is_material ? '≥10% — secondary treasury factor' : '<10% — excluded as non-core'}).\n\n${rm.explanation}`;
  }
  if (metricId === 'backtest_pit' || /backtest|accurate|history|would selling/.test(q)) {
    return bt60
      ? `On ${s} (60-session point-in-time replay with zero look-ahead bias):\n• **SELL_REVIEW avoided losses:** ${bt60.sell_avoided_losses}/${bt60.sell_signals} times (${bt60.sell_hit_rate_pct ?? '—'}% hit rate, mean sale advantage ${fmtPct(bt60.mean_sale_advantage_pct)}).\n• **BUY_ZONE positive:** ${bt60.buy_positive}/${bt60.buy_signals} times (avg forward ${fmtPct(bt60.buy_avg_forward_ret_pct)}).\n• **Strategy vs Buy & Hold:** ${fmtPct(bt60.strategy_stats.total_ret_pct)} (Max DD ${bt60.strategy_stats.max_dd_pct}%, Sharpe ${bt60.strategy_stats.sharpe ?? '—'}) vs ${fmtPct(bt60.buy_and_hold_stats.total_ret_pct)} (Max DD ${bt60.buy_and_hold_stats.max_dd_pct}%).\nVerdict: **${bt60.verdict}**.`
      : `Point-in-time backtest unavailable for ${s}.`;
  }
  if (metricId === 'monte_carlo' || /monte carlo|forecast|90 day|cone|range/.test(q)) {
    const mc = data.monte_carlo;
    return mc?.available
      ? `Over the next ~90 calendar days (2,000 fat-tailed paths for ${s}):\n• **p10–p90 range:** ${fmtPrice(mc.p10_90d)} – ${fmtPrice(mc.p90_90d)} (median ${fmtPrice(mc.p50_90d)})\n• **Prob ≥ +15%:** ${mc.prob_up_15pct}% · **Prob ≤ −15%:** ${mc.prob_down_15pct}%\n• **Prob hitting Balanced ATR stop (${fmtPrice(mc.atr_stop)}):** ${mc.prob_hit_atr_stop_pct ?? '—'}%.`
      : `Monte Carlo cone unavailable for ${s}.`;
  }
  if (
    ['piotroski_f', 'altman_z', 'roic', 'sloan_accruals', 'true_fcf_dilution', 'working_capital_dso'].includes(metricId || '') ||
    /piotroski|altman|z-score|f-score|roic|roe|balance sheet|solvency|accrual|dilution|dso|inventory|accounting|leverage/.test(q)
  ) {
    const acc = data.accounting;
    if (!acc || !acc.available) return `Detailed accounting metrics were unavailable for ${s}.`;
    const pio = acc.piotroski;
    const az = acc.altman_z;
    const eff = acc.efficiency;
    const qual = acc.quality;
    const liq = acc.liquidity;
    const lev = acc.leverage;
    const lines = [
      `**Accounting Health for ${s}: Grade ${acc.grade} (${acc.score_100}/100)**`,
      `• **Piotroski F-Score:** ${pio ? `${pio.score}/${pio.evaluated} (${pio.verdict})` : '—'}`,
      `• **Altman Z-Score:** ${az?.applicable && az.score !== null ? `${az.score.toFixed(2)} (${az.zone})` : az?.zone || '—'}`,
      `• **ROIC / ROE / ROA:** ${eff?.roic_pct ?? '—'}% / ${eff?.roe_pct ?? '—'}% / ${eff?.roa_pct ?? '—'}%`,
      `• **Current / Quick Ratio:** ${liq?.current_ratio ?? '—'}x / ${liq?.quick_ratio ?? '—'}x · **D/E:** ${lev?.debt_to_equity ?? '—'}x · **Net Debt/EBITDA:** ${lev?.net_debt_to_ebitda ?? '—'}x`,
      `• **Sloan Accruals:** ${qual?.sloan_accruals_pct ?? '—'}% · **True FCF (ex-SBC):** ${qual?.true_fcf_margin_pct ?? '—'}% · **YoY Share Δ:** ${qual?.share_dilution_yoy_pct ?? '—'}%`,
    ];
    if (acc.green_flags.length) lines.push(`\n**Green Flags:** ${acc.green_flags.join(' · ')}`);
    if (acc.red_flags.length) lines.push(`\n**Red Flags:** ${acc.red_flags.join(' · ')}`);
    return lines.join('\n');
  }
  if (metricId === 'form4_insiders' || /insider|form 4|ceo|cfo/.test(q)) {
    return `Form 4 open-market status for ${s}: **${data.insiders.signal.replace('_', ' ')}**.\n${data.insiders.summary}\nNote: RSU grants and tax withholdings are filtered out—only real open-market buys (P) and sales (S) appear.`;
  }
  if (metricId === 'politician_trades' || metricId === 'reddit_buzz' || /congress|politician|pelosi|senator|lawmaker|reddit|wsb|unusual whales|capitol/.test(q)) {
    const p = data.politicians;
    if (!p) return `Congressional trading and Reddit buzz data were not loaded for ${s}.`;
    const rb = p.reddit_buzz;
    const redditLine = rb.in_top_300
      ? `Reddit Top-300 Rank: **#${rb.rank}** (${rb.mentions} mentions in 24h, ${rb.upvotes} upvotes${rb.rank_change_24h !== null ? `, ${rb.rank_change_24h >= 0 ? '+' : ''}${rb.rank_change_24h} rank vs yesterday` : ''}).`
      : `Reddit Buzz: currently outside the ApeWisdom Top 300 trending tickers (quiet retail chatter).`;
    return `**US Congress & Community Radar for ${s}**\n• Signal: **${p.signal.replace('_', ' ')}**\n• 12M Disclosures: **${p.recent_12m_buys} buys** (${fmtMoney(p.recent_12m_buy_usd, 0)} est.) vs **${p.recent_12m_sells} sells** (${fmtMoney(p.recent_12m_sell_usd, 0)} est.)\n• Party split: D ${p.dem_buys_12m}B/${p.dem_sells_12m}S · R ${p.rep_buys_12m}B/${p.rep_sells_12m}S${p.avg_reporting_gap_days !== null ? ` · Avg lag ${p.avg_reporting_gap_days}d` : ''}\n• ${redditLine}\n\n${p.summary}`;
  }
  if (metricId === 'analyst_target' || /analyst|wall street|target|refinitiv|factset/.test(q)) {
    const qt = data.quote;
    const up = qt.target_mean_price && qt.price ? ((qt.target_mean_price / qt.price) - 1) * 100 : null;
    return `**Wall Street Analyst Consensus for ${s}**\n• **Mean 12M Target:** ${fmtPrice(qt.target_mean_price)} (${up !== null ? fmtPct(up) : '—'} implied)\n• **Coverage:** ${qt.analyst_count ?? '—'} sell-side equity analysts · **Range:** ${fmtPrice(qt.target_low_price)} – ${fmtPrice(qt.target_high_price)}\n• **Consensus Key:** ${qt.recommendation_key || '—'}\n\n*Who are these analysts?* Yahoo Finance aggregates anonymized sell-side estimates from Refinitiv/LSEG and FactSet (major brokerages & banks) — individual analyst/firm names aren’t exposed in the free API. Always cross-check against Reverse DCF and our ML Conformal 60D range.`;
  }
  if (metricId === 'range_52w' || /52.?week|52w range|yearly high|yearly low/.test(q)) {
    const lo = data.quote.fifty_two_week_low;
    const hi = data.quote.fifty_two_week_high;
    const p = data.quote.price;
    const pct = lo && hi && hi > lo ? ((p - lo) / (hi - lo)) * 100 : null;
    return `**52-Week Range for ${s}:** ${fmtPrice(lo)} – ${fmtPrice(hi)} (current **${fmtPrice(p)}**, sitting at **${pct !== null ? pct.toFixed(0) : '—'}%** of the range).\n\n52W × Quality quadrant: **${data.high_52w_synthesis.label}** — ${data.high_52w_synthesis.explanation}`;
  }
  if (metricId === 'ml_conformal_target' || /conformal|tabpfn|ml target|ml forecast|60d target|vegaml/.test(q)) {
    const ml = data.ml_forecast;
    return ml?.available
      ? `**ML Conformal 60D Price Target for ${s}**\n• **Median:** ${fmtPrice(ml.median_price)} (${fmtPct(ml.pred_ret_60d_pct)})\n• **80% Conformal Band:** ${fmtPrice(ml.low_80_price)} – ${fmtPrice(ml.high_80_price)}\n• **Calibrated P(Up 60D):** ${ml.prob_up_60d_pct}%\n• **Out-of-sample calibration (${ml.cal_samples} obs):** Dir Acc **${ml.cal_directional_acc_pct}%**, MAE **${ml.cal_mae_pct}%**\n\n${ml.caveat}`
      : `ML Conformal 60D forecast unavailable for ${s}.`;
  }
  if (metricId === 'price_trajectory_chart' || /how to read.*chart|price trajectory|triangle|diamond|square|dots/.test(q)) {
    return `**How to read the Price Trajectory chart:**\n• **Price Line & SMAs:** Main trend vs. 50-day & 200-day moving averages\n• **Dots (Earnings):** Green = beat EPS, Red = miss EPS\n• **Triangles (ML Anomalies):** Blue = accumulation spike, Orange = distribution spike, Purple = volatility shock\n• **Diamonds (Form 4):** Open-market officer/director buys (green) & sells (red)\n• **Squares (Congress):** Disclosed US House/Senate STOCK Act buys & sells\n• **Dashed Vertical Lines:** Major Fed hikes/cuts & CPI peak milestones`;
  }
  if (metricId === 'rsi_obv' || /\brsi\b|\bobv\b/.test(q)) {
    return `**RSI (14) & OBV for ${s}:** RSI is **${data.technicals.rsi14?.toFixed(1) ?? '—'}** (≥70 overbought, ≤30 oversold) and On-Balance Volume trend is **${data.technicals.obv_trend}** (accumulation = money flowing in on up days; distribution = flowing out on down days).`;
  }
  if (metricId === 'us_net_liquidity' || metricId === 'move_collateral' || /liquidity|howell|soma|tga|rrp|reverse repo|move|sofr|dxy|collateral/.test(q)) {
    const lq = data.liquidity;
    if (!lq || !lq.available || !lq.snapshot) return `US Net Liquidity data were unavailable for ${s}.`;
    const sn = lq.snapshot;
    const sens = lq.stock_sensitivity;
    return [
      `**US Net Liquidity & Collateral Stress: ${lq.score_100}/100 · ${lq.cycle_phase}**`,
      `• **Net Liquidity:** $${sn.net_liq_t?.toFixed(2) ?? '—'}T (13W: ${sn.chg_13w_b !== null ? `${sn.chg_13w_b > 0 ? '+' : ''}$${sn.chg_13w_b.toFixed(0)}B` : '—'})`,
      `• **Components:** SOMA $${sn.soma_t?.toFixed(2) ?? '—'}T − TGA $${sn.tga_b?.toFixed(0) ?? '—'}B − ON RRP $${sn.rrp_b?.toFixed(1) ?? '—'}B`,
      `• **Collateral Vol (^MOVE):** ${sn.move ?? '—'} · **SOFR−EFFR:** ${sn.sofr_effr_spread_bps ?? '—'} bps · **DXY 3M:** ${sn.dxy_3m_pct ?? '—'}%`,
      sens?.available ? `• **${s} Sensitivity:** ${sens.summary}` : '',
      `• **Suggested Posture:** ${lq.portfolio_tilt}`,
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (metricId === 'effr_regime' || metricId === 'ols_beta_10y' || metricId === 'ols_beta_cpi' || /macro|fed|cpi|inflation|yield/.test(q)) {
    const rr = data.macro_analysis.rate_regimes || [];
    const lines = rr.map((r) => `• ${r.regime}: ${r.months} mo · med ${fmtPct(r.median_monthly_pct)} · vs S&P ${fmtPct(r.vs_spx_median_pct)}`).join('\n');
    return `Macro summary for ${s} (completed months, monthly-average EFFR):\n${lines}\n\nOLS 10Y Yield Beta: ${data.macro_analysis.ols?.beta_10y_per_100bps ?? '—'}%/mo per +100 bps (p=${data.macro_analysis.ols?.p_10y ?? '—'}).`;
  }

  // Fallback: match glossary entry by keyword
  const hit = GLOSSARY_LIST.find((g) => g.term.toLowerCase().includes(q) || g.what.toLowerCase().includes(q) || q.includes(g.id.replace('_', ' ')));
  if (hit) {
    return `**${hit.term}**\n${hit.what}\n\nWhy it matters: ${hit.why}\nHow to read it: ${hit.howToRead}`;
  }
  return `Try asking about ${s}'s **sell score**, **buy score**, **Reverse DCF**, **RPO order book**, **COGS vs peers**, **Form 4 insiders**, **90-day Monte Carlo cone**, **macro rate regimes**, or **backtest accuracy** — or browse the Glossary tab!`;
}

export const AskExplainerDrawer: React.FC<Props> = ({ open, initialMetricId, data, onClose }) => {
  const [mode, setMode] = useState<'ask' | 'glossary'>('ask');
  const [input, setInput] = useState('');
  const [filter, setFilter] = useState('');
  const [msgs, setMsgs] = useState<ChatMsg[]>([]);

  useEffect(() => {
    if (open && initialMetricId) {
      setMode('ask');
      const entry = METRIC_GLOSSARY[initialMetricId];
      const qText = entry ? `Explain ${entry.term} for ${data?.symbol || 'this stock'}` : `Explain ${initialMetricId}`;
      const ans = answerQuestion(qText, data, initialMetricId);
      setMsgs((prev) => [...prev.slice(-8), { role: 'user', text: qText }, { role: 'assistant', text: ans }]);
    }
  }, [open, initialMetricId, data]);

  const filteredGlossary = useMemo(() => {
    const f = filter.trim().toLowerCase();
    if (!f) return GLOSSARY_LIST;
    return GLOSSARY_LIST.filter(
      (g) => g.term.toLowerCase().includes(f) || g.what.toLowerCase().includes(f) || g.category.toLowerCase().includes(f)
    );
  }, [filter]);

  const ask = (q: string, metricId?: string) => {
    const text = q.trim();
    if (!text) return;
    const ans = answerQuestion(text, data, metricId);
    setMsgs((prev) => [...prev.slice(-10), { role: 'user', text }, { role: 'assistant', text: ans }]);
    setInput('');
  };

  if (!open) return null;

  const quickPrompts = [
    `Why is ${data?.symbol || 'this stock'}'s sell score what it is?`,
    'What does Reverse DCF mean here?',
    'Explain the order book / RPO',
    'How accurate was the backtest?',
    'Check balance sheet & accounting health',
    'How is US Net Liquidity right now?',
    'Explain the 90-day Monte Carlo cone',
    'Are politicians or Reddit trading this?',
  ];

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-xs">
      <div className="w-full max-w-md h-full bg-[var(--bg-card)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col">
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between">
          <div>
            <div className="font-serif-display text-2xl text-[var(--ink-primary)]">Ask &amp; Understand ExitLens</div>
            <div className="text-[11px] text-[var(--ink-muted)]">Plain-English guide using {data?.symbol || 'live'} numbers</div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--ink-muted)] cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-5 pt-3 flex gap-2 border-b border-[var(--border-subtle)]">
          <button
            onClick={() => setMode('ask')}
            className={`pb-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 cursor-pointer ${mode === 'ask' ? 'border-[var(--accent-gold)] text-[var(--ink-primary)]' : 'border-transparent text-[var(--ink-muted)]'}`}
          >
            <MessageCircle className="w-3.5 h-3.5" /> Ask about {data?.symbol || 'Stock'}
          </button>
          <button
            onClick={() => setMode('glossary')}
            className={`pb-2.5 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 cursor-pointer ${mode === 'glossary' ? 'border-[var(--accent-gold)] text-[var(--ink-primary)]' : 'border-transparent text-[var(--ink-muted)]'}`}
          >
            <BookOpen className="w-3.5 h-3.5" /> Glossary ({GLOSSARY_LIST.length})
          </button>
        </div>

        {mode === 'ask' ? (
          <>
            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {msgs.length === 0 && (
                <div className="space-y-2">
                  <p className="text-xs text-[var(--ink-muted)]">Click any ⓘ icon on the page, or tap a question below:</p>
                  {quickPrompts.map((p) => (
                    <button
                      key={p}
                      onClick={() => ask(p)}
                      className="w-full text-left px-3 py-2 rounded-xl text-xs bg-[var(--bg-subtle)] hover:border-[var(--accent-gold)]/50 border border-[var(--border-subtle)] text-[var(--ink-primary)] cursor-pointer"
                    >
                      {p}
                    </button>
                  ))}
                </div>
              )}
              {msgs.map((m, i) => (
                <div
                  key={i}
                  className={`rounded-xl px-3.5 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                    m.role === 'user'
                      ? 'bg-slate-900 text-amber-100 dark:bg-amber-300/20 dark:text-amber-100 ml-8'
                      : 'subtle-surface text-[var(--ink-primary)] mr-4'
                  }`}
                >
                  {m.text.replace(/\*\*/g, '')}
                </div>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                ask(input);
              }}
              className="p-4 border-t border-[var(--border-subtle)] flex gap-2"
            >
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder={`Ask about ${data?.symbol || 'any metric'}…`}
                className="flex-1 px-3 py-2 rounded-xl text-xs bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
              />
              <button type="submit" className="px-3 py-2 rounded-xl bg-slate-900 text-amber-100 hover:bg-slate-800 cursor-pointer">
                <Send className="w-3.5 h-3.5" />
              </button>
            </form>
          </>
        ) : (
          <div className="flex-1 overflow-y-auto p-5 space-y-3">
            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-[var(--ink-muted)]" />
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter metrics (e.g. RPO, Sharpe, DCF)..."
                className="w-full pl-8 pr-3 py-2 rounded-xl text-xs bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]"
              />
            </div>
            {filteredGlossary.map((g) => (
              <div key={g.id} className="subtle-surface p-3.5 space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <strong className="text-[var(--ink-primary)]">{g.term}</strong>
                  <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-[var(--bg-card)] text-[var(--ink-muted)]">{g.category}</span>
                </div>
                <p className="text-[var(--ink-muted)]">{g.what}</p>
                <p className="text-[11px] text-[var(--ink-primary)]"><strong>How to read:</strong> {g.howToRead}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
