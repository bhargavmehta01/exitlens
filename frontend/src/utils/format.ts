export function fmtMoney(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = val < 0 ? '-' : '';
  const v = Math.abs(val);
  if (v >= 1e12) return `${sign}$${(v / 1e12).toFixed(digits)}T`;
  if (v >= 1e9) return `${sign}$${(v / 1e9).toFixed(digits)}B`;
  if (v >= 1e6) return `${sign}$${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e3) return `${sign}$${v.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;
  return `${sign}$${v.toFixed(2)}`;
}

export function fmtPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return `$${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function fmtPct(val: number | null | undefined, showSign = true): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  const sign = showSign && val > 0 ? '+' : '';
  return `${sign}${val.toFixed(1)}%`;
}

export function fmtNum(val: number | null | undefined, suffix = ''): string {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return `${val.toFixed(1)}${suffix}`;
}

export function clsTone(val: number | null | undefined): string {
  if (val === null || val === undefined) return 'text-slate-500 dark:text-slate-400';
  if (val > 0) return 'text-emerald-600 dark:text-emerald-400';
  if (val < 0) return 'text-rose-600 dark:text-rose-400';
  return 'text-slate-600 dark:text-slate-300';
}
