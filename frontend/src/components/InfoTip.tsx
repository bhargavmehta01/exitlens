import React, { useEffect, useRef, useState } from 'react';
import { HelpCircle, MessageSquare } from 'lucide-react';
import { METRIC_GLOSSARY } from '../data/glossary';

interface InfoTipProps {
  id: string;
  symbol?: string;
  onAsk?: (metricId: string) => void;
  className?: string;
}

export const InfoTip: React.FC<InfoTipProps> = ({ id, symbol, onAsk, className = '' }) => {
  const entry = METRIC_GLOSSARY[id];
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  if (!entry) return null;

  return (
    <span
      ref={ref}
      className={`relative inline-flex items-center align-middle ml-1 ${className}`}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label={`Explain ${entry.term}`}
        className="text-[var(--ink-muted)] hover:text-[var(--accent-gold)] transition cursor-pointer focus:outline-none"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open && (
        <span
          role="tooltip"
          onClick={(e) => e.stopPropagation()}
          className="absolute z-50 bottom-full left-1/2 -translate-x-1/2 mb-2 w-72 sm:w-80 rounded-xl bg-slate-900 text-slate-100 dark:bg-slate-800 border border-amber-400/30 shadow-2xl p-3.5 text-left text-[11px] leading-relaxed normal-case tracking-normal font-normal"
        >
          <span className="block text-[10px] uppercase tracking-wider text-amber-300 font-semibold">
            {entry.category}
          </span>
          <span className="block text-xs font-semibold text-white mt-0.5">{entry.term}</span>
          <span className="block mt-1.5 text-slate-200">{entry.what}</span>
          <span className="block mt-1.5 text-slate-300">
            <strong className="text-white">Why it matters:</strong> {entry.why}
          </span>
          <span className="block mt-1 text-emerald-300">
            <strong className="text-emerald-200">How to read:</strong> {entry.howToRead}
          </span>
          {onAsk && (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                onAsk(id);
              }}
              className="mt-2 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
            >
              <MessageSquare className="w-3 h-3" />
              Explain for {symbol || 'this stock'} →
            </button>
          )}
        </span>
      )}
    </span>
  );
};
