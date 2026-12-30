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
  cost_of_revenue: number | null;
  gross_profit: number | null;
  rd_expense: number | null;
  sm_expense: number | null;
  operating_income: number | null;
  net_income: number | null;
  eps_diluted: number | null;
  ocf: number | null;
  capex: number | null;
  fcf: number | null;
  sbc: number | null;
  interest_income: number | null;
  interest_expense: number | null;
  net_interest: number | null;
  total_assets: number | null;
  cash_and_st: number | null;
  total_debt: number | null;
  net_cash: number | null;
  deferred_revenue: number | null;
  deferred_revenue_current: number | null;
  rpo: number | null;
  gross_margin_pct: number | null;
  cogs_pct_rev: number | null;
  rd_pct_rev: number | null;
  sm_pct_rev: number | null;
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

export interface LensCard {
  name: string;
  subtitle: string;
  signal: 'Buy' | 'Hold' | 'Trim' | 'Sell';
  score_buy: number;
  score_sell: number;
  rationale: string;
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
  geom_ann_return_pct?: number | null;
  median_monthly_pct: number | null;
  vs_spx_median_pct?: number | null;
  win_rate_pct: number | null;
}

export interface AnomalyItem {
  date: string;
  close: number;
  ret_1d_pct: number;
  vol_zscore: number;
  range_pct: number;
  kind: 'accumulation' | 'distribution' | 'volatility_shock';
  score: number;
}

export interface InsiderTx {
  date: string;
  filing_date: string;
  owner: string;
  title: string;
  type: 'Buy' | 'Sell';
  code: 'P' | 'S';
  shares: number;
  price: number;
  value_usd: number;
}

export interface BacktestDecision {
  date: string;
  end_date: string;
  filed_used: string | null;
  period_end: string | null;
  close: number;
  buy_score: number;
  sell_score: number;
  exitwise_flags: number;
  signal: 'BUY_ZONE' | 'HOLD' | 'SELL_REVIEW';
  forward_ret_pct: number;
  outcome: 'correct' | 'missed';
}

export interface BacktestHorizon {
  horizon_sessions: number;
  total_decisions: number;
  sell_signals: number;
  sell_avoided_losses: number;
  sell_hit_rate_pct: number | null;
  sell_avg_forward_ret_pct: number | null;
  mean_sale_advantage_pct: number | null;
  buy_signals: number;
  buy_positive: number;
  buy_hit_rate_pct: number | null;
  buy_avg_forward_ret_pct: number | null;
  hold_signals: number;
  hold_avg_forward_ret_pct: number | null;
  all_avg_forward_ret_pct: number | null;
  verdict: string;
  equity_curve: { date: string; strategy_idx: number; bh_idx: number; signal: string }[];
  strategy_stats: { total_ret_pct: number; max_dd_pct: number; sharpe: number | null };
  buy_and_hold_stats: { total_ret_pct: number; max_dd_pct: number; sharpe: number | null };
  decisions: BacktestDecision[];
}

export interface CompareItem {
  symbol: string;
  name?: string;
  error?: string;
  price?: number;
  market_cap?: number | null;
  action_zone?: string;
  buy_score?: number;
  sell_score?: number;
  high_52w_label?: string;
  rev_yoy_pct?: number | null;
  rpo_yoy_pct?: number | null;
  gross_margin_pct?: number | null;
  cogs_pct_rev?: number | null;
  op_margin_pct?: number | null;
  fcf_margin_pct?: number | null;
  forward_pe?: number | null;
  ev_to_revenue?: number | null;
  implied_10y_growth_pct?: number | null;
  cash_pct_of_assets?: number | null;
  cash_is_material?: boolean;
  insider_signal?: string;
  backtest_60d_sell_hit_pct?: number | null;
  backtest_60d_buy_avg_pct?: number | null;
  sharpe_5y?: number | null;
  peer_pe_premium_flag?: boolean;
}

export interface AuthUser {
  id: number;
  email: string;
  display_name: string;
}

