import React, { useMemo, useState } from 'react';
import { Cpu, RotateCcw } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { InfoTip } from './InfoTip';

interface Props {
  data: AnalysisResponse;
}

const FEATURE_NAMES = [
  'Valuation',
  'Moat / COGS',
  'Accounting / F',
  'Order Book / RPO',
  '52W × Quality',
  'RSI / Trend',
  'ML Anomalies',
  'Insiders / Cong.',
  'Rate Regime',
  'US Net Liq.',
];

const NEURON_NAMES = [
  'Quality Compounder',
  'Valuation Stretch',
  'Flow & Catalyst',
  'Macro / Liquidity',
];

interface PolicyWeights {
  name: string;
  desc: string;
  // W1: 4 x 10
  w1: number[][];
  // W2: 2 x 4 ([Buy, Sell])
  w2: number[][];
}

const PRESETS: Record<string, PolicyWeights> = {
  balanced: {
    name: 'Balanced Default',
    desc: 'Even weighting across quality, valuation, flow, and macro liquidity.',
    w1: [
      [0.0, 0.7, 0.6, 0.7, 0.4, 0.0, 0.1, 0.2, 0.0, 0.0],
      [-0.8, -0.1, -0.2, -0.2, -0.5, -0.5, 0.0, 0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.3, 0.3, 0.4, 0.6, 0.7, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.6, 0.7],
    ],
    w2: [
      [0.85, 0.65, 0.55, 0.45],
      [-0.65, -0.85, -0.45, -0.40],
    ],
  },
  buffett: {
    name: 'Buffett Quality',
    desc: 'Amplifies Quality Compounder & Valuation neurons; suppresses short-term RSI & flow noise.',
    w1: [
      [0.2, 0.95, 0.9, 0.75, 0.5, 0.0, 0.0, 0.1, 0.0, 0.0],
      [-0.9, -0.2, -0.3, -0.1, -0.3, 0.0, 0.0, 0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.1, 0.0, 0.0, 0.0, 0.3, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.2, 0.2],
    ],
    w2: [
      [1.25, 0.75, 0.15, 0.15],
      [-1.1, -0.85, -0.1, -0.1],
    ],
  },
  howell: {
    name: 'Howell Liquidity',
    desc: 'Zero-gradient patch boosting Macro / Net Liquidity & flow neurons for cycle-aware tilts.',
    w1: [
      [0.0, 0.4, 0.35, 0.4, 0.2, 0.0, 0.2, 0.1, 0.0, 0.0],
      [-0.5, 0.0, 0.0, 0.0, -0.3, -0.4, 0.0, 0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.2, 0.3, 0.5, 0.7, 0.4, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.8, 1.0],
    ],
    w2: [
      [0.45, 0.4, 0.6, 1.2],
      [-0.3, -0.5, -0.5, -1.15],
    ],
  },
  graham: {
    name: 'Graham Deep Value',
    desc: 'Heavily penalizes rich multiples & weak balance sheets; demands wide margin of safety.',
    w1: [
      [0.3, 0.5, 0.9, 0.3, 0.2, 0.0, 0.0, 0.2, 0.0, 0.0],
      [-1.0, 0.0, -0.4, -0.2, -0.6, -0.4, 0.0, 0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.4, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.3, 0.2],
    ],
    w2: [
      [0.85, 1.25, 0.2, 0.2],
      [-0.7, -1.35, -0.15, -0.15],
    ],
  },
  anti_chase: {
    name: 'Anti-Chasing Pruner',
    desc: 'Surgically zeros out momentum chasing and amplifies Sell sensitivity when stretched.',
    w1: [
      [0.0, 0.65, 0.6, 0.65, 0.1, 0.0, 0.0, 0.2, 0.0, 0.0],
      [-0.95, 0.0, -0.2, -0.2, -0.9, -0.9, 0.0, 0.0, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.2, 0.0, -0.3, 0.3, 0.6, 0.0, 0.0],
      [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.4, 0.5],
    ],
    w2: [
      [0.7, 0.9, 0.25, 0.3],
      [-0.5, -1.3, -0.35, -0.35],
    ],
  },
};

