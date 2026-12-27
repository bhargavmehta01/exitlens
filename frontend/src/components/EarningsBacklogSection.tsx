import React, { useMemo } from 'react';
import type * as echarts from 'echarts';
import { AlertCircle, CheckCircle2, ExternalLink, Layers, Newspaper, Users } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { clsTone, fmtMoney, fmtPct } from '../utils/format';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
}

export const EarningsBacklogSection: React.FC<Props> = ({ data, dark }) => {
  const { earnings_playbook: ep, unclaimed_revenue: ur, peer_pulse: pp, news } = data;
  const textColor = dark ? '#94a3b8' : '#64748b';
  const gridColor = dark ? 'rgba(148,163,184,0.12)' : 'rgba(30,41,59,0.08)';

  const earningsChartOption = useMemo<echarts.EChartsOption>(() => {
    const evs = ep.events.slice(-12);
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
        valueFormatter: (v) => (typeof v === 'number' ? `${v > 0 ? '+' : ''}${v.toFixed(1)}%` : '—'),
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 48, right: 20, top: 38, bottom: 32 },
      xAxis: {
        type: 'category',
        data: evs.map((e) => e.date.slice(0, 7)),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: {
        type: 'value',
        axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
        splitLine: { lineStyle: { color: gridColor } },
      },
      series: [
        {
          name: 'Pre-10D Run-Up',
          type: 'bar',
          data: evs.map((e) => e.pre_10d_pct),
          itemStyle: { color: '#64748b', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: 'Post-1D Reaction',
          type: 'bar',
          data: evs.map((e) => e.post_1d_pct),
          itemStyle: { color: '#c69749', borderRadius: [3, 3, 0, 0] },
        },
        {
          name: 'Post-5D Drift',
          type: 'bar',
          data: evs.map((e) => e.post_5d_pct),
          itemStyle: { color: '#10b981', borderRadius: [3, 3, 0, 0] },
        },
      ],
    };
  }, [ep.events, dark, textColor, gridColor]);

  const backlogChartOption = useMemo<echarts.EChartsOption>(() => {
    const rows = ur.series || [];
    return {
      backgroundColor: 'transparent',
      tooltip: {
        trigger: 'axis',
        backgroundColor: dark ? '#0f172a' : '#ffffff',
        borderColor: dark ? 'rgba(148,163,184,0.25)' : 'rgba(30,41,59,0.12)',
        textStyle: { color: dark ? '#f1f5f9' : '#1e293b', fontSize: 12 },
      },
      legend: { top: 0, textStyle: { color: textColor, fontSize: 11 } },
      grid: { left: 54, right: 48, top: 38, bottom: 32 },
      xAxis: {
        type: 'category',
        data: rows.map((r) => r.label),
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridColor } },
      },
      yAxis: [
        {
          type: 'value',
          axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => (v >= 1000 ? `$${(v / 1000).toFixed(1)}B` : `$${v}M`) },
          splitLine: { lineStyle: { color: gridColor } },
        },
        {
          type: 'value',
          axisLabel: { color: textColor, fontSize: 10, formatter: '{value}%' },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: 'Deferred Rev ($M)',
          type: 'bar',
          data: rows.map((r) => (r.deferred_revenue !== null ? +(r.deferred_revenue / 1e6).toFixed(1) : null)),
          tooltip: { valueFormatter: (v) => (typeof v === 'number' ? fmtMoney(v * 1e6, 2) : '—') },
          itemStyle: { color: dark ? '#334155' : '#1e293b', borderRadius: [4, 4, 0, 0] },
        },
        ...(ur.has_rpo
          ? [
              {
                name: 'RPO ($M)',
                type: 'bar' as const,
                data: rows.map((r) => (r.rpo !== null ? +(r.rpo / 1e6).toFixed(1) : null)),
                tooltip: { valueFormatter: (v: unknown) => (typeof v === 'number' ? fmtMoney(v * 1e6, 2) : '—') },
                itemStyle: { color: '#c69749', borderRadius: [4, 4, 0, 0] },
              },
            ]
          : []),
        {
          name: 'Rev YoY %',
          type: 'line',
          yAxisIndex: 1,
          data: rows.map((r) => r.rev_yoy_pct),
          tooltip: { valueFormatter: (v) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '—') },
          lineStyle: { width: 2, color: '#38bdf8' },
          symbolSize: 5,
        },
        {
          name: ur.has_rpo ? 'RPO YoY %' : 'Deferred Rev YoY %',
          type: 'line',
          yAxisIndex: 1,
          data: rows.map((r) => (ur.has_rpo ? r.rpo_yoy_pct : r.deferred_yoy_pct)),
          tooltip: { valueFormatter: (v) => (typeof v === 'number' ? `${v.toFixed(1)}%` : '—') },
          lineStyle: { width: 2.2, color: '#10b981', type: 'dashed' },
          symbolSize: 5,
        },
      ],
    };
  }, [ur, dark, textColor, gridColor]);

  const verdictStyle =
    ur.verdict === 'building'
      ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-800 dark:text-emerald-200'
      : ur.verdict === 'decelerating'
        ? 'bg-rose-500/12 border-rose-500/35 text-rose-800 dark:text-rose-200'
        : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--ink-primary)]';

  const peerSignalStyle =
    pp.signal === 'strong'
      ? 'bg-emerald-500/12 text-emerald-700 dark:text-emerald-300 border-emerald-500/30'
      : pp.signal === 'slowing'
        ? 'bg-rose-500/12 text-rose-700 dark:text-rose-300 border-rose-500/30'
        : 'bg-amber-500/12 text-amber-800 dark:text-amber-300 border-amber-500/30';

  return (
    <section className="space-y-5">
      <div>
        <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold">
          03 · Earnings Playbook, Unclaimed Revenue &amp; Client Pulse
        </span>
        <h2 className="font-serif-display text-3xl sm:text-4xl text-[var(--ink-primary)] mt-0.5">
          What to Watch Before &amp; After Earnings
        </h2>
      </div>

      {/* Top row: Historical Earnings Reactions + Unclaimed Revenue / Backlog */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Earnings Playbook */}
        <div className="card-surface p-5 sm:p-6 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Historical Earnings Reactions</h3>
              <p className="text-xs text-[var(--ink-muted)]">Pre-10D run-up vs post-earnings T+1D gap &amp; T+5D drift</p>
            </div>
            {ep.summary.sell_the_news_flag && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-rose-500/12 text-rose-700 dark:text-rose-300 border border-rose-500/30">
                <AlertCircle className="w-3.5 h-3.5" />
                Sell-the-News Pattern
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <PlaybookPill label="Beat Rate" value={ep.summary.beat_rate_pct !== null ? `${ep.summary.beat_rate_pct.toFixed(0)}%` : '—'} />
            <PlaybookPill label="Avg Pre-10D" value={fmtPct(ep.summary.avg_pre_10d_pct)} tone={clsTone(ep.summary.avg_pre_10d_pct)} />
            <PlaybookPill label="Avg Beat T+1D" value={fmtPct(ep.summary.avg_beat_post_1d_pct)} tone={clsTone(ep.summary.avg_beat_post_1d_pct)} />
            <PlaybookPill label="Avg Miss T+1D" value={fmtPct(ep.summary.avg_miss_post_1d_pct)} tone={clsTone(ep.summary.avg_miss_post_1d_pct)} />
          </div>

          <EChartBox option={earningsChartOption} height={265} />
        </div>

        {/* Unclaimed Revenue (Deferred Revenue / RPO) */}
        <div className="card-surface p-5 sm:p-6 flex flex-col gap-3">
          <div className="flex items-start justify-between gap-2 flex-wrap">
            <div>
              <div className="flex items-center gap-1.5">
                <Layers className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Unclaimed Revenue &amp; Backlog</h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)]">SEC Deferred Revenue (Contract Liabilities) &amp; RPO vs recognized sales</p>
            </div>
          </div>

          <div className={`rounded-xl border p-3 text-xs space-y-1 ${verdictStyle}`}>
            <div className="font-semibold flex items-center gap-1.5">
              {ur.verdict === 'building' ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
              {ur.headline}
            </div>
            <p className="opacity-90 leading-relaxed">{ur.explanation}</p>
          </div>

          {ur.available && ur.latest ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <PlaybookPill
                  label="Deferred Rev"
                  value={fmtMoney(ur.latest.deferred_revenue)}
                  sub={fmtPct(ur.latest.deferred_yoy_pct)}
                />
                <PlaybookPill
                  label="RPO Backlog"
                  value={ur.latest.rpo ? fmtMoney(ur.latest.rpo) : '—'}
                  sub={ur.latest.rpo_yoy_pct !== null ? fmtPct(ur.latest.rpo_yoy_pct) : undefined}
                />
                <PlaybookPill
                  label="Implied Billings"
                  value={ur.latest.implied_billings ? fmtMoney(ur.latest.implied_billings) : '—'}
                  sub={ur.latest.billings_yoy_pct !== null ? fmtPct(ur.latest.billings_yoy_pct) : undefined}
                />
                <PlaybookPill
                  label="Backlog Cover"
                  value={ur.latest.backlog_coverage_x !== null ? `${ur.latest.backlog_coverage_x.toFixed(2)}x` : '—'}
                  sub="of Q rev"
                />
              </div>
              <EChartBox option={backlogChartOption} height={225} />
            </>
          ) : (
            <div className="flex-1 min-h-[220px] grid place-items-center text-xs text-[var(--ink-muted)] subtle-surface p-6 text-center">
              This business does not report significant upfront contract liabilities or Remaining Performance Obligations in XBRL.
              Focus instead on peer demand trends, margins, and macro regimes.
            </div>
          )}
        </div>
      </div>

      {/* Bottom row: Peer / Client Slowdown Pulse & Recent News */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-7 card-surface p-5 sm:p-6">
          <div className="flex items-start justify-between flex-wrap gap-2 mb-3">
            <div>
              <div className="flex items-center gap-1.5">
                <Users className="w-4 h-4 text-[var(--accent-gold)]" />
                <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Peer &amp; Ecosystem Slowdown Pulse</h3>
              </div>
              <p className="text-xs text-[var(--ink-muted)]">
                {pp.group_label} · Benchmark ETF <span className="font-mono-num">{pp.sector_etf}</span> 3M:{' '}
                <span className={`font-mono-num font-semibold ${clsTone(pp.etf_ret_3m_pct)}`}>{fmtPct(pp.etf_ret_3m_pct)}</span>
              </p>
            </div>
            <span className={`px-2.5 py-1 rounded-full text-xs font-semibold border capitalize ${peerSignalStyle}`}>
              Ecosystem: {pp.signal}
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
                  <th className="text-left py-2 pr-2">Company</th>
                  <th className="text-right py-2 px-2">Rev YoY</th>
                  <th className="text-right py-2 px-2">Gross Mgn</th>
                  <th className="text-right py-2 px-2">Fwd P/E</th>
                  <th className="text-right py-2 px-2">3M Ret</th>
                  <th className="text-right py-2 pl-2">6M Ret</th>
                </tr>
              </thead>
              <tbody>
                {pp.peers.map((p) => (
                  <tr key={p.symbol} className="border-b last:border-b-0 border-[var(--border-subtle)]">
                    <td className="py-2 pr-2">
                      <span className="font-mono-num font-semibold text-[var(--ink-primary)]">{p.symbol}</span>
                      <span className="ml-2 text-[var(--ink-muted)] hidden sm:inline">{p.name}</span>
                    </td>
                    <td className={`py-2 px-2 text-right font-mono-num font-medium ${clsTone(p.revenue_growth_pct)}`}>
                      {fmtPct(p.revenue_growth_pct)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono-num text-[var(--ink-primary)]">
                      {fmtPct(p.gross_margin_pct, false)}
                    </td>
                    <td className="py-2 px-2 text-right font-mono-num text-[var(--ink-muted)]">
                      {p.forward_pe ? `${p.forward_pe.toFixed(1)}x` : '—'}
                    </td>
                    <td className={`py-2 px-2 text-right font-mono-num font-semibold ${clsTone(p.ret_3m_pct)}`}>
                      {fmtPct(p.ret_3m_pct)}
                    </td>
                    <td className={`py-2 pl-2 text-right font-mono-num ${clsTone(p.ret_6m_pct)}`}>
                      {fmtPct(p.ret_6m_pct)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        <div className="lg:col-span-5 card-surface p-5 sm:p-6">
          <div className="flex items-center gap-1.5 mb-3">
            <Newspaper className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">Recent Catalysts &amp; News</h3>
          </div>
          {news.length === 0 ? (
            <div className="text-xs text-[var(--ink-muted)]">No recent headlines available.</div>
          ) : (
            <ul className="space-y-3">
              {news.slice(0, 6).map((n, i) => (
                <li key={i} className="border-b last:border-b-0 border-[var(--border-subtle)] pb-2.5 last:pb-0">
                  <a
                    href={n.url || '#'}
                    target="_blank"
                    rel="noreferrer"
                    className="group flex items-start justify-between gap-2 text-xs text-[var(--ink-primary)] hover:text-[var(--accent-gold)] transition"
                  >
                    <span className="leading-snug font-medium">{n.title}</span>
                    <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-40 group-hover:opacity-100 mt-0.5" />
                  </a>
                  <div className="text-[10px] text-[var(--ink-muted)] mt-1 font-mono-num">
                    {n.publisher} {n.date ? `· ${n.date}` : ''}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
};

const PlaybookPill: React.FC<{ label: string; value: string; sub?: string; tone?: string }> = ({ label, value, sub, tone }) => (
  <div className="subtle-surface px-3 py-2">
    <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">{label}</div>
    <div className={`font-mono-num text-sm font-semibold mt-0.5 ${tone || 'text-[var(--ink-primary)]'}`}>{value}</div>
    {sub && <div className="font-mono-num text-[10px] text-[var(--ink-muted)]">{sub}</div>}
  </div>
);
