export interface SearchResult {
  symbol: string;
  name: string;
  exchange?: string | null;
  type?: string | null;
  sector?: string | null;
}

export interface QuarterPoint {
  date: string;
  label: string;
  revenue: number | null;
  gross_profit: number | null;
  operating_income: number | null;
  net_income: number | null;
  ocf: number | null;
  capex: number | null;
  fcf: number | null;
  sbc: number | null;
  interest_income: number | null;
  interest_expense: number | null;
  net_interest: number | null;
  cash_and_st: number | null;
  total_debt: number | null;
  net_cash: number | null;
  deferred_revenue: number | null;
  deferred_revenue_current: number | null;
  rpo: number | null;
  gross_margin_pct: number | null;
  op_margin_pct: number | null;
  fcf_margin_pct: number | null;
  sbc_pct_rev: number | null;
  rev_yoy_pct: number | null;
  effr: number | null;
}

export interface Pillar {
  key: string;
  label: string;
  weight: number;
  score: number;
  summary: string;
}

export interface EarningsEvent {
  date: string;
  reported_date: string;
  close: number;
  eps_estimate: number | null;
  eps_actual: number | null;
  surprise_pct: number | null;
  beat: boolean | null;
  pre_10d_pct: number | null;
  pre_5d_pct: number | null;
  post_1d_pct: number | null;
  post_5d_pct: number | null;
  post_20d_pct: number | null;
  source: string | null;
}

export interface RegimeRow {
  regime: string;
  months: number;
  ann_return_pct: number | null;
  median_monthly_pct: number | null;
  win_rate_pct: number | null;
}

