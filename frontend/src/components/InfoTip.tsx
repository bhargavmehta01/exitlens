import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle, MessageSquare } from 'lucide-react';
import { METRIC_GLOSSARY } from '../data/glossary';

interface InfoTipProps {
  id: string;
  symbol?: string;
  onAsk?: (metricId: string) => void;
  className?: string;
}

const VIEWPORT_PADDING = 12;
const TOOLTIP_GAP = 8;
const FALLBACK_WIDTH = 320;
const FALLBACK_HEIGHT = 220;
const HOVER_CLOSE_DELAY_MS = 150;

export const InfoTip: React.FC<InfoTipProps> = ({ id, symbol, onAsk, className = '' }) => {
  const entry = METRIC_GLOSSARY[id];
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; ready: boolean }>({
    top: 0,
    left: 0,
    ready: false,
  });
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const openTip = useCallback(() => {
    clearCloseTimer();
    setOpen(true);
  }, [clearCloseTimer]);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const updatePosition = useCallback(() => {
    const triggerEl = triggerRef.current;
    if (!triggerEl) return;

    const rect = triggerEl.getBoundingClientRect();
    const tipRect = tooltipRef.current?.getBoundingClientRect();
    const tipWidth = tipRect?.width || FALLBACK_WIDTH;
    const tipHeight = tipRect?.height || FALLBACK_HEIGHT;

    const preferredTop = rect.top - tipHeight - TOOLTIP_GAP;
    let top = preferredTop < VIEWPORT_PADDING ? rect.bottom + TOOLTIP_GAP : preferredTop;
    const maxTop = Math.max(VIEWPORT_PADDING, window.innerHeight - tipHeight - VIEWPORT_PADDING);
    top = Math.min(Math.max(VIEWPORT_PADDING, top), maxTop);

    const centeredLeft = rect.left + rect.width / 2 - tipWidth / 2;
    const maxLeft = Math.max(VIEWPORT_PADDING, window.innerWidth - tipWidth - VIEWPORT_PADDING);
    const left = Math.min(Math.max(VIEWPORT_PADDING, centeredLeft), maxLeft);

    setCoords({ top, left, ready: true });
  }, []);

  useLayoutEffect(() => {
    if (!open) {
      setCoords((prev) => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }
    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        triggerRef.current &&
        !triggerRef.current.contains(target) &&
        (!tooltipRef.current || !tooltipRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  if (!entry) return null;

  return (
    <span
      ref={triggerRef}
      className={`relative inline-flex items-center align-middle ml-1 ${className}`}
      onMouseEnter={openTip}
      onMouseLeave={scheduleClose}
    >
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          clearCloseTimer();
          setOpen((v) => !v);
        }}
        aria-label={`Explain ${entry.term}`}
        className="text-[var(--ink-muted)] hover:text-[var(--accent-gold)] transition cursor-pointer focus:outline-none"
      >
        <HelpCircle className="w-3.5 h-3.5" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={tooltipRef}
            role="tooltip"
            onClick={(e) => e.stopPropagation()}
            onMouseEnter={openTip}
            onMouseLeave={scheduleClose}
            style={{
              top: `${coords.top}px`,
              left: `${coords.left}px`,
              fontFamily: '"Inter", system-ui, -apple-system, sans-serif',
              visibility: coords.ready ? 'visible' : 'hidden',
            }}
            className="fixed z-[9999] w-72 sm:w-80 max-w-[calc(100vw-24px)] rounded-xl bg-slate-900 text-slate-100 dark:bg-slate-800 border border-amber-400/30 shadow-2xl p-3.5 text-left font-sans antialiased text-xs leading-relaxed normal-case tracking-normal font-normal"
          >
            <div className="text-[10px] font-semibold uppercase tracking-wider text-amber-300">
              {entry.category}
            </div>
            <div className="text-[13px] font-semibold text-white mt-0.5 leading-snug">
              {entry.term}
            </div>
            <p className="text-xs text-slate-100 mt-1.5 leading-relaxed">{entry.what}</p>
            <p className="text-xs text-slate-200 mt-1.5 leading-relaxed">
              <strong className="font-semibold text-white">Why it matters:</strong> {entry.why}
            </p>
            <p className="text-xs text-emerald-200 mt-1.5 leading-relaxed">
              <strong className="font-semibold text-emerald-100">How to read:</strong>{' '}
              {entry.howToRead}
            </p>
            {onAsk && (
              <button
                type="button"
                onClick={() => {
                  clearCloseTimer();
                  setOpen(false);
                  onAsk(id);
                }}
                className="mt-2.5 inline-flex items-center gap-1 text-[11px] font-semibold text-amber-300 hover:text-amber-200 underline underline-offset-2 cursor-pointer"
              >
                <MessageSquare className="w-3 h-3" />
                Explain for {symbol || 'this stock'} →
              </button>
            )}
          </div>,
          document.body,
        )}
    </span>
  );
};
