import type { AnalysisResponse, CompareItem, SearchResult } from './types';

export async function searchStocks(query: string): Promise<SearchResult[]> {
  const q = query.trim();
  if (!q) return [];
  const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.results ?? [];
}

export async function analyzeStock(symbol: string, refresh = false): Promise<AnalysisResponse> {
  const res = await fetch(`/api/analyze/${encodeURIComponent(symbol.trim().toUpperCase())}?refresh=${refresh ? 1 : 0}`);
  if (!res.ok) {
    let msg = `Failed to analyze ${symbol}`;
    try {
      const err = await res.json();
      if (err?.detail) msg = err.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json();
}

export async function compareStocks(symbols: string[]): Promise<CompareItem[]> {
  if (!symbols.length) return [];
  const res = await fetch(`/api/compare?tickers=${encodeURIComponent(symbols.slice(0, 3).join(','))}`);
  if (!res.ok) return [];
  const data = await res.json();
  return data.items ?? [];
}
