import React, { useMemo, useState } from 'react';
import type * as echarts from 'echarts';
import { Calculator, Sliders } from 'lucide-react';
import type { AnalysisResponse } from '../types';
import { EChartBox } from './EChartBox';
import { InfoTip } from './InfoTip';
import { WeightSpacePolicyLab } from './WeightSpacePolicyLab';
import { clsTone, fmtMoney, fmtPct, fmtPrice } from '../utils/format';

interface Props {
  data: AnalysisResponse;
  dark: boolean;
}

export const WhatIfLabSection: React.FC<Props> = ({ data, dark }) => {
  const def = data.what_if_defaults;

  // 1. Macro Shock Sliders
  const [d10y, setD10y] = useState(0); // percentage points
  const [dCpi, setDCpi] = useState(0); // percentage points
  const [dFed, setDFed] = useState(0); // percentage points

  // 2. DCF Sliders
  const [revGrowth, setRevGrowth] = useState(Math.max(-5, Math.min(45, Math.round(def.rev_growth_pct))));
  const [fcfMargin, setFcfMargin] = useState(Math.max(5, Math.min(55, Math.round(Math.max(def.fcf_margin_pct, 12)))));
  const [wacc, setWacc] = useState(Math.max(7, Math.min(14, +def.wacc_pct.toFixed(1))));

  // 3. Exitwise EPS x P/E Scenario
  const [epsInput, setEpsInput] = useState(def.forward_eps ? def.forward_eps.toFixed(2) : '5.00');
  const [peLow, setPeLow] = useState(String(Math.round(def.peer_pe_p25)));
  const [peHigh, setPeHigh] = useState(String(Math.round(def.peer_pe_p75)));

  // 4. Tax & Staged Trim Simulator
  const [trimShares, setTrimShares] = useState('100');
  const [costBasis, setCostBasis] = useState((def.price * 0.65).toFixed(2));
  const [stTaxPct, setStTaxPct] = useState(32);
  const [ltTaxPct, setLtTaxPct] = useState(15);

  // Macro Shock Outputs
  const eqMonthlyImpact = (def.ols_beta_10y || 0) * d10y + (def.ols_beta_cpi || 0) * dCpi;
  const treasuryDeltaAnnual = def.cash_is_material && def.cash_and_st ? def.cash_and_st * (dFed / 100) : 0;

  // DCF Calculation helper
  const calcFairPrice = (gPct: number, mPct: number, wPct: number): number | null => {
    if (!def.ttm_revenue || !def.shares_outstanding || def.shares_outstanding <= 0) return null;
    const g = gPct / 100;
    const m = mPct / 100;
    const w = wPct / 100;
    let rev = def.ttm_revenue;
    let pv = 0;
    for (let yr = 1; yr <= 10; yr++) {
      rev *= 1 + g;
      pv += (rev * m) / Math.pow(1 + w, yr);
    }
    const term = (rev * m * 15) / Math.pow(1 + w, 10);
    const ev = pv + term;
    const equityVal = ev + (def.net_cash || 0);
    return Math.max(0, equityVal / def.shares_outstanding);
  };

  const fairPrice = calcFairPrice(revGrowth, fcfMargin, wacc);
  const fairUpside = fairPrice && def.price > 0 ? (fairPrice / def.price - 1) * 100 : null;

  // 2D DCF Sensitivity Heatmap (Growth x Target FCF Margin)
  const heatmapOption = useMemo<echarts.EChartsOption>(() => {
    const growths = [revGrowth - 10, revGrowth - 5, revGrowth, revGrowth + 5, revGrowth + 10].map((g) => Math.max(-5, Math.round(g)));
    const margins = [fcfMargin - 10, fcfMargin - 5, fcfMargin, fcfMargin + 5, fcfMargin + 10].map((m) => Math.max(5, Math.round(m)));
    const pts: [number, number, number][] = [];
    for (let gi = 0; gi < growths.length; gi++) {
      for (let mi = 0; mi < margins.length; mi++) {
        const fp = calcFairPrice(growths[gi], margins[mi], wacc);
        const up = fp && def.price > 0 ? Math.round((fp / def.price - 1) * 100) : 0;
        pts.push([gi, mi, up]);
      }
    }
    const textColor = dark ? '#cbd5e1' : '#334155';
    return {
      backgroundColor: 'transparent',
      tooltip: {
        formatter: (p: unknown) => {
          const item = p as { value: [number, number, number] };
          const [gi, mi, up] = item.value;
          const fp = calcFairPrice(growths[gi], margins[mi], wacc);
          return `<div>Growth: <b>${growths[gi]}%</b> · FCF Margin: <b>${margins[mi]}%</b><br/>Fair Value: <b>${fmtPrice(fp)}</b> (${up > 0 ? '+' : ''}${up}%)</div>`;
        },
      },
      grid: { left: 60, right: 20, top: 18, bottom: 40 },
      xAxis: {
        type: 'category',
        name: 'Rev Growth %',
        nameLocation: 'middle',
        nameGap: 24,
        data: growths.map((g) => `${g}%`),
        axisLabel: { color: textColor, fontSize: 11 },
      },
      yAxis: {
        type: 'category',
        name: 'FCF Margin',
        data: margins.map((m) => `${m}%`),
        axisLabel: { color: textColor, fontSize: 11 },
      },
      visualMap: {
        show: false,
        min: -60,
        max: 60,
        inRange: { color: ['#be123c', '#fda4af', '#f1f5f9', '#6ee7b7', '#047857'] },
      },
      series: [
        {
          type: 'heatmap',
          data: pts,
          label: {
            show: true,
            formatter: (p: unknown) => {
              const v = (p as { value: [number, number, number] }).value[2];
              return `${v > 0 ? '+' : ''}${v}%`;
            },
            color: '#0f172a',
            fontSize: 11,
            fontFamily: 'JetBrains Mono',
          },
        },
      ],
    };
  }, [revGrowth, fcfMargin, wacc, def.price, def.ttm_revenue, def.shares_outstanding, dark]);

  // EPS x P/E calc
  const epsNum = parseFloat(epsInput) || 0;
  const loNum = parseFloat(peLow) || 0;
  const hiNum = parseFloat(peHigh) || 0;
  const peRangeValid = epsNum > 0 && loNum > 0 && hiNum >= loNum;

  // Tax calc
  const shNum = parseFloat(trimShares) || 0;
  const cbNum = parseFloat(costBasis) || 0;
  const grossGain = Math.max(0, (def.price - cbNum) * shNum);
  const stTax = grossGain * (stTaxPct / 100);
  const ltTax = grossGain * (ltTaxPct / 100);
  const taxSavings = stTax - ltTax;
  const breakevenDrop = shNum * def.price > 0 ? (taxSavings / (shNum * def.price)) * 100 : 0;

  return (
    <section className="space-y-5">
      <div>
        <span className="text-[11px] uppercase tracking-[0.14em] text-[var(--accent-gold)] font-semibold">
          Interactive What-If Scenario Lab
        </span>
        <h2 className="font-serif-display text-3xl text-[var(--ink-primary)] mt-0.5">
          Stress-Test Rates, Reverse DCF, Multiples &amp; Taxes
        </h2>
      </div>

      {/* 1. Reverse DCF + Sensitivity Heatmap */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 card-surface p-5 sm:p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Sliders className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                Reverse DCF &amp; Growth Lab
                <InfoTip id="reverse_dcf" symbol={data.symbol} />
              </h3>
            </div>
          </div>

          {def.implied_10y_growth_pct !== null && (
            <div className="subtle-surface p-3 text-xs">
              At <strong className="font-mono-num">{fmtPrice(def.price)}</strong>, the market is pricing in{' '}
              <strong className="font-mono-num text-[var(--accent-gold)]">~{def.implied_10y_growth_pct.toFixed(1)}%/yr</strong>{' '}
              compounded revenue growth for 10 years (at {def.wacc_pct}% WACC &amp; {Math.max(def.fcf_margin_pct, 12).toFixed(0)}% FCF margin).
            </div>
          )}

          <div className="space-y-3 text-xs">
            <SliderRow label="10Y Rev Growth Rate" value={revGrowth} min={-5} max={45} step={1} unit="%" onChange={setRevGrowth} />
            <SliderRow label="Steady-State FCF Margin" value={fcfMargin} min={5} max={55} step={1} unit="%" onChange={setFcfMargin} />
            <SliderRow label="Discount Rate (WACC)" value={wacc} min={7} max={14} step={0.2} unit="%" onChange={setWacc} />
          </div>

          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-4 flex items-center justify-between">
            <div>
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center">
                Implied Fair Value
                <InfoTip id="reverse_dcf" symbol={data.symbol} />
              </div>
              <div className="font-mono-num text-3xl font-bold text-[var(--ink-primary)]">{fmtPrice(fairPrice)}</div>
            </div>
            <div className="text-right">
              <div className="text-[10px] uppercase tracking-wider text-[var(--ink-muted)] inline-flex items-center justify-end">
                vs Current Price
                <InfoTip id="reverse_dcf" symbol={data.symbol} />
              </div>
              <div className={`font-mono-num text-xl font-bold ${clsTone(fairUpside)}`}>{fmtPct(fairUpside)}</div>
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 card-surface p-5 sm:p-6">
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            Valuation Upside / Downside Heatmap
            <InfoTip id="val_heatmap" symbol={data.symbol} />
          </h3>
          <p className="text-xs text-[var(--ink-muted)] mb-2">
            10Y Revenue Growth vs Target FCF Margin at {wacc.toFixed(1)}% WACC (green = undervalued, red = stretched)
          </p>
          <EChartBox option={heatmapOption} height={300} />
        </div>
      </div>

      {/* 2. Macro Shock + EPS x P/E (Exitwise) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <div className="card-surface p-5 sm:p-6 space-y-4">
          <div>
            <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
              Macro Rate &amp; CPI Shock Simulator
              <InfoTip id="macro_shock_sim" symbol={data.symbol} />
            </h3>
            <p className="text-xs text-[var(--ink-muted)]">
              Uses {data.symbol}&apos;s 5Y OLS market-adjusted betas + cash materiality gate ({def.cash_is_material ? '≥10% assets' : '<10% assets — non-core'})
            </p>
          </div>
          <div className="space-y-3 text-xs">
            <SliderRow label="Δ 10Y Treasury Yield" value={d10y} min={-2} max={2} step={0.25} unit=" pp" onChange={setD10y} />
            <SliderRow label="Δ Headline CPI YoY" value={dCpi} min={-2} max={3} step={0.25} unit=" pp" onChange={setDCpi} />
            <SliderRow label="Δ Fed Funds (EFFR)" value={dFed} min={-3} max={3} step={0.25} unit=" pp" onChange={setDFed} />
          </div>
          <div className="grid grid-cols-2 gap-3 pt-2">
            <div className="subtle-surface p-3">
              <div className="text-[10px] uppercase text-[var(--ink-muted)]">Hist. OLS Monthly Impact</div>
              <div className={`font-mono-num text-xl font-bold mt-0.5 ${clsTone(eqMonthlyImpact)}`}>{fmtPct(eqMonthlyImpact)}</div>
              <div className="text-[10px] text-[var(--ink-muted)]">Estimated excess move / mo</div>
            </div>
            <div className="subtle-surface p-3">
              <div className="text-[10px] uppercase text-[var(--ink-muted)]">Treasury Cash Income Δ</div>
              <div className={`font-mono-num text-xl font-bold mt-0.5 ${def.cash_is_material ? clsTone(treasuryDeltaAnnual) : 'text-[var(--ink-muted)]'}`}>
                {def.cash_is_material ? `${treasuryDeltaAnnual >= 0 ? '+' : ''}${fmtMoney(treasuryDeltaAnnual, 1)}/yr` : 'Excluded (<10%)'}
              </div>
              <div className="text-[10px] text-[var(--ink-muted)]">Secondary balance-sheet effect</div>
            </div>
          </div>
        </div>

        <div className="card-surface p-5 sm:p-6 space-y-4">
          <div>
            <div className="flex items-center gap-2">
              <Calculator className="w-4 h-4 text-[var(--accent-gold)]" />
              <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
                EPS × P/E Scenario Range
                <InfoTip id="eps_pe_range" symbol={data.symbol} />
              </h3>
            </div>
            <p className="text-xs text-[var(--ink-muted)]">
              Seeded from peer forward P/E 25th–75th percentiles ({def.peer_pe_p25}x–{def.peer_pe_p75}x)
            </p>
          </div>

          <div className="grid grid-cols-3 gap-3 text-xs">
            <label className="space-y-1">
              <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">Annual EPS ($)</span>
              <input type="number" step="0.1" value={epsInput} onChange={(e) => setEpsInput(e.target.value)} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">Low P/E (x)</span>
              <input type="number" step="1" value={peLow} onChange={(e) => setPeLow(e.target.value)} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">High P/E (x)</span>
              <input type="number" step="1" value={peHigh} onChange={(e) => setPeHigh(e.target.value)} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
            </label>
          </div>

          {peRangeValid ? (
            <div className="subtle-surface p-4 space-y-2 text-xs">
              <div className="font-mono-num text-2xl font-bold text-[var(--ink-primary)]">
                {fmtPrice(epsNum * loNum)} – {fmtPrice(epsNum * hiNum)}
              </div>
              <div>
                Implied vs {fmtPrice(def.price)}:{' '}
                <strong className={clsTone((epsNum * loNum) / def.price - 1)}>{fmtPct(((epsNum * loNum) / def.price - 1) * 100)}</strong> to{' '}
                <strong className={clsTone((epsNum * hiNum) / def.price - 1)}>{fmtPct(((epsNum * hiNum) / def.price - 1) * 100)}</strong>
              </div>
              <div className="text-[11px] text-[var(--ink-muted)]">
                To justify today&apos;s price at {loNum}x–{hiNum}x P/E, annual EPS must reach{' '}
                <strong className="font-mono-num text-[var(--ink-primary)]">{fmtPrice(def.price / hiNum)}–{fmtPrice(def.price / loNum)}</strong>.
                {def.forward_pe && def.forward_pe > 0 && (
                  <> Even if P/E compresses 20% to {(def.forward_pe * 0.8).toFixed(1)}x, +50% EPS growth lifts the price +20%.</>
                )}
              </div>
            </div>
          ) : (
            <div className="text-xs text-rose-500">Enter positive EPS and an ordered P/E range.</div>
          )}
        </div>
      </div>

      {/* 3. Staged Exit & Tax Drag Simulator */}
      <div className="card-surface p-5 sm:p-6 space-y-4">
        <div>
          <h3 className="font-serif-display text-2xl text-[var(--ink-primary)]">
            Short-Term vs Long-Term Tax Drag Calculator
            <InfoTip id="ltcg" symbol={data.symbol} />
          </h3>
          <p className="text-xs text-[var(--ink-muted)]">
            How much stock drop can you tolerate while waiting for the 1-year Long-Term Capital Gains rate?
          </p>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">Shares to Sell</span>
            <input type="number" min="0" value={trimShares} onChange={(e) => setTrimShares(e.target.value)} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">Cost Basis ($)</span>
            <input type="number" min="0" step="0.1" value={costBasis} onChange={(e) => setCostBasis(e.target.value)} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">Short-Term Tax (%)</span>
            <input type="number" min="0" max="55" value={stTaxPct} onChange={(e) => setStTaxPct(Number(e.target.value))} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
          </label>
          <label className="space-y-1">
            <span className="text-[10px] uppercase text-[var(--ink-muted)] font-semibold">Long-Term Tax (%)</span>
            <input type="number" min="0" max="35" value={ltTaxPct} onChange={(e) => setLtTaxPct(Number(e.target.value))} className="w-full px-3 py-1.5 rounded-lg font-mono-num bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)]" />
          </label>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs font-mono-num">
          <div className="subtle-surface p-3"><div className="text-[10px] font-sans text-[var(--ink-muted)] uppercase">Gross Gain</div><div className="text-lg font-semibold mt-0.5">{fmtMoney(grossGain)}</div></div>
          <div className="subtle-surface p-3"><div className="text-[10px] font-sans text-[var(--ink-muted)] uppercase">Sell Now (ST Tax)</div><div className="text-lg font-semibold text-rose-600 dark:text-rose-400 mt-0.5">{fmtMoney(stTax)}</div></div>
          <div className="subtle-surface p-3"><div className="text-[10px] font-sans text-[var(--ink-muted)] uppercase">Wait for LT Tax</div><div className="text-lg font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">{fmtMoney(ltTax)}</div></div>
          <div className="subtle-surface p-3"><div className="text-[10px] font-sans text-[var(--ink-muted)] uppercase">Tax-Wait Cushion</div><div className="text-lg font-semibold text-[var(--accent-gold)] mt-0.5">-{breakevenDrop.toFixed(1)}%</div></div>
        </div>
      </div>

      {/* 4. Weight-Space Programming (WSP) Neural Policy Lab */}
      <WeightSpacePolicyLab data={data} />
    </section>
  );
};

const SliderRow: React.FC<{
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  unit: string;
  onChange: (v: number) => void;
}> = ({ label, value, min, max, step, unit, onChange }) => (
  <div className="space-y-1">
    <div className="flex items-center justify-between">
      <span className="text-[var(--ink-muted)]">{label}</span>
      <span className="font-mono-num font-semibold text-[var(--ink-primary)]">
        {value > 0 && label.startsWith('Δ') ? '+' : ''}
        {value}
        {unit}
      </span>
    </div>
    <input
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      onChange={(e) => onChange(parseFloat(e.target.value))}
      className="w-full accent-amber-600 cursor-pointer"
    />
  </div>
);