export interface PortfolioDashboard {
  accounts: {
    id: number;
    provider: string;
    account_name: string;
    owner_label: string;
    cash_balance: number;
    last_synced_at: string;
  }[];
  holdings: {
    symbol: string;
    name: string;
    sector: string;
    shares: number;
    avg_cost: number | null;
    price: number | null;
    market_value: number;
    weight_pct: number;
    unrealized_pl: number | null;
    unrealized_pl_pct: number | null;
    accounts: string[];
    action_zone: string;
    buy_score: number | null;
    sell_score: number | null;
    days_to_earnings: number | null;
    insider_signal: string | null;
  }[];
  summary: {
    total_value: number;
    equity_value: number;
    cash_value: number;
    cash_pct: number;
    total_cost: number;
    unrealized_pl: number;
    unrealized_pl_pct: number;
    top1_pct: number;
    top3_pct: number;
    imminent_earnings_count: number;
  };
  sector_weights: { sector: string; value: number; weight_pct: number }[];
  optimizer: {
    available: boolean;
    portfolio_vol_pct?: number;
    portfolio_sharpe?: number;
    optimal_vol_pct?: number;
    optimal_sharpe?: number;
    high_correlation_pairs?: { a: string; b: string; corr: number }[];
    included_count?: number;
    total_holdings?: number;
    excluded_symbols?: string[];
    allocation?: { symbol: string; current_pct: number; optimal_pct: number; delta_pct: number }[];
  };
  quote_source?: 'schwab_realtime' | 'yahoo' | string;
  realtime_quote_count?: number;
  auto_synced_count?: number;
  factors?: PortfolioFactorsData;
  tax_guard?: TaxWashSaleGuardData;
  alerts?: UserAlertItem[];
  refreshing?: boolean;
  generated_at?: string;
  liquidity_regime?: {
    score_100: number;
    cycle_phase: string;
    portfolio_tilt: string;
    net_liq_t: number | null;
    chg_13w_b: number | null;
    move: number | null;
    dxy: number | null;
  } | null;
}

export interface SchwabStatus {
  configured: boolean;
  callback_url: string;
  connections: {
    id: number;
    label: string;
    owner_label: string;
    last_synced_at: string | null;
    status: string;
    days_until_reauth: number;
  }[];
}

export interface MonteCarloCone {
  available: boolean;
  paths?: number;
  horizon_days?: number;
  current_price?: number;
  atr_stop?: number | null;
  prob_up_15pct?: number;
  prob_down_15pct?: number;
  prob_hit_atr_stop_pct?: number | null;
  p10_90d?: number;
  p50_90d?: number;
  p90_90d?: number;
  points: { day: number; label: string; p10: number; p25: number; p50: number; p75: number; p90: number }[];
}

export interface FilingDiff {
  available: boolean;
  latest_form?: string;
  latest_date?: string;
  latest_url?: string;
  prior_form?: string;
  prior_date?: string;
  prior_url?: string;
  keyword_shifts?: { topic: string; latest: number; prior: number; delta: number }[];
  new_sentences?: string[];
}

