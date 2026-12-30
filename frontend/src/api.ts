import type { AlertSettings, AnalysisResponse, AuthUser, CompareItem, PortfolioDashboard, RecentCongressResponse, SchwabStatus, SearchResult, TopBuysResponse, TrendingResponse, UserAlertItem, WatchlistDashboardResponse, WspRecipe, WspRunResponse, WspStatusResponse } from './types';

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

export async function fetchRecentCongressTrades(limit = 25, refresh = false): Promise<RecentCongressResponse> {
  const res = await fetch(`/api/politicians/recent?limit=${limit}&refresh=${refresh ? 'true' : 'false'}`);
  if (!res.ok) throw new Error('Failed to load recent Congress trades');
  return res.json();
}

export async function fetchTrendingTickers(refresh = false): Promise<TrendingResponse> {
  const res = await fetch(`/api/trending?refresh=${refresh ? 1 : 0}`);
  if (!res.ok) throw new Error('Failed to load trending tickers');
  return res.json();
}

export async function fetchTopBuys(limit = 20, refresh = false): Promise<TopBuysResponse> {
  const res = await fetch(`/api/top-buys?limit=${limit}&refresh=${refresh ? 1 : 0}`);
  if (!res.ok) throw new Error('Failed to load top buy stocks');
  return res.json();
}

// --- Saved Per-User Watchlist ---
export async function fetchUserWatchlist(): Promise<string[]> {
  const res = await fetch('/api/watchlist', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load saved watchlist');
  const d = await res.json();
  return Array.isArray(d.symbols) ? d.symbols : [];
}

export async function addUserWatchlist(symbol: string): Promise<string[]> {
  const res = await fetch('/api/watchlist', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbol }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Failed to save ticker');
  return Array.isArray(d.symbols) ? d.symbols : [];
}

export async function removeUserWatchlist(symbol: string): Promise<string[]> {
  const res = await fetch(`/api/watchlist/${encodeURIComponent(symbol)}`, {
    method: 'DELETE',
    credentials: 'include',
  });
  if (!res.ok) throw new Error('Failed to remove ticker');
  const d = await res.json();
  return Array.isArray(d.symbols) ? d.symbols : [];
}

export async function syncUserWatchlist(symbols: string[]): Promise<string[]> {
  const res = await fetch('/api/watchlist', {
    method: 'PUT',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ symbols }),
  });
  if (!res.ok) throw new Error('Failed to sync watchlist');
  const d = await res.json();
  return Array.isArray(d.symbols) ? d.symbols : [];
}

// --- Private Auth ---
export async function fetchAuthMe(): Promise<AuthUser | null> {
  const res = await fetch('/api/auth/me', { credentials: 'include' });
  if (!res.ok) return null;
  const d = await res.json();
  return d.authenticated ? d.user : null;
}

export async function loginUser(email: string, password: string): Promise<AuthUser> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Login failed');
  return d.user;
}

export async function registerUser(email: string, password: string, display_name: string): Promise<AuthUser> {
  const res = await fetch('/api/auth/register', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password, display_name }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Registration failed');
  return d.user;
}

export async function logoutUser(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'include' });
}

// --- Private Portfolio & Schwab ---
export async function fetchWatchlistDashboard(symbols?: string[], refresh = false): Promise<WatchlistDashboardResponse> {
  const params = new URLSearchParams();
  if (symbols && symbols.length > 0) params.set('symbols', symbols.join(','));
  if (refresh) params.set('refresh', '1');
  const res = await fetch(`/api/watchlist/dashboard?${params.toString()}`, { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load watchlist dashboard');
  return res.json();
}

export async function fetchPortfolio(refresh = false): Promise<PortfolioDashboard> {
  const res = await fetch(`/api/portfolio?refresh=${refresh ? 1 : 0}`, { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load portfolio');
  return res.json();
}

export async function fetchPortfolioSymbol(symbol: string): Promise<{ held: boolean; shares?: number; avg_cost?: number | null; entry_date?: string | null; accounts?: string[] }> {
  const res = await fetch(`/api/portfolio/position/${encodeURIComponent(symbol)}`, { credentials: 'include' });
  if (!res.ok) return { held: false };
  return res.json();
}

export async function importSchwabCsv(file: File, accountName: string, ownerLabel: string): Promise<{ accounts_imported: unknown[]; total_positions: number }> {
  const form = new FormData();
  form.append('file', file);
  form.append('account_name', accountName);
  form.append('owner_label', ownerLabel);
  const res = await fetch('/api/portfolio/import-csv', { method: 'POST', credentials: 'include', body: form });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'CSV import failed');
  return d;
}

export async function deletePortfolioAccount(id: number): Promise<void> {
  await fetch(`/api/portfolio/accounts/${id}`, { method: 'DELETE', credentials: 'include' });
}

export async function fetchSchwabStatus(): Promise<SchwabStatus> {
  const res = await fetch('/api/schwab/status', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to check Schwab status');
  return res.json();
}

export async function startSchwabConnect(label: string, owner_label: string): Promise<string> {
  const res = await fetch('/api/schwab/connect/start', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ label, owner_label }),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Unable to start Schwab connection');
  return d.authorize_url;
}

export async function syncSchwabConnection(id: number): Promise<{ synced_accounts: unknown[] }> {
  const res = await fetch(`/api/schwab/sync/${id}`, { method: 'POST', credentials: 'include' });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Schwab sync failed');
  return d;
}

export async function deleteSchwabConnection(id: number): Promise<void> {
  await fetch(`/api/schwab/connections/${id}`, { method: 'DELETE', credentials: 'include' });
}

// --- Real FinBERT Weight-Space Programming (WSP) ---
export async function fetchWspStatus(): Promise<WspStatusResponse> {
  const res = await fetch('/api/wsp/status', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load FinBERT WSP status');
  return res.json();
}

export async function runWspFinbert(payload: Partial<WspRecipe> & { symbol?: string; custom_text?: string }): Promise<WspRunResponse> {
  const res = await fetch('/api/wsp/finbert/run', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'FinBERT WSP run failed');
  return d;
}

export async function syncAllSchwab(): Promise<{ synced: unknown[]; errors: { label: string; error: string }[] }> {
  const res = await fetch('/api/schwab/sync-all', { method: 'POST', credentials: 'include' });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Schwab sync-all failed');
  return d;
}

export async function fetchAlerts(): Promise<{ alerts: UserAlertItem[]; settings: AlertSettings }> {
  const res = await fetch('/api/alerts', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load alerts');
  return res.json();
}

export async function fetchAlertSettings(): Promise<AlertSettings> {
  const res = await fetch('/api/alerts/settings', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load alert settings');
  return res.json();
}

export async function saveAlertSettings(settings: AlertSettings): Promise<AlertSettings> {
  const res = await fetch('/api/alerts/settings', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Failed to save alert settings');
  return d;
}

export async function sendTestWebhook(settings: AlertSettings): Promise<{ ok: boolean }> {
  const res = await fetch('/api/alerts/test-webhook', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Test webhook failed');
  return d;
}

export async function saveWspPatch(patch: WspRecipe): Promise<WspStatusResponse> {
  const res = await fetch('/api/wsp/patch', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  const d = await res.json();
  if (!res.ok) throw new Error(d.detail || 'Sign in to save an active WSP patch');
  return d;
}
