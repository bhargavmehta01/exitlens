import React from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Search, X } from 'lucide-react';

export interface SortState<K extends string> {
  key: K;
  dir: 'asc' | 'desc';
}

export function toggleSort<K extends string>(prev: SortState<K>, key: K, defaultDir: 'asc' | 'desc' = 'desc'): SortState<K> {
  if (prev.key === key) {
    return { key, dir: prev.dir === 'asc' ? 'desc' : 'asc' };
  }
  return { key, dir: defaultDir };
}

export function sortRows<T>(
  rows: T[],
  getter: (row: T) => string | number | boolean | null | undefined,
  dir: 'asc' | 'desc'
): T[] {
  const mult = dir === 'asc' ? 1 : -1;
  return [...rows].sort((a, b) => {
    const av = getter(a);
    const bv = getter(b);
    const aEmpty = av === null || av === undefined || (typeof av === 'number' && Number.isNaN(av));
    const bEmpty = bv === null || bv === undefined || (typeof bv === 'number' && Number.isNaN(bv));
    if (aEmpty && bEmpty) return 0;
    if (aEmpty) return 1;
    if (bEmpty) return -1;
    if (typeof av === 'number' && typeof bv === 'number') {
      return (av - bv) * mult;
    }
    if (typeof av === 'boolean' && typeof bv === 'boolean') {
      return (Number(av) - Number(bv)) * mult;
    }
    return String(av).localeCompare(String(bv)) * mult;
  });
}

export const TableSearchInput: React.FC<{
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
}> = ({ value, onChange, placeholder = 'Filter rows…', className = '' }) => (
  <div className={`relative inline-flex items-center ${className}`}>
    <Search className="w-3 h-3 text-[var(--ink-muted)] absolute left-2.5 pointer-events-none" />
    <input
      type="text"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      placeholder={placeholder}
      className="w-full pl-7 pr-6 py-1 rounded-lg text-[11px] bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:ring-1 focus:ring-[var(--accent-gold)]/50"
    />
    {value && (
      <button
        type="button"
        onClick={() => onChange('')}
        aria-label="Clear filter"
        className="absolute right-1.5 text-[var(--ink-muted)] hover:text-[var(--ink-primary)] cursor-pointer"
      >
        <X className="w-3 h-3" />
      </button>
    )}
  </div>
);

export interface FilterPillOption<K extends string> {
  key: K;
  label: string;
  count?: number;
  tone?: 'emerald' | 'rose' | 'amber' | 'sky';
}

const TONE_ACTIVE: Record<string, string> = {
  emerald: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/40',
  rose: 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/40',
  amber: 'bg-amber-500/15 text-amber-800 dark:text-amber-200 border-amber-500/40',
  sky: 'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/40',
};

export function FilterPills<K extends string>({
  options,
  value,
  onChange,
  className = '',
}: {
  options: FilterPillOption<K>[];
  value: K;
  onChange: (next: K) => void;
  className?: string;
}) {
  return (
    <div className={`inline-flex items-center flex-wrap gap-1 ${className}`}>
      {options.map((opt) => {
        const active = value === opt.key;
        const activeCls =
          opt.tone && TONE_ACTIVE[opt.tone]
            ? TONE_ACTIVE[opt.tone]
            : 'bg-[var(--bg-card)] text-[var(--ink-primary)] border-[var(--accent-gold)]/50 shadow-sm';
        return (
          <button
            key={opt.key}
            type="button"
            onClick={() => onChange(opt.key)}
            className={`px-2 py-0.5 rounded-full text-[11px] border transition cursor-pointer inline-flex items-center gap-1 whitespace-nowrap ${
              active
                ? `${activeCls} font-semibold`
                : 'bg-[var(--bg-subtle)] text-[var(--ink-muted)] border-[var(--border-subtle)] hover:text-[var(--ink-primary)]'
            }`}
          >
            <span>{opt.label}</span>
            {opt.count !== undefined && (
              <span className="font-mono-num text-[10px] opacity-75">{opt.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function SortableTh<K extends string>({
  label,
  sortKey,
  sort,
  onToggle,
  align = 'left',
  className = '',
}: {
  label: string;
  sortKey: K;
  sort: SortState<K>;
  onToggle: (key: K) => void;
  align?: 'left' | 'right' | 'center';
  className?: string;
}) {
  const active = sort.key === sortKey;
  const alignCls = align === 'right' ? 'text-right' : align === 'center' ? 'text-center' : 'text-left';
  const justifyCls = align === 'right' ? 'justify-end' : align === 'center' ? 'justify-center' : 'justify-start';
  return (
    <th className={`${alignCls} ${className}`}>
      <button
        type="button"
        onClick={() => onToggle(sortKey)}
        className={`inline-flex items-center gap-1 ${justifyCls} uppercase tracking-wider hover:text-[var(--ink-primary)] transition cursor-pointer ${
          active ? 'text-[var(--ink-primary)] font-semibold' : ''
        }`}
      >
        <span>{label}</span>
        {active ? (
          sort.dir === 'asc' ? <ArrowUp className="w-3 h-3 shrink-0" /> : <ArrowDown className="w-3 h-3 shrink-0" />
        ) : (
          <ArrowUpDown className="w-3 h-3 opacity-40 shrink-0" />
        )}
      </button>
    </th>
  );
}