function clamp(v: number, lo = -1, hi = 1): number {
  return Math.max(lo, Math.min(hi, v));
}

function extractFeatures(d: AnalysisResponse): number[] {
  const moat = d.business_model.competitive_moat;
  const valBand = (d.valuation_bands?.available ? d.valuation_bands.current_percentile : null) ?? 50;
  const valFeat = clamp(((50 - valBand) / 50) + (moat.peer_pe_premium_flag ? -0.35 : 0.1));

  const moatFeat =
    moat.cost_verdict === 'advantage' ? 0.75 : moat.cost_verdict === 'disadvantage' ? -0.6 : 0.1;

  const accScore = d.accounting?.score_100 ?? 50;
  const accFeat = clamp((accScore - 50) / 40);

  const rpoFeat =
    d.unclaimed_revenue.verdict === 'building' ? 0.8 : d.unclaimed_revenue.verdict === 'decelerating' ? -0.7 : 0.05;

  const q52 = d.high_52w_synthesis.quadrant;
  const h52Feat =
    q52 === 'value_pullback' ? 0.85 : q52 === 'healthy_breakout' ? 0.3 : q52 === 'stretched_caution' ? -0.7 : q52 === 'falling_knife' ? -0.55 : 0.0;

  const rsi = d.technicals.rsi14 ?? 50;
  const rsiFeat = clamp((50 - rsi) / 28);

  const anomKind = d.anomalies?.latest_kind;
  const anomFeat =
    d.anomalies?.recent_count_30d > 0
      ? anomKind === 'accumulation' ? 0.65 : anomKind === 'distribution' ? -0.65 : -0.15
      : 0.0;

  const insSig = d.insiders.signal;
  const polSig = d.politicians?.signal;
  let catFeat = insSig === 'cluster_buying' ? 0.8 : insSig === 'net_buying' ? 0.45 : insSig === 'cluster_selling' ? -0.65 : insSig === 'net_selling' ? -0.25 : 0.0;
  if (polSig === 'bipartisan_buying') catFeat += 0.25;
  if (polSig === 'bipartisan_selling') catFeat -= 0.2;
  catFeat = clamp(catFeat);

  const rateReg = d.macro_analysis?.snapshot?.rate_regime || '';
  const matchR = (d.macro_analysis?.rate_regimes || []).find((r) => r.regime.startsWith(rateReg.split(' ')[0]));
  const rateFeat = matchR?.median_monthly_pct != null ? clamp(matchR.median_monthly_pct / 5) : 0.0;

  const liqScore = d.liquidity?.score_100 ?? 50;
  const liqFeat = clamp((liqScore - 50) / 35);

  return [valFeat, moatFeat, accFeat, rpoFeat, h52Feat, rsiFeat, anomFeat, catFeat, rateFeat, liqFeat];
}

function forwardPass(x: number[], w1: number[][], w2: number[][]) {
  const hidden = w1.map((row) => {
    const z = row.reduce((acc, w, j) => acc + w * (x[j] ?? 0), 0);
    return Math.tanh(z);
  });
  const buyRaw = w2[0].reduce((acc, w, j) => acc + w * hidden[j], 0);
  const sellRaw = w2[1].reduce((acc, w, j) => acc + w * hidden[j], 0);
  const buy = Math.round(Math.max(0, Math.min(100, 50 + 28 * buyRaw)));
  const sell = Math.round(Math.max(0, Math.min(100, 50 + 28 * sellRaw)));
  const zone =
    sell >= 72 ? 'High-Conviction Exit Review' :
    sell >= 60 ? 'Consider Partial Trim' :
    buy >= 68 && sell < 48 ? 'Strong Buy Zone' :
    buy >= 58 && sell < 54 ? 'Accumulate' :
    'Hold / Monitor';
  return { hidden, buy, sell, zone };
}