export interface DisciplineConfig {
  shares: string;
  costBasis: string;
  entryDate: string;
  targetReturnPct: string;
  lossLimitPct: string;
  riskAppetite: 'conservative' | 'balanced' | 'aggressive';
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
  buy_readiness: {
    score: number;
    action_zone: string;
    bull_signals: string[];
  };
  multi_lens: LensCard[];
  high_52w_synthesis: {
    quadrant: 'healthy_breakout' | 'stretched_caution' | 'value_pullback' | 'falling_knife' | 'mid_range';
    label: string;
    explanation: string;
  };
  business_model: {
    source: string;
    sic_description: string | null;
    archetype: string;
    monetization: string;
    key_drivers: string[];
    moat_pillars: string[];
    moat_risks: string[];
    plain_english_summary: string;
    unit_economics: {
      ttm_revenue: number | null;
      ttm_gross_profit: number | null;
      ttm_operating_income: number | null;
      ttm_fcf: number | null;
      revenue_growth_yoy_pct: number | null;
      gross_margin_pct: number | null;
      gross_margin_delta_yoy_pp: number | null;
      cogs_pct_rev: number | null;
      rd_pct_rev: number | null;
      sm_pct_rev: number | null;
      operating_margin_pct: number | null;
      fcf_margin_pct: number | null;
      sbc_pct_rev: number | null;
      rule_of_40: number | null;
      cash_to_debt_ratio: number | null;
    };
    competitive_moat: {
      cost_verdict: 'advantage' | 'disadvantage' | 'inline';
      cost_summary: string;
      company_cogs_pct: number | null;
      peer_median_cogs_pct: number | null;
      cogs_spread_pp: number | null;
      company_gross_margin_pct: number | null;
      peer_median_gross_margin_pct: number | null;
      gm_spread_pp: number | null;
      company_op_margin_pct: number | null;
      peer_median_op_margin_pct: number | null;
      op_spread_pp: number | null;
      company_rev_growth_pct: number | null;
      peer_median_rev_growth_pct: number | null;
      rev_growth_spread_pp: number | null;
      company_forward_pe: number | null;
      peer_median_forward_pe: number | null;
      peer_fpe_p25: number | null;
      peer_fpe_p75: number | null;
      fpe_vs_peer_ratio: number | null;
      peer_pe_premium_flag: boolean;
    };
    rate_cashflow_mechanics: {
      rate_cashflow_effect: 'tailwind' | 'headwind' | 'neutral' | 'mixed_nim' | 'non_core_immaterial';
      cash_is_material: boolean;
      cash_pct_of_assets: number | null;
      total_assets: number | null;
      materiality_note: string;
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
    follow_the_money: {
      available: boolean;
      period_end?: string;
      operating_cash_flow?: number | null;
      investing_cash_flow?: number | null;
      financing_cash_flow?: number | null;
      capex?: number | null;
      acquisitions?: number | null;
      buybacks?: number | null;
      dividends?: number | null;
      debt_issued?: number | null;
      debt_repaid?: number | null;
    };
    filing_excerpts: {
      available: boolean;
      form?: string;
      filing_date?: string;
      report_date?: string;
      url?: string;
      categories?: {
        order_book_rpo: string[];
        customer_exposure: string[];
        procurement_costs: string[];
        debt_and_convertibles: string[];
      };
      conversion_rates?: string[];
    };
    filing_diff?: FilingDiff;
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
    atr14: number | null;
    atr_stops: { conservative: number | null; balanced: number | null; aggressive: number | null };
    macd_hist: number | null;
    bb_pct_b: number | null;
    obv_trend: 'accumulation' | 'distribution';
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
  risk_profile: {
    risk_free_rate_pct: number;
    ann_return_5y_pct: number;
    ann_volatility_5y_pct: number | null;
    sharpe_5y: number | null;
    sortino_5y: number | null;
    calmar_5y: number | null;
    max_dd_5y_pct: number;
    stress_downside_5d_pct: number | null;
    stress_downside_20d_pct: number | null;
    stress_downside_60d_pct: number | null;
    underwater: { date: string; stock_dd_pct: number; spx_dd_pct: number | null }[];
  };
  valuation_bands: {
    available: boolean;
    metric?: string;
    current?: number;
    min?: number;
    p25?: number;
    median?: number;
    p75?: number;
    max?: number;
    current_percentile?: number;
    series: { date: string; ps: number }[];
  };
  reverse_dcf: {
    available: boolean;
    implied_10y_growth_pct?: number;
    assumed_fcf_margin_pct?: number;
    assumed_wacc_pct?: number;
    terminal_fcf_multiple?: number;
  };
  what_if_defaults: {
    price: number;
    shares_outstanding: number | null;
    enterprise_value: number | null;
    net_cash: number | null;
    cash_and_st: number | null;
    cash_is_material: boolean;
    ttm_revenue: number | null;
    rev_growth_pct: number;
    fcf_margin_pct: number;
    wacc_pct: number;
    implied_10y_growth_pct: number | null;
    forward_eps: number | null;
    forward_pe: number | null;
    peer_pe_p25: number;
    peer_pe_median: number;
    peer_pe_p75: number;
    ols_beta_10y: number | null;
    ols_beta_cpi: number | null;
    stress_downside_5d_pct: number | null;
    stress_downside_20d_pct: number | null;
    stress_downside_60d_pct: number | null;
    worst_10pct_earnings_gap_pct: number | null;
    atr14: number | null;
  };
  anomalies: {
    available: boolean;
    method?: string;
    recent_count_30d: number;
    latest_kind?: string | null;
    anomalies: AnomalyItem[];
  };
  insiders: {
    available: boolean;
    signal: 'cluster_buying' | 'net_buying' | 'cluster_selling' | 'net_selling' | 'neutral';
    summary: string;
    buy_value_180d: number;
    sell_value_180d: number;
    unique_buyers_180d: number;
    unique_sellers_180d: number;
    transactions: InsiderTx[];
  };
  politicians?: PoliticianData;
  accounting?: AccountingHealth;
  liquidity?: LiquidityData;
  backtest: {
    available: boolean;
    reason?: string;
    has_pit_sec?: boolean;
    pit_filings_count?: number;
    default_horizon?: string;
    methodology?: string;
    horizons?: Record<string, BacktestHorizon>;
  };
  monte_carlo?: MonteCarloCone;
  ml_forecast?: MlConformalForecast;
  direction_30d?: Direction30dData;
  options_flow?: OptionsFlowData;
  earnings_tone?: EarningsToneData;
  wsp_neural?: WspNeuralSummary;
  price_chart: {
    prices: { date: string; close: number; volume: number; sma50: number | null; sma200: number | null; atr_stop: number | null }[];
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
    date_range?: string | null;
    methodology_note?: string | null;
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
      worst_10pct_gap_pct: number | null;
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
      book_to_bill_x: number | null;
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
      book_to_bill_x: number | null;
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
      cogs_pct_rev: number | null;
      op_margin_pct: number | null;
      profit_margin_pct: number | null;
      trailing_pe: number | null;
      forward_pe: number | null;
      price_to_sales: number | null;
      ev_to_revenue: number | null;
      ret_3m_pct: number | null;
      ret_6m_pct: number | null;
    }[];
  };
  news: { title: string; publisher: string; date: string | null; url: string | null; sentiment?: 'positive' | 'neutral' | 'negative'; sentiment_score?: number }[];
  news_sentiment?: { score_100: number; label: 'Bullish' | 'Neutral' | 'Bearish'; positive_count: number; negative_count: number; neutral_count: number };
  seasonality: { month: string; avg_return_pct: number; win_rate_pct: number; samples: number }[];
  disclaimer: string;
}

export interface PoliticianTrade {
  tx_id: number | null;
  ticker: string;
  issuer_name: string;
  tx_date: string | null;
  filing_date: string | null;
  reporting_gap_days: number | null;
  late_filing: boolean;
  politician: string;
  party: 'D' | 'R' | 'I' | string;
  chamber: 'House' | 'Senate' | string;
  state: string;
  tx_type: 'buy' | 'sell' | string;
  owner: string;
  asset_type: string;
  price: number | null;
  value_usd: number | null;
  size_label: string;
  committees: string[];
  filing_url: string | null;
  labels: string[];
}

export interface PoliticianNewsItem {
  title: string;
  source: string;
  date: string | null;
  url: string;
}

export interface CommunitySpot {
  label: string;
  category: string;
  url: string;
}

export interface RedditBuzz {
  available: boolean;
  in_top_300: boolean;
  rank: number | null;
  rank_24h_ago: number | null;
  rank_change_24h: number | null;
  mentions: number;
  mentions_24h_ago: number | null;
  mentions_change_24h: number | null;
  upvotes: number;
  source: string;
}

export interface PoliticianData {
  available: boolean;
  source: string;
  signal: 'bipartisan_buying' | 'bipartisan_selling' | 'net_buying' | 'net_selling' | 'mixed' | 'neutral';
  summary: string;
  recent_12m_buys: number;
  recent_12m_sells: number;
  recent_12m_buy_usd: number;
  recent_12m_sell_usd: number;
  unique_buyers_12m: number;
  unique_sellers_12m: number;
  dem_buys_12m: number;
  dem_sells_12m: number;
  rep_buys_12m: number;
  rep_sells_12m: number;
  bipartisan_buying: boolean;
  bipartisan_selling: boolean;
  late_filings_12m: number;
  avg_reporting_gap_days: number | null;
  issuer_stats: {
    count_politicians: number | null;
    count_trades: number | null;
    volume_usd: number | null;
    date_first_traded: string | null;
    date_last_traded: string | null;
  } | null;
  capitol_trades_url: string;
  transactions: PoliticianTrade[];
  reddit_buzz: RedditBuzz;
  congress_news: PoliticianNewsItem[];
  spots: CommunitySpot[];
}

export interface RecentCongressResponse {
  available: boolean;
  source: string;
  updated_at: string;
  trades: PoliticianTrade[];
}

export type TrendingCategoryKey =
  | 'yahoo_trending'
  | 'most_actives'
  | 'day_gainers'
  | 'day_losers'
  | 'congress_top'
  | 'reddit_trending';

export interface TrendingItem {
  symbol: string;
  name?: string | null;
  price?: number | null;
  change_pct?: number | null;
  meta?: string | null;
}

export interface TrendingResponse {
  updated_at: string;
  categories: Record<TrendingCategoryKey, TrendingItem[]>;
}

export interface PiotroskiCriterion {
  id: string;
  label: string;
  passed: boolean | null;
  detail: string;
}

export interface AccountingHealth {
  available: boolean;
  period_end?: string | null;
  score_100?: number;
  grade?: 'A+' | 'A' | 'B' | 'C' | 'D';
  liquidity?: {
    current_ratio: number | null;
    quick_ratio: number | null;
    interest_coverage_x: number | null;
    cash_runway_quarters: number | null;
    goodwill_intangibles_pct_assets: number | null;
  };
  leverage?: {
    debt_to_equity: number | null;
    debt_to_assets_pct: number | null;
    net_debt_to_ebitda: number | null;
    ttm_ebitda: number | null;
  };
  efficiency?: {
    roic_pct: number | null;
    roe_pct: number | null;
    roa_pct: number | null;
    asset_turnover_x: number | null;
  };
  quality?: {
    ocf_to_ni_x: number | null;
    fcf_to_ni_x: number | null;
    sloan_accruals_pct: number | null;
    true_fcf_margin_pct: number | null;
    share_dilution_yoy_pct: number | null;
    dso_days: number | null;
    dso_yoy_delta_days: number | null;
    dio_days: number | null;
    dio_yoy_delta_days: number | null;
  };
  piotroski?: {
    score: number;
    evaluated: number;
    verdict: 'Strong' | 'Solid' | 'Weak';
    criteria: PiotroskiCriterion[];
  };
  altman_z?: {
    applicable: boolean;
    score: number | null;
    zone: string;
    note: string;
  };
  green_flags: string[];
  red_flags: string[];
}

export interface LiquidityComponent {
  name: string;
  value: string;
  status: string;
  note: string;
}

export interface LiquidityWeeklyPoint {
  date: string;
  net_liq_t: number;
  soma_t: number;
  tga_b: number;
  rrp_b: number;
  spx: number | null;
  move: number | null;
}

export interface LiquidityData {
  available: boolean;
  updated_at?: string;
  source?: string;
  score_100?: number;
  cycle_phase?: string;
  portfolio_tilt?: string;
  snapshot?: {
    as_of_date: string | null;
    net_liq_t: number | null;
    soma_t: number | null;
    tga_b: number | null;
    rrp_b: number | null;
    chg_4w_b: number | null;
    chg_4w_pct: number | null;
    chg_13w_b: number | null;
    chg_13w_pct: number | null;
    chg_52w_b: number | null;
    chg_52w_pct: number | null;
    sofr: number | null;
    sofr_effr_spread_bps: number | null;
    sofr_tail_spread_bps: number | null;
    move: number | null;
    move_3m_pct: number | null;
    dxy: number | null;
    dxy_3m_pct: number | null;
    hyg_ief_ratio: number | null;
    hyg_ief_3m_pct: number | null;
    gld_price: number | null;
    gld_3m_pct: number | null;
    btc_price: number | null;
    btc_3m_pct: number | null;
  };
  components: LiquidityComponent[];
  weekly_series: LiquidityWeeklyPoint[];
  stock_sensitivity?: {
    available: boolean;
    n_months?: number;
    corr_net_liq?: number;
    beta_per_1pct_liq?: number;
    p_value?: number;
    label?: string;
    summary?: string;
  };
}

export interface TopBuyItem {
  symbol: string;
  name: string;
  price: number | null;
  change_pct: number | null;
  buy_score: number;
  sell_score: number;
  action_zone: string;
  sector: string;
  high_52w_label?: string | null;
  target_upside_pct?: number | null;
}

export interface TopBuysResponse {
  updated_at: string;
  scanning: boolean;
  scanned_count: number;
  universe_size: number;
  items: TopBuyItem[];
}

export interface MlConformalForecast {
  available: boolean;
  reason?: string;
  horizon_days?: number;
  model?: string;
  current_price?: number;
  pred_ret_60d_pct?: number;
  median_price?: number;
  low_80_price?: number;
  high_80_price?: number;
  low_90_price?: number;
  high_90_price?: number;
  prob_up_60d_pct?: number;
  cal_samples?: number;
  train_samples?: number;
  cal_mae_pct?: number;
  cal_directional_acc_pct?: number;
  top_drivers?: { feature: string; impact_pct: number; direction: 'bullish' | 'bearish' }[];
  analyst_target?: number | null;
  vs_analyst_pct?: number | null;
  caveat?: string;
}

export interface WspRecipe {
  name: string;
  alpha_early: number;
  alpha_mid: number;
  alpha_late: number;
  head_scales_l11: number[];
  svd_top_k: number;
  risk_axis_gain: number;
  source?: string;
  oos_dir_acc_pct?: number | null;
  oos_ic?: number | null;
  baseline_dir_acc_pct?: number | null;
  baseline_ic?: number | null;
  calibrated_at?: string | null;
  saved_at?: string | null;
  notes?: string | null;
}

export interface WspStatusResponse {
  available: boolean;
  status: 'idle' | 'warming_up' | 'ready' | 'error';
  error: string | null;
  model_id: string;
  base_model_id: string;
  params_total: number;
  num_layers: number;
  num_heads: number;
  task_vector_ready: boolean;
  active_patch: WspRecipe;
}

export interface WspPredProbs {
  positive: number;
  negative: number;
  neutral: number;
  label: 'positive' | 'negative' | 'neutral';
  score: number;
}

export interface WspTextDiff {
  source: 'news' | 'sec_10q' | 'custom' | string;
  text: string;
  baseline: WspPredProbs;
  patched: WspPredProbs;
  delta_score: number;
  delta_neg: number;
  flipped: boolean;
}

export interface WspAggBucket {
  count: number;
  score_100: number;
  risk_100: number;
}

export interface WspRunResponse {
  model_id: string;
  base_model_id: string;
  recipe: WspRecipe;
  diagnostics: {
    params_total: number;
    params_modified: number;
    total_frobenius_delta: number;
    layer_l2_deltas: number[];
    classifier_singular_values_before: number[];
    classifier_singular_values_after: number[];
  };
  latency_ms: number;
  flips_count: number;
  summary: {
    all: { baseline: WspAggBucket | null; patched: WspAggBucket | null };
    news: { baseline: WspAggBucket | null; patched: WspAggBucket | null };
    sec_10q: { baseline: WspAggBucket | null; patched: WspAggBucket | null };
  };
  items: WspTextDiff[];
}

export interface WspNeuralSummary {
  available: boolean;
  status: string;
  model_id?: string;
  active_patch_name?: string;
  news_score_100?: number | null;
  filing_risk_100?: number | null;
  filing_score_100?: number | null;
  headline_items?: (WspPredProbs & { text: string })[];
  filing_items?: (WspPredProbs & { text: string })[];
}

export interface OptionsFlowData {
  available: boolean;
  reason?: string;
  source?: string;
  updated_at?: string;
  expiration?: string;
  dte?: number;
  is_earnings_expiration?: boolean;
  atm_strike?: number;
  atm_straddle?: number;
  implied_move_pct?: number;
  implied_move_85_pct?: number;
  expected_low?: number;
  expected_high?: number;
  atm_iv_pct?: number | null;
  hv30_pct?: number | null;
  iv_hv_ratio?: number | null;
  iv_regime?: string;
  put_call_oi_ratio?: number | null;
  put_call_vol_ratio?: number | null;
  total_call_oi?: number;
  total_put_oi?: number;
  skew_25d_pct?: number | null;
  max_pain_strike?: number | null;
  signal_summary?: string;
}

export interface EarningsToneData {
  available: boolean;
  latest_date?: string;
  latest_url?: string;
  prior_date?: string | null;
  engine?: string;
  latest_tone_100?: number;
  prior_tone_100?: number | null;
  qoq_delta?: number | null;
  guidance_posture?: string;
  quotes?: {
    text: string;
    label: 'positive' | 'negative' | 'neutral';
    positive: number;
    negative: number;
    kind: 'quote' | 'guidance';
  }[];
}

export interface WatchlistDashboardItem {
  symbol: string;
  name: string;
  sector: string;
  price: number | null;
  day_change_pct: number | null;
  quote_source?: 'schwab_realtime' | 'yahoo' | string;
  range_52w_pct: number | null;
  low_52w: number | null;
  high_52w: number | null;
  action_zone: string;
  buy_score: number | null;
  sell_score: number | null;
  days_to_earnings: number | null;
  target_upside_pct: number | null;
  rsi14: number | null;
  prob_up_30d_pct: number | null;
  conviction_tier: string | null;
  implied_move_pct: number | null;
  guidance_posture: string | null;
  insider_signal: string | null;
}

export interface WatchlistDashboardResponse {
  items: WatchlistDashboardItem[];
  summary: {
    total: number;
    strong_buys: number;
    trim_watch: number;
    imminent_earnings: number;
    avg_buy_score: number;
    avg_sell_score: number;
  };
  quote_source?: 'schwab_realtime' | 'yahoo' | string;
  realtime_quote_count?: number;
  refreshing?: boolean;
  generated_at: string;
}

export interface Direction30dData {
  available: boolean;
  reason?: string;
  horizon_days?: number;
  horizon_trading_days?: number;
  engine_used?: string;
  tabpfn_active?: boolean;
  tabpfn_note?: string;
  base_prob_up_30d_pct?: number;
  catalyst_delta_pct?: number;
  prob_up_30d_pct?: number;
  prob_down_30d_pct?: number;
  prob_low_pct?: number;
  prob_high_pct?: number;
  historical_base_rate_pct?: number;
  conviction_tier?: string;
  brier_score?: number;
  brier_naive?: number;
  brier_skill_pct?: number;
  roc_auc?: number;
  oos_accuracy_pct?: number;
  high_conf_accuracy_pct?: number | null;
  high_conf_samples?: number;
  train_samples?: number;
  cal_samples?: number;
  feature_count?: number;
  top_drivers?: { feature: string; impact_pct: number; direction: 'bullish' | 'bearish' }[];
  catalyst_notes?: string[];
  model_breakdown?: {
    tabpfn_pct: number | null;
    logreg_pct: number;
    histgb_pct: number;
    extratrees_pct: number;
  };
  caveat?: string;
}

export interface PortfolioFactorRow {
  key: string;
  name: string;
  beta: number;
  t_stat: number;
  p_value: number;
  significant: boolean;
  interpretation: string;
}

export interface PortfolioFactorsData {
  available: boolean;
  reason?: string;
  data_source?: string;
  n_days?: number;
  date_range?: string;
  ann_alpha_pct?: number;
  alpha_t_stat?: number;
  r_squared?: number;
  factors?: PortfolioFactorRow[];
  gold_beta?: number | null;
  gold_corr?: number | null;
  crowding_warnings?: string[];
}

export interface TaxWashSaleGuardData {
  tax_rate_pct: number;
  total_harvestable_loss: number;
  est_total_tax_offset: number;
  harvest_candidates: {
    symbol: string;
    name: string;
    account_name: string;
    owner_label: string;
    unrealized_loss: number;
    est_tax_offset: number;
    sell_score?: number | null;
    wash_sale_risk: boolean;
    wash_note: string;
  }[];
  wash_sale_hazards: {
    symbol: string;
    severity: 'high' | 'medium';
    accounts: string[];
    recent_trade_30d: boolean;
    reason: string;
  }[];
  recent_trades_count: number;
  note: string;
}

export interface UserAlertItem {
  key: string;
  severity: 'high' | 'medium' | 'info';
  category: string;
  symbol?: string | null;
  title: string;
  detail: string;
}

export interface AlertSettings {
  sell_threshold: number;
  buy_threshold: number;
  earnings_days: number;
  schwab_reauth_days: number;
  tax_rate_pct: number;
  webhook_url: string;
  enabled: boolean;
  updated_at?: string | null;
}
