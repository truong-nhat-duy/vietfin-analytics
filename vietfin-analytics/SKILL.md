---
name: vietfin-analytics
description: Enterprise Financial Intelligence & Analytical Engine for Vietnamese Publicly Listed Companies (HOSE, HNX, UPCOM) based on VAS Medallion Lakehouse Architecture and DuckDB/MotherDuck OLAP. Use when the user asks about Vietnamese listed corporate financials, financial statement analysis (ROE/ROA/D-E/profit margins), company benchmarking, Altman Z-score / DCF valuation, or any financial data analysis on Vietnamese stock market data.
version: 1.0.0
author: Nhat Duy Truong
license: MIT
tools:
  - yahoo_finance
  - finnhub
  - duckdb_local
---

# VietFin Analytics Agent Skill

Use this skill to query, analyze, and produce dashboards for Vietnamese publicly listed companies (HOSE, HNX, UPCOM) using the VietFin Analytics Medallion Lakehouse pipeline.

## Data Model & Sources

VietFin Analytics builds an ETL/ELT pipeline (Python) that ingests semi-structured financial reporting metrics from listed companies and standardizes them under **Vietnamese Accounting Standards (VAS)** into a three-tier Medallion architecture:

- **Bronze** — raw, immutable Parquet/JSON dumps of source data.
- **Silver** — normalized long-format line items: `silver_financials` (ticker, period, report_period, net_revenue, gross_profit, net_income, total_assets, total_liabilities, total_equity).
- **Gold** — analytical feature store: `gold_financial_ratios` and `fact_financials` with precomputed ROE, ROA, debt-to-equity, gross/net margins.

Local storage is DuckDB (Parquet + `vietfin.duckdb`); cloud OLAP is MotherDuck (`md:vietfin_db`). Buyers run this locally (DuckDB is a local engine) or connect to their own MotherDuck account — the skill must never assume remote credentials are available.

## Quick Start

```bash
# 1. Local analysis (no credentials required)
python - <<'PY'
import duckdb, pandas as pd
con = duckdb.connect("data/gold/financial_ratios.parquet", read_only=True)
print(con.sql("SELECT ticker, COUNT(*) AS n_periods FROM gold_financial_ratios GROUP BY ticker ORDER BY n_periods DESC LIMIT 20").df())
PY
```

Or query an existing local DuckDB file:

```bash
python - <<'PY'
import duckdb, os
db = "data/vietfin.duckdb"
if not os.path.exists(db):
    db = "data/gold/financial_ratios.parquet"
con = duckdb.connect(db, read_only=(db.endswith(".parquet")))
print(con.sql("SELECT ticker, roe_pct, roa_pct, debt_to_equity FROM gold_financial_ratios ORDER BY roe_pct DESC LIMIT 10").df())
PY
```

If MotherDuck credentials are available in the environment (`MOTHERDUCK_TOKEN`), you may connect via `duckdb.connect("md:vietfin_db?token=...")`. Otherwise, fall back to local Parquet/DuckDB — do not block on missing cloud credentials.

## Standard Queries (DuckDB / MotherDuck compatible)

### Top performers by ROE and ROA

```sql
SELECT ticker,
       COUNT(*) AS observations,
       ROUND(AVG(roe_pct), 2) AS avg_roe_pct,
       ROUND(AVG(roa_pct), 2) AS avg_roa_pct
FROM gold_financial_ratios
WHERE roe_pct IS NOT NULL
GROUP BY ticker
ORDER BY avg_roe_pct DESC
LIMIT 20;
```

### DuPont 3-factor decomposition

```sql
SELECT ticker, report_period,
       roe_pct AS roe_pct,
       roa_pct AS roa_pct,
       ROUND(total_assets / NULLIF(total_equity, 0), 2) AS equity_multiplier
FROM fact_financials
WHERE roe_pct IS NOT NULL
ORDER BY ticker, report_period DESC
LIMIT 100;
```

> Note: `gold_financial_ratios` stores final ROE/ROA ratios; `fact_financials` stores raw components plus derived ratios. Use `gold_financial_ratios` for cross-sectional ranking and `fact_financials` for time-series/duPont breakdowns.

### Leverage & profitability screening

```sql
SELECT ticker, report_period,
       net_revenue, net_income, total_assets, total_equity,
       debt_to_equity, roe_pct, roa_pct
FROM fact_financials
WHERE report_period LIKE '%2024%'
ORDER BY debt_to_equity ASC, roe_pct DESC
LIMIT 50;
```

### Altman Z-score (private-sector heuristic, VAR2)

```sql
SELECT ticker, report_period,
       (1.2 * (current_assets - current_liabilities) / total_assets)
     + (1.4 * retained_earnings / total_assets)
     + (3.3 * ebit / total_assets)
     + (0.6 * market_cap / NULLIF(total_liabilities, 0))
     + (1.0 * sales / total_assets) AS z_score
FROM fact_financials
WHERE total_assets > 0
ORDER BY z_score DESC
LIMIT 20;
```

> If columns are not present in the Silver/Gold schema, compute them from the raw line items instead of assuming; return `[Cần bổ sung nguồn/số liệu tại đây]` when data is missing.

## Financial Ratio Reference

| Indicator | Formula | Interpretation |
|---|---|---|
| ROE | net_income / total_equity * 100 | Return generated for shareholders |
| ROA | net_income / total_assets * 100 | Return on total assets |
| D/E | total_liabilities / total_equity | Leverage; higher = more risk |
| Gross margin | gross_profit / net_revenue * 100 | Pricing power after COGS |
| Net margin | net_income / net_revenue * 100 | Bottom-line profitability |

All ratios are stored in percent (`*_pct`) for profitability and plain multiples for `debt_to_equity`.

## Agent Workflow Rules

1. **Identify scope**: confirm whether the user needs one ticker, an exchange list (HOSE/HNX/UPCOM), or a sector comparison.
2. **State the source**: always say whether data came from Gold (precomputed ratios), Silver (line items), or an external market API (Yahoo Finance/Finnhub via Agensi.io).
3. **Check for missing data**: NULL/empty values are common for `net_income`, `roe_pct`, `roa_pct`; report missing coverage instead of filling with zeros silently.
4. **Report economic magnitude**: give ROE/ROA/D-E values plus context (sector, trend, year), not just p-values or raw numbers.
5. **No fabricated figures**: if data is unavailable, say so explicitly and suggest the next step.

## Limitations

- Enterprise data is licensed/fetched via permitted channels; no scraping bypasses or CAPTCHA evasion.
- 2020 may be excluded or duplicated in some aggregations; state the year range when reporting.
- Market cap and current-price metrics require an external quote API; local Gold tables may contain only fundamentals.