export const WeightSpacePolicyLab: React.FC<Props> = ({ data }) => {
  const [presetKey, setPresetKey] = useState<string>('balanced');
  const [w2, setW2] = useState<number[][]>(() => PRESETS.balanced.w2.map((r) => [...r]));
  const [w1, setW1] = useState<number[][]>(() => PRESETS.balanced.w1.map((r) => [...r]));

  const x = useMemo(() => extractFeatures(data), [data]);
  const baseOut = useMemo(() => forwardPass(x, PRESETS.balanced.w1, PRESETS.balanced.w2), [x]);
  const curOut = useMemo(() => forwardPass(x, w1, w2), [x, w1, w2]);

  const applyPreset = (key: string) => {
    setPresetKey(key);
    setW1(PRESETS[key].w1.map((r) => [...r]));
    setW2(PRESETS[key].w2.map((r) => [...r]));
  };

  const updateW2 = (outIdx: number, hIdx: number, val: number) => {
    setPresetKey('custom');
    setW2((prev) => prev.map((r, i) => (i === outIdx ? r.map((c, j) => (j === hIdx ? val : c)) : r)));
  };

  const cellBg = (w: number) => {
    if (w > 0.05) return `rgba(16, 185, 129, ${Math.min(0.65, Math.abs(w) * 0.65)})`;
    if (w < -0.05) return `rgba(244, 63, 94, ${Math.min(0.65, Math.abs(w) * 0.65)})`;
    return 'transparent';
  };

  return (
    <div className="card-surface p-5 sm:p-6 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <Cpu className="w-4 h-4 text-[var(--accent-gold)]" />
            <h3 className="font-serif-display text-2xl sm:text-3xl text-[var(--ink-primary)]">
              Weight-Space Programming (WSP) Policy Lab
              <InfoTip id="wsp_policy" symbol={data.symbol} />
            </h3>
          </div>
          <p className="text-xs text-[var(--ink-muted)] mt-0.5">
            Inspect &amp; surgically patch a 2-layer tanh neural policy (10 live signals → 4 latent neurons → Buy/Sell) with zero retraining
          </p>
        </div>
        <button
          type="button"
          onClick={() => applyPreset('balanced')}
          className="px-2.5 py-1 rounded-lg text-[11px] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink-primary)] inline-flex items-center gap-1 cursor-pointer self-start"
        >
          <RotateCcw className="w-3 h-3" /> Reset Weights
        </button>
      </div>

      {/* 1-Click Zero-Gradient WSP Patches */}
      <div className="flex flex-wrap gap-1.5">
        {Object.entries(PRESETS).map(([k, p]) => (
          <button
            key={k}
            type="button"
            onClick={() => applyPreset(k)}
            title={p.desc}
            className={`px-3 py-1 rounded-full text-xs border transition cursor-pointer ${
              presetKey === k
                ? 'bg-slate-900 text-amber-100 border-slate-900 dark:bg-amber-300/20 dark:text-amber-200 dark:border-amber-300/40 font-semibold'
                : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
            }`}
          >
            {p.name}
          </button>
        ))}
      </div>

      {/* Patched Output vs Baseline */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="subtle-surface p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">Patched Policy Output</div>
          <div className="font-mono-num text-2xl font-bold mt-0.5">
            <span className="text-emerald-600 dark:text-emerald-400">B {curOut.buy}</span>
            <span className="text-[var(--ink-muted)] mx-1.5">/</span>
            <span className="text-rose-600 dark:text-rose-400">S {curOut.sell}</span>
          </div>
          <div className="text-[11px] font-semibold text-[var(--ink-primary)] mt-0.5">{curOut.zone}</div>
        </div>
        <div className="subtle-surface p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">Delta vs Balanced Weights</div>
          <div className="font-mono-num text-xl font-semibold mt-1">
            Buy: {curOut.buy - baseOut.buy >= 0 ? '+' : ''}{curOut.buy - baseOut.buy} · Sell: {curOut.sell - baseOut.sell >= 0 ? '+' : ''}{curOut.sell - baseOut.sell}
          </div>
          <div className="text-[10px] text-[var(--ink-muted)] mt-0.5">Baseline: B{baseOut.buy} / S{baseOut.sell} ({baseOut.zone})</div>
        </div>
        <div className="subtle-surface p-3.5">
          <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)]">Hidden Neuron Activations</div>
          <div className="grid grid-cols-2 gap-x-3 gap-y-1 mt-1 font-mono-num text-[11px]">
            {NEURON_NAMES.map((nm, i) => (
              <div key={nm} className="flex justify-between gap-1">
                <span className="text-[var(--ink-muted)] truncate font-sans">{nm.split(' ')[0]}</span>
                <span className={curOut.hidden[i] >= 0 ? 'text-emerald-600 dark:text-emerald-400 font-semibold' : 'text-rose-600 dark:text-rose-400 font-semibold'}>
                  {curOut.hidden[i] >= 0 ? '+' : ''}{curOut.hidden[i].toFixed(2)}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Surgical Output-Head Weight Editor (W2: Buy & Sell rows) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
        {NEURON_NAMES.map((nm, hi) => (
          <div key={nm} className="subtle-surface p-3 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--ink-primary)]">{nm} Neuron</span>
              <span className="font-mono-num text-[10px] text-[var(--ink-muted)]">act = {curOut.hidden[hi].toFixed(2)}</span>
            </div>
            <label className="flex items-center gap-2">
              <span className="w-16 text-[10px] uppercase text-emerald-700 dark:text-emerald-300 font-semibold">Buy W</span>
              <input
                type="range" min={-1.5} max={1.5} step={0.05}
                value={w2[0][hi]}
                onChange={(e) => updateW2(0, hi, parseFloat(e.target.value))}
                className="flex-1 accent-emerald-500 cursor-pointer"
              />
              <span className="w-10 text-right font-mono-num">{w2[0][hi].toFixed(2)}</span>
            </label>
            <label className="flex items-center gap-2">
              <span className="w-16 text-[10px] uppercase text-rose-700 dark:text-rose-300 font-semibold">Sell W</span>
              <input
                type="range" min={-1.5} max={1.5} step={0.05}
                value={w2[1][hi]}
                onChange={(e) => updateW2(1, hi, parseFloat(e.target.value))}
                className="flex-1 accent-rose-500 cursor-pointer"
              />
              <span className="w-10 text-right font-mono-num">{w2[1][hi].toFixed(2)}</span>
            </label>
          </div>
        ))}
      </div>

      {/* Visual Input Weight Matrix (W1: 4 x 10) */}
      <div className="overflow-x-auto">
        <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] font-semibold mb-1.5">
          Inspectable Layer-1 Weight Matrix W₁ (Green = Positive · Red = Negative)
        </div>
        <table className="w-full text-[10px] font-mono-num border-collapse">
          <thead>
            <tr className="text-[var(--ink-muted)] border-b border-[var(--border-subtle)]">
              <th className="text-left py-1.5 pr-2 font-sans">Neuron</th>
              {FEATURE_NAMES.map((fn, j) => (
                <th key={fn} className="px-1.5 py-1.5 text-center font-sans" title={`Live input x=${x[j].toFixed(2)}`}>
                  <div>{fn}</div>
                  <div className="font-mono-num text-[9px] text-[var(--ink-primary)]">{x[j] >= 0 ? '+' : ''}{x[j].toFixed(2)}</div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {NEURON_NAMES.map((nm, i) => (
              <tr key={nm} className="border-b last:border-b-0 border-[var(--border-subtle)]">
                <td className="py-1.5 pr-2 font-sans font-medium text-[var(--ink-primary)] whitespace-nowrap">{nm}</td>
                {w1[i].map((w, j) => (
                  <td
                    key={j}
                    style={{ backgroundColor: cellBg(w) }}
                    className="px-1.5 py-1.5 text-center text-[var(--ink-primary)]"
                  >
                    {w === 0 ? '·' : w.toFixed(2)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
