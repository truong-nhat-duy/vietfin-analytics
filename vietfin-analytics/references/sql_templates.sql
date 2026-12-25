-- VietFin Analytics standard SQL templates (DuckDB / MotherDuck compatible)

-- 1. Top 20 tickers by latest ROE
SELECT ticker, report_period, roe_pct, roa_pct, debt_to_equity
FROM gold_financial_ratios
ORDER BY roe_pct DESC NULLS LAST
LIMIT 20;

-- 2. Count of firms per exchange in the Gold feature store
SELECT ticker, COUNT(*) AS periods
FROM gold_financial_ratios
GROUP BY ticker
ORDER BY periods DESC
LIMIT 100;

-- 3. DuPont 3-factor from raw components
SELECT ticker, report_period,
       net_income / NULLIF(total_equity, 0) * 100 AS roe_pct,
       net_income / NULLIF(total_assets, 0) * 100 AS roa_pct,
       total_assets / NULLIF(total_equity, 0) AS equity_multiplier
FROM fact_financials
WHERE net_income IS NOT NULL
ORDER BY ticker, report_period DESC;

-- 4. Leverage vs profitability screening
SELECT ticker, report_period, debt_to_equity, roe_pct, roa_pct
FROM fact_financials
WHERE debt_to_equity IS NOT NULL
ORDER BY debt_to_equity ASC, roe_pct DESC
LIMIT 50;

-- 5. Coverage / missing-data audit
SELECT ticker,
       COUNT(*) AS n_rows,
       SUM(CASE WHEN net_income IS NULL THEN 1 ELSE 0 END) AS missing_net_income,
       SUM(CASE WHEN roe_pct IS NULL THEN 1 ELSE 0 END) AS missing_roe
FROM fact_financials
GROUP BY ticker
ORDER BY missing_roe DESC
LIMIT 20;