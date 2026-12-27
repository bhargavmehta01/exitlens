import React, { useMemo } from 'react';
import type * as echarts from 'echarts';
import { Activity, AlertCircle, CheckCircle2, ExternalLink, Layers, Newspaper, ShieldAlert } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
  onAskMetric?: (id: string) => void;
}

export const EarningsBacklogSection: React.FC<Props> = ({ data, dark, onAskMetric }) => {
  const { earnings_playbook: ep, unclaimed_revenue: ur, insiders, anomalies, news, news_sentiment } = data;
  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const backlogChartOption = useMemo<echarts.EChartsOption>(() => {
    const rows = ur.series || [];
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', backgroundColor: dark ? '#0f172a' : '#fff', textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 48, top: 38, bottom: 32 },
      xAxis: { type: 'category', data: rows.map((r) => r.label), axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: [
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v}M`) }, splitLine: { lineStyle: { color: gridColor } } },
        { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { show: false } },
      ],
      series: [
        ...(ur.has_rpo ? [{ name: 'RPO Order Book ($M)', type: 'bar' as const, data: rows.map((r) => (r.rpo !== null ? +(r.rpo / 1e6).toFixed(1) : null)), itemStyle: { color: '#c69749', borderRadius: [4, 4, 0, 0] } }] : []),
        { name: 'Deferred Rev ($M)', type: 'bar', data: rows.map((r) => (r.deferred_revenue !== null ? +(r.deferred_revenue / 1e6).toFixed(1) : null)), itemStyle: { color: dark ? '#334155' : '#1e293b', borderRadius: [4, 4, 0, 0] } },
        { name: 'Rev YoY %', type: 'line', yAxisIndex: 1, data: rows.map((r) => r.rev_yoy_pct), lineStyle: { width: 2, color: '#38bdf8' } },
        { name: ur.has_rpo ? 'RPO YoY %' : 'Deferred YoY %', type: 'line', yAxisIndex: 1, data: rows.map((r) => (ur.has_rpo ? r.rpo_yoy_pct : r.deferred_yoy_pct)), lineStyle: { width: 2.2, color: '#10b981', type: 'dashed' } },
      ],
    };
  }, [ur, dark, textColor, gridColor]);

  const earningsChartOption = useMemo<echarts.EChartsOption>(() => {
    const evs = ep.events.slice(-12);
    return {
      backgroundColor: 'transparent',
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 48, right: 20, top: 38, bottom: 32 },
      xAxis: { type: 'category', data: evs.map((e) => e.date.slice(0, 7)), axisLabel: { color: textColor, fontSize: 10 }, axisLine: { lineStyle: { color: gridColor } } },
      yAxis: { type: 'value', axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' }, splitLine: { lineStyle: { color: gridColor } } },
      series: [
        { name: 'Pre-10D Run-Up', type: 'bar', data: evs.map((e) => e.pre_10d_pct), itemStyle: { color: '#64748b' } },
        { name: 'Post-1D Gap', type: 'bar', data: evs.map((e) => e.post_1d_pct), itemStyle: { color: '#c69749' } },
        { name: 'Post-5D Drift', type: 'bar', data: evs.map((e) => e.post_5d_pct), itemStyle: { color: '#10b981' } },
      ],
    };
  }, [ep.events, textColor, gridColor]);

  const insiderBadge = insiders.signal.includes('buy')
    ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
    : insiders.signal.includes('sell')
      ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/35'
      : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]';

  return (
    <section className="space-y-6">
      {/* Row 1: Order Book (RPO) prioritized + Historical Earnings */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              Order Book (RPO) &amp; Book-to-Bill
              <InfoTip id="rpo" symbol={data.symbol} onAsk={onAskMetric} />
              <InfoTip id="book_to_bill" symbol={data.symbol} onAsk={onAskMetric} />
            </h3>
          </div>
          <div className={`rounded-xl border p-3 text-xs ${ur.verdict === 'building' ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-800 dark:text-emerald-200' : ur.verdict === 'decelerating' ? 'bg-rose-500/12 border-rose-500/35 text-rose-800 dark:text-rose-200' : 'subtle-surface'}`}>
            <div className="font-semibold flex items-center gap-1.5">
              {ur.verdict === 'building' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              {ur.headline}
            </div>
            <p className="mt-1 opacity-90">{ur.explanation}</p>
          </div>
          {ur.available && ur.latest && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
                <Pill label="RPO Order Book" value={ur.latest.rpo ? fmtMoney(ur.latest.rpo) : '—'} sub={fmtPct(ur.latest.rpo_yoy_pct)} />
                <Pill label="Deferred Rev" value={fmtMoney(ur.latest.deferred_revenue)} sub={fmtPct(ur.latest.deferred_yoy_pct)} />
                <Pill label="Book-to-Bill" value={ur.latest.book_to_bill_x ? `${ur.latest.book_to_bill_x.toFixed(2)}x` : '—'} sub="Billings/Rev" />
                <Pill label="Backlog Cover" value={ur.latest.backlog_coverage_x ? `${ur.latest.backlog_coverage_x.toFixed(2)}x` : '—'} sub="of Q rev" />
              </div>
              <EChartBox option={backlogChartOption} height={240} />
            </>
          )}
        </div>

        <div className="card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Historical Earnings Playbook</h3>
              <p className="text-xs text-[var(--ink-muted)]">Pre-10D run-up vs post-earnings T+1D gap &amp; T+5D drift</p>
            </div>
            {ep.summary.sell_the_news_flag && (
              <span className="px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                Sell-the-News Pattern
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs font-mono-num">
            <Pill label="Beat Rate" value={ep.summary.beat_rate_pct !== null ? `${ep.summary.beat_rate_pct}%` : '—'} />
            <Pill label="Avg Pre-10D" value={fmtPct(ep.summary.avg_pre_10d_pct)} tone={clsTone(ep.summary.avg_pre_10d_pct)} />
            <Pill label="Avg Beat T+1" value={fmtPct(ep.summary.avg_beat_post_1d_pct)} tone={clsTone(ep.summary.avg_beat_post_1d_pct)} />
            <Pill label="10th-pct Gap" value={ep.summary.worst_10pct_gap_pct !== null ? `-${ep.summary.worst_10pct_gap_pct}%` : '—'} />
          </div>
          <EChartBox option={earningsChartOption} height={240} />
        </div>
      </div>

      {/* Row 2: SEC Form 4 Open-Market Insider Trading + ML Anomalies (surpriver) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-start justify-between flex-wrap gap-2">
            <div>
              <div className="flex items-center gap-2">
                <ShieldAlert className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                  SEC Form 4 Insider Trading
                  <InfoTip id="form4_insiders" symbol={data.symbol} onAsk={onAskMetric} />
                </h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)] mt-0.5">{insiders.summary}</p>
            </div>
            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border capitalize ${insiderBadge}`}>
              {insiders.signal.replace('_', ' ')}
            </span>
          </div>

          {insiders.transactions.length > 0 ? (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-[var(--bg-card)]">
                  <tr className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                    <th className="text-left py-2">Date</th>
                    <th className="text-left py-2 px-2">Insider</th>
                    <th className="text-center py-2 px-2">Type</th>
                    <th className="text-right py-2 px-2">Price</th>
                    <th className="text-right py-2 pl-2">Value</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] font-mono-num">
                  {insiders.transactions.map((tx, idx) => (
                    <tr key={idx}>
                      <td className="py-2 text-[var(--ink-muted)]">{tx.date}</td>
                      <td className="py-2 px-2 font-sans">
                        <div className="font-medium text-[var(--ink-primary)] truncate max-w-[180px]">{tx.owner}</div>
                        <div className="text-[10px] text-[var(--ink-muted)] truncate max-w-[180px]">{tx.title}</div>
                      </td>
                      <td className="py-2 px-2 text-center">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${tx.code === 'P' ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/12 text-rose-700 dark:text-rose-300'}`}>
                          {tx.type}
                        </span>
                      </td>
                      <td className="py-2 px-2 text-right">{fmtPrice(tx.price)}</td>
                      <td className="py-2 pl-2 text-right font-semibold">{fmtMoney(tx.value_usd, 1)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="text-xs text-[var(--ink-muted)] py-6">No open-market Form 4 purchases or sales in recent filings.</div>
          )}
        </div>

        <div className="lg:col-span-5 card-surface p-5 sm:p-6 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-4 h-4 text-sky-500" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                ML Volume Anomalies
                <InfoTip id="ml_anomalies" symbol={data.symbol} onAsk={onAskMetric} />
              </h3>
            </div>
            <span className="font-mono-num text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--ink-muted)]">
              {anomalies.recent_count_30d} in last 30d
            </span>
          </div>
          <p className="text-[11px] text-[var(--ink-muted)]">Isolation Forest spikes (inspired by surpriver) flagging unusual institutional flow</p>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {anomalies.anomalies.slice(0, 10).map((a, i) => (
              <div key={i} className="subtle-surface px-3 py-2 flex items-center justify-between text-xs font-mono-num">
                <div>
                  <span className="text-[var(--ink-primary)] font-semibold">{a.date}</span>
                  <span className={`ml-2 px-1.5 py-0.5 rounded text-[10px] capitalize ${a.kind === 'accumulation' ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300' : a.kind === 'distribution' ? 'bg-orange-500/15 text-orange-600 dark:text-orange-300' : 'bg-purple-500/15 text-purple-600 dark:text-purple-300'}`}>
                    {a.kind.replace('_', ' ')}
                  </span>
                </div>
                <div className="text-right">
                  <span className={clsTone(a.ret_1d_pct)}>{fmtPct(a.ret_1d_pct)}</span>
                  <span className="text-[var(--ink-muted)] ml-2 text-[10px]">z={a.vol_zscore}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* News with Financial Sentiment Scoring */}
      <div className="card-surface p-5 sm:p-6">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <div className="flex items-center gap-2">
            <Newspaper className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Recent Catalysts &amp; Headline Sentiment</h3>
          </div>
          {news_sentiment && (
            <span className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border font-mono-num ${
              news_sentiment.label === 'Bullish'
                ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
                : news_sentiment.label === 'Bearish'
                  ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
                  : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)]'
            }`}>
              {news_sentiment.label} ({news_sentiment.score_100 > 0 ? '+' : ''}{news_sentiment.score_100}) · {news_sentiment.positive_count}+ / {news_sentiment.negative_count}−
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {news.slice(0, 6).map((n, i) => (
            <a key={i} href={n.url || '#'} target="_blank" rel="noreferrer" className="subtle-surface p-3 hover:border-[var(--accent-gold)]/50 transition flex items-start justify-between gap-2 text-xs">
              <div>
                <div className="font-medium text-[var(--ink-primary)] leading-snug">{n.title}</div>
                <div className="text-[10px] text-[var(--ink-muted)] mt-1 font-mono-num flex items-center gap-2">
                  <span>{n.publisher} {n.date ? `· ${n.date}` : ''}</span>
                  {n.sentiment && n.sentiment !== 'neutral' && (
                    <span className={`px-1.5 rounded uppercase text-[9px] font-semibold ${n.sentiment === 'positive' ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'}`}>
                      {n.sentiment}
                    </span>
                  )}
                </div>
              </div>
              <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-40" />
            </a>
          ))}
        </div>
      </div>
    </section>
  );
};

const Pill: React.FC<{ label: string; value: string; sub?: string; tone?: string }> = ({ label, value, sub, tone }) => (
  <div className="subtle-surface px-3 py-2">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-sans">{label}</div>
    <div className={`font-mono-num text-sm font-semibold mt-0.5 ${tone || 'text-[var(--ink-primary)]'}`}>{value}</div>
    {sub && <div className="font-mono-num text-[10px] text-[var(--ink-muted)]">{sub}</div>}
  </div>
);