export interface AnalysisResponse {
  symbol: string;
  generated_at: string;
  company: {
    symbol: string;
    name: string;
    short_name: string;
    sector: string | null;
    industry: string | null;
    exchange: string | null;
    country: string | null;
    currency: string;
    website: string | null;
    employees: number | null;
  };
  quote: {
    price: number;
    day_change_pct: number;
    market_cap: number | null;
    enterprise_value: number | null;
    trailing_pe: number | null;
    forward_pe: number | null;
    price_to_sales: number | null;
    ev_to_revenue: number | null;
    ev_to_ebitda: number | null;
    peg_ratio: number | null;
    beta: number | null;
    dividend_yield_pct: number | null;
    fifty_two_week_high: number;
    fifty_two_week_low: number;
    target_mean_price: number | null;
    target_high_price: number | null;
    target_low_price: number | null;
    recommendation_key: string | null;
    analyst_count: number | null;
    short_percent_of_float_pct: number | null;
  };
  sell_readiness: {
    score: number;
    tier: string;
    color: 'rose' | 'amber' | 'slate' | 'emerald';
    action_guidance: string;
    pillars: Pillar[];
    patterns_to_watch: string[];
  };
  business_model: {
    source: string;
    sic_description: string | null;
    archetype: string;
    monetization: string;
    key_drivers: string[];
    plain_english_summary: string;
    unit_economics: {
      ttm_revenue: number | null;
      ttm_gross_profit: number | null;
      ttm_operating_income: number | null;
      ttm_fcf: number | null;
      revenue_growth_yoy_pct: number | null;
      gross_margin_pct: number | null;
      operating_margin_pct: number | null;
      fcf_margin_pct: number | null;
      sbc_pct_rev: number | null;
      rule_of_40: number | null;
      cash_to_debt_ratio: number | null;
    };
    rate_cashflow_mechanics: {
      rate_cashflow_effect: 'tailwind' | 'headwind' | 'neutral' | 'mixed_nim';
      label: string;
      headline: string;
      explanation: string;
      valuation_tension: string | null;
      cash_and_st: number | null;
      total_debt: number | null;
      net_cash: number | null;
      ttm_interest_income: number | null;
      ttm_interest_expense: number | null;
      ttm_net_interest: number | null;
      implied_cash_yield_pct: number | null;
      implied_debt_cost_pct: number | null;
      est_100bps_annual_impact: number | null;
      low_rate_avg_q_int_income: number | null;
      high_rate_avg_q_int_income: number | null;
    };
    quarterly_history: QuarterPoint[];
    recent_filings: { form: string; date: string; items: string }[];
  };
  technicals: {
    price: number;
    day_change_pct: number;
    sma50: number | null;
    sma200: number | null;
    pct_vs_sma50: number | null;
    pct_vs_sma200: number | null;
    rsi14: number | null;
    high_52w: number;
    low_52w: number;
    pct_from_52w_high: number | null;
    pct_from_52w_low: number | null;
    ret_1m_pct: number | null;
    ret_3m_pct: number | null;
    ret_6m_pct: number | null;
    ret_1y_pct: number | null;
    ret_3y_pct: number | null;
    max_dd_1y_pct: number;
    max_dd_5y_pct: number;
    ann_volatility_pct: number | null;
  };
  price_chart: {
    prices: { date: string; close: number; volume: number; sma50: number | null; sma200: number | null }[];
    milestones: { date: string; label: string; kind: string; detail: string }[];
    macro_daily: {
      effr: { date: string; value: number }[];
      us10y: { date: string; value: number }[];
      cpi_yoy: { date: string; value: number }[];
      spx: { date: string; value: number }[];
    };
  };
  macro_analysis: {
    available: boolean;
    snapshot?: {
      effr: number | null;
      effr_3m_chg: number | null;
      us10y: number | null;
      us10y_3m_chg: number | null;
      us3m: number | null;
      yield_curve_10y_3m: number | null;
      cpi_yoy: number | null;
      core_cpi_yoy: number | null;
      unemployment: number | null;
      vix: number | null;
      rate_regime: string;
      cpi_regime: string;
      vix_regime: string;
    };
    ols?: {
      n_months: number;
      alpha_monthly_pct: number | null;
      beta_spx: number | null;
      beta_10y_per_100bps: number | null;
      beta_cpi_per_1pp: number | null;
      r_squared: number | null;
      p_10y: number | null;
      p_cpi: number | null;
    };
    correlations?: Record<string, number | null>;
    rate_regimes?: RegimeRow[];
    cpi_regimes?: RegimeRow[];
    vix_regimes?: RegimeRow[];
    rolling_corr_10y?: { month: string; corr_10y: number }[];
    monthly_overlay?: {
      month: string;
      stock_idx: number | null;
      spx_idx: number | null;
      effr: number | null;
      us10y: number | null;
      cpi_yoy: number | null;
      stock_ret: number;
    }[];
    derived_patterns?: string[];
  };
  earnings_playbook: {
    next_earnings: {
      date: string | null;
      is_estimate: boolean;
      days_away: number | null;
      is_imminent: boolean;
      eps_avg: number | null;
      eps_low: number | null;
      eps_high: number | null;
      rev_avg: number | null;
      rev_low: number | null;
      rev_high: number | null;
    };
    summary: {
      events_analyzed: number;
      beat_rate_pct: number | null;
      avg_pre_10d_pct: number | null;
      avg_post_1d_pct: number | null;
      avg_post_5d_pct: number | null;
      avg_beat_post_1d_pct: number | null;
      avg_miss_post_1d_pct: number | null;
      sell_the_news_count: number;
      sell_the_news_flag: boolean;
    };
    events: EarningsEvent[];
  };
  unclaimed_revenue: {
    available: boolean;
    has_rpo?: boolean;
    verdict: 'building' | 'steady' | 'decelerating' | 'not_applicable';
    headline: string;
    explanation: string;
    latest?: {
      date: string | null;
      deferred_revenue: number | null;
      deferred_yoy_pct: number | null;
      rpo: number | null;
      rpo_yoy_pct: number | null;
      implied_billings: number | null;
      billings_yoy_pct: number | null;
      backlog_coverage_x: number | null;
      rev_yoy_pct: number | null;
    };
    series: {
      date: string;
      label: string;
      revenue: number | null;
      deferred_revenue: number | null;
      deferred_revenue_current: number | null;
      rpo: number | null;
      implied_billings: number | null;
      backlog_coverage_x: number | null;
      rev_yoy_pct: number | null;
      deferred_yoy_pct: number | null;
      rpo_yoy_pct: number | null;
      billings_yoy_pct: number | null;
    }[];
  };
  peer_pulse: {
    group_label: string;
    sector_etf: string;
    etf_ret_3m_pct: number | null;
    etf_ret_6m_pct: number | null;
    avg_revenue_growth_pct: number | null;
    avg_ret_3m_pct: number | null;
    peers_down_over_5pct: number;
    signal: 'slowing' | 'strong' | 'mixed';
    peers: {
      symbol: string;
      name: string;
      price: number | null;
      market_cap: number | null;
      revenue_growth_pct: number | null;
      gross_margin_pct: number | null;
      forward_pe: number | null;
      ev_to_revenue: number | null;
      ret_3m_pct: number | null;
      ret_6m_pct: number | null;
    }[];
  };
  news: { title: string; publisher: string; date: string | null; url: string | null }[];
  seasonality: { month: string; avg_return_pct: number; win_rate_pct: number; samples: number }[];
  disclaimer: string;
}
