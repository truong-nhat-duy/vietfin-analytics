<div align="center">

# VIETFIN ANALYTICS
### Financial statement data pipeline for companies listed in Vietnam

<img src="logo.jpg" alt="VietFin Analytics Logo" width="200" style="border-radius: 50%;">

[![Streamlit App](https://static.streamlit.io/badges/streamlit_badge_black_white.svg)](https://vietfin-analytics.streamlit.app)
[![Web Portal](https://img.shields.io/badge/Web_Portal-GitHub_Pages-blue?style=flat&logo=github)](https://truong-nhat-duy.github.io/vietfin-analytics/)
[![Agensi.io Skill](https://img.shields.io/badge/Agensi.io-Agent_Skill-purple?style=flat&logo=openai)](https://www.agensi.io/sell)
[![Python Version](https://img.shields.io/badge/Python-3.11+-3776AB?style=flat&logo=python&logoColor=white)](https://www.python.org/)
[![OLAP Engine](https://img.shields.io/badge/Engine-DuckDB-FFF000?style=flat&logo=duckdb&logoColor=black)](https://duckdb.org/)
[![Cloud Data Warehouse](https://img.shields.io/badge/Cloud-MotherDuck-FF6B00?style=flat&logo=motherduck)](https://motherduck.com/)
[![Architecture](https://img.shields.io/badge/Architecture-Medallion-blueviolet?style=flat)]()
[![License](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

*A Python ETL pipeline, organised in bronze, silver and gold layers, that collects, cleans and serves financial statement data for companies listed on HOSE, HNX and UPCoM. A research data tool, in development.*

</div>

---

## 📌 Executive Summary

**VietFin Analytics** collects the financial statements of companies listed in Vietnam, maps line items to a common schema under the Vietnamese Accounting Standards (VAS), and serves standardised tables and financial ratios through DuckDB (locally) and MotherDuck (cloud). Built upon the **Medallion Data Lakehouse Architecture**, it ingests unstructured and semi-structured financial reporting metrics and serves aggregated financial metrics for the author's economic research on Vietnamese listed firms.

**Status:** in development; not production software. Local database files and generated exports are not tracked in Git (see `.gitignore`); the compact analytics bundle `web/data/vietfin_bundle.json` (~990 KB, under the 1.8 MB budget) is tracked for GitHub Pages.

### Main Features
* **Coverage:** about 820,000 financial statement line items (balance sheets, income statements, cash flow statements) at the author's last full run; this figure is author-reported and cannot be checked from this repository. Test result: **28/28 Pytest tests passed** (`pytest tests/ -v`).
* **Storage:** local Parquet files and DuckDB database files, with optional sync to MotherDuck for cloud queries.
* **Gold layer:** calculation of performance, liquidity and leverage ratios, including Return on Equity (**ROE**), Return on Assets (**ROA**), Debt-to-Equity (**D/E**), Gross Profit Margin, and Net Profit Margin.
* **Agent Skill:** packaged as `vietfin-analytics/SKILL.md` for the Agensi.io marketplace (submission in progress; no certification claim made).
* **Provenance:** each record carries `source_name`, `retrieved_at` and `document_hash`; collection is rate-limited.

---

## 🏗 Medallion Data Architecture

The platform processes data through three distinct architectural layers to guarantee data lineage, quality, and fast analytical performance:

```text
              ┌─────────────────────────────────────────┐
              │     Data Ingestion (APIs/Exchanges)     │
              └────────────────────┬────────────────────┘
                                   │
                                   ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ BRONZE LAYER (Raw Ingestion)                                              │
│ • Unprocessed JSON / Raw Data Lake persistent staging                     │
│ • Immutable audit tracking metadata (source_name, retrieved_at, hash)     │
└─────────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ SILVER LAYER (Modeled & Standardized)                                     │
│ • Normalized schema (`silver_financials`, `company_master`)                │
│ • Deduplicated, type-casted, standardized line-item mappings (VAS)        │
└─────────────────────────────────────┬─────────────────────────────────────┘
                                   │
                                   ▼
┌───────────────────────────────────────────────────────────────────────────┐
│ GOLD LAYER (Analytical Feature Store)                                     │
│ • Curated metrics & financial ratios (`gold_financial_ratios`)             │
│ • Optimized for Machine Learning, Quant Modeling, and Streamlit Dashboard │
└───────────────────────────────────────────────────────────────────────────┘
```

| Layer | Entity | Storage Format | Description |
| --- | --- | --- | --- |
| **Bronze** | `data/bronze/` | Local Parquet / JSON | Immutable staging zone preserving raw source payloads without mutation. |
| **Silver** | `silver_financials`, `company_master` | DuckDB / MotherDuck | Standardized long-format financial line items and canonical ticker metadata. |
| **Gold** | `gold_financial_ratios`, `fact_financials` | Parquet / MotherDuck | Aggregated corporate performance ratios (ROE, ROA, D/E, Profit Margins). |

---

## 📁 Repository Structure

```text
vietfin/
├── config/                  # Declarative configuration files
│   ├── settings.yaml        # System execution and pipeline parameters
│   └── sources.yaml         # Connector configurations and endpoint mappings
├── scripts/                 # CLI pipeline execution scripts
│   ├── 01_build_universe.py                # Constructs canonical company identifiers
│   ├── 02_collect_financial_statements.py  # Ingests & transforms Silver financial data
│   ├── 03_collect_corporate_info.py         # Collects corporate profiles & price history
│   └── 04_build_gold_ratios.py             # Feature engineering pipeline for Gold ratios
├── src/vietfin/             # Core platform library
│   ├── database/            # Database abstraction and DuckDB/MotherDuck client wrappers
│   └── ingestion/           # Data collection abstractions & connector implementations
│       ├── universe.py      # Entity resolution and identifier lifecycle manager
│       └── sources/         # Extensible connector interface pattern
│           ├── base.py      # Abstract Base Collector with RateLimiter and logging
│           └── vnstock_source.py
├── vietfin-analytics/       # Agensi.io Agent Skill package (< 50 MB)
│   ├── SKILL.md             # Primary skill instructions & frontmatter for AI Agents
│   ├── references/          # VAS line item mapping & SQL query templates
│   └── templates/           # Financial analysis prompt templates
├── web/                     # Standalone interactive web portal
│   ├── index.html           # Bilingual (VI/EN) research & analytics portal
│   ├── style.css            # Glassmorphism dark/light theme CSS
│   ├── app.js               # ECharts, Leaflet GIS, & data binding logic
│   └── data/                # vietfin_bundle.json aggregated dataset
├── sql/                     # DDL Schema definitions and analytical SQL queries
│   ├── schema.sql
│   └── company.sql
├── tests/                   # Unit test suite & data contract validations
├── app.py                   # Streamlit web dashboard
├── upload_to_motherduck.py  # Cloud Data Warehouse synchronization script
├── sync_to_motherduck.py    # Backup Cloud synchronization utility
├── .env.example             # Template for environment-level secrets
├── pyproject.toml           # Build system configuration
└── requirements.txt         # Environment dependencies
```

---

## ⚙️ Installation & Environment Setup

### Prerequisites

* **Python:** `3.10` or `3.11`
* **MotherDuck Account:** Cloud DW authentication token (optional for local queries).

### 1. Repository Setup

```bash
# Clone the repository
git clone https://github.com/truong-nhat-duy/vietfin-analytics.git
cd vietfin-analytics/vietfin

# Create and activate virtual environment
python -m venv .venv
# On Windows PowerShell:
.\.venv\Scripts\Activate.ps1
# On Linux/macOS:
# source .venv/bin/activate

# Install dependencies in editable mode
pip install -e ".[dev]"
```

### 2. Environment Variables Configuration

Copy `.env.example` to create a local `.env` configuration file:

```bash
cp .env.example .env
```

Define your MotherDuck authentication key inside `.env`:

```env
MOTHERDUCK_TOKEN=your_motherduck_jwt_token_here
VIETFIN_DUCKDB_PATH=data/vietfin.duckdb
VIETFIN_ENV=development
```

---

## 🚀 Pipeline Execution Workflow

Execute the modular pipeline sequentially:

### Step 1: Construct the Master Company Universe

Pulls the canonical list of listed companies on HOSE, HNX, and UPCOM:

```bash
python scripts/01_build_universe.py --source vnstock --out data/gold
```

### Step 2: Ingest Financial Statements (Silver Layer)

Ingests income statements, balance sheets, and cash flow statements, standardizing them into long-format records:

```bash
python scripts/02_collect_financial_statements.py
```

### Step 3: Collect Corporate Profiles & Price History

Collects company overview, shareholders, officers, ratio time-series, and price history:

```bash
python scripts/03_collect_corporate_info.py
```

### Step 4: Execute Feature Engineering (Gold Layer)

Pivots Silver data and computes corporate financial ratios:

```bash
python scripts/04_build_gold_ratios.py
```

### Step 5: Synchronize Local Lakehouse to MotherDuck Cloud

Uploads local DuckDB tables to the centralized MotherDuck Cloud DW:

```bash
python upload_to_motherduck.py
```

---

## 📊 Analytical Querying Interface

You can execute OLAP queries directly against MotherDuck Cloud DW in Python using DuckDB syntax:

```python
import os
import duckdb
from dotenv import load_dotenv

# Load credentials
load_dotenv()
token = os.getenv("MOTHERDUCK_TOKEN")

# Establish connection to MotherDuck Cloud DW
con = duckdb.connect(f"md:vietfin_db?token={token}")

# Query financial features from the Gold Layer
query = """
    SELECT
        ticker,
        report_period,
        roe_pct,
        roa_pct,
        debt_to_equity,
        gross_margin_pct,
        net_margin_pct
    FROM gold_financial_ratios
    WHERE roe_pct IS NOT NULL
    ORDER BY roe_pct DESC
    LIMIT 10;
"""

df_top_performers = con.execute(query).df()
print(df_top_performers)
```

For local-only analysis without credentials, query the Parquet or DuckDB files instead (`data/gold/financial_ratios.parquet` or `data/vietfin.duckdb`).

---

## 🌐 Streamlit & Web Analytical Dashboard

- **Streamlit Live Dashboard:** [https://vietfin-analytics.streamlit.app](https://vietfin-analytics.streamlit.app)
  - Run locally: `streamlit run app.py`
  - Features: K-Means Clustering, SHAP Profitability Drivers, Isolation Forest Anomaly Detection, Price History Sharpe Ratio, Altman Z-Score, DCF Valuation, and Gemini AI Financial Advisor.

- **Interactive Web Portal:** [https://truong-nhat-duy.github.io/vietfin-analytics/](https://truong-nhat-duy.github.io/vietfin-analytics/)
  - Standalone bilingual (VI/EN) 6-Layer Enterprise Discovery portal: sticky command bar with Ctrl+K palette, market pulse with market-forensics metrics, 65/35 multi-layer Leaflet GIS map (4 basemaps, overlays, color-by-metric, camera presets, fullscreen), paginated Multi-Factor Screener over all 1,505 verified tickers, 1-page PDF tearsheet (5-axis VietFin Snowflake, 6 Pass/Warn/Fail checks, DuPont + Operating Drag, peer radar), two-tier Quant & ML Studio (DCF with margin of safety, Altman Z''-score bank exclusion, real Sharpe/Sortino/drawdown, K-Means + Jacobi PCA 2D with All/Non-Financial toggle, Isolation Forest, TreeSHAP leakage-free ROE model), a DuckDB-Wasm SQL playground with local `.parquet`/`.csv`/`.json` mounting and a deterministic client-side SQL fallback, a zero-secret Gemini AI advisor (Proxy URL or sessionStorage-only BYOK), and Medallion lineage with 16 verified academic references (APA 7th / BibTeX).
  - Data provenance for the portal is a verified export, not a lookup at runtime: `web/data/vietfin_bundle.json` contains 1,505 latest-annual ratio rows, 48 exchange × regime panel rows, 85 classified financial tickers (29 isolated by `ABS(net_interest_margin) > 0`), K-Means (Silhouette 0.2708 all / 0.2710 non-financial), 40 per-ticker TreeSHAP contributions (CV R² = 0.5267, CV MAE = 3.93), Isolation Forest top anomalies, and Sharpe/Sortino/drawdown curves for 1,489 price-covered tickers.

### Verified Web Data Export

`scripts/05_export_web_bundle.py` reads only `data/vietfin_gold.duckdb` (read-only) and rewrites `web/data/vietfin_bundle.json`, preserving all pre-existing top-level keys (`system`, `kpis`, `exchanges_summary`, `top_performers`, `sector_distribution`, `regional_clusters`) and appending an `analytics` object. Key verified behaviours:

- Annual rows only (`ratio_type = 'RATIO_YEAR'`); quarterly TTM rows are excluded so a fiscal year is never double-counted.
- Ratio fields exported as percent (`roe * 100`); `market_cap` in VND is exported as trillion VND and `number_of_shares_mkt_cap` as millions.
- `altman_z` is `null` with an explicit evidence note: `fact_financials` holds no verified VND working-capital / retained-earnings balances for the bundle period (values near −3…22 are YoY % growth rates, and `ebit`/`working_capital` are empty), so Z'' is never estimated from them.
- Financial regime is classified in Python with accent-stripped Unicode (`NFKD` → strip combining marks → `casefold()` → `đ→d`), never with DuckDB regex (`~` is full-string match and `lower()` is ASCII-only).

### Cross-Dataset Econometrics & Causal ML (Phase 2)

`scripts/06_build_cross_dataset_ml.py` builds a non-financial firm-year panel from `fact_ratio_summary` (WINSORIZED 1%–99%, lagged controls 2019–2021 to avoid bad controls), separates the 85 financial tickers (NIM ≠ 0 plus keyword matching), and supports two modes:

```bash
# Generate external CSV templates (crosswalk, VES, Harvard PCI, World Bank WDI) and clean panel
python scripts/06_build_cross_dataset_ml.py --init-templates

# Full PyFixest DiD / event study / triple-diff + EconML CausalForestDML + SHAP pipeline
python scripts/06_build_cross_dataset_ml.py
```

It writes `data/processed/vietfin_nonfin_panel.parquet` and `web/data/vietfin_cross_ml.json`. With no external crosswalk present the script exits cleanly with `status: "awaiting_crosswalk"`, exports four empty CSV templates, and never invents sector labels or treated/control assignments.

---

## 🤖 VietFin Agent Skill Package

VietFin Analytics includes a packaged AI Agent Skill at `vietfin-analytics/SKILL.md` for submission to **Agensi.io** (the marketplace under which skills, data tools and integrations are distributed). This is an internal packaging step; no Agensi.io certification or public listing is claimed until the review process completes.

- **Location:** `vietfin-analytics/SKILL.md` (root of the submission ZIP).
- **Size constraint:** Entire package is strictly **< 50 MB**.
- **Capability:** Enables AI agents to query local Parquet files via DuckDB, analyze VAS financial statements, calculate DuPont ratios, and screen corporate credit risk using MotherDuck or local fallbacks.
- **Contents:** `SKILL.md`, `references/vas_mapping.json`, `references/sql_templates.sql`, and `templates/financial_analysis_prompt.md`.

To install the skill in Claude Code, Cursor, or Codex:

```bash
# Read skill instructions
cat vietfin-analytics/SKILL.md
```

---

## 🗺 Current Milestone: Sprint 2 (Company Universe)

This sprint builds the foundation of the whole platform: the canonical list of Vietnamese public companies (`company_master`) and their ticker/exchange history (`company_identifier_history`), populated through a pluggable connector architecture.

### Sprint 2 Deliverables:

* `src/vietfin/ingestion/sources/base.py` — `BaseCollector` abstract class.
* `src/vietfin/ingestion/sources/vnstock_source.py` — **working** connector pulling the listed-company universe through public, permitted market-data APIs.
* `src/vietfin/ingestion/universe.py` — Orchestrator that deduplicates, assigns **stable `company_id`**, and builds `company_master`.
* `tests/test_ingestion.py` — Unit tests using a fake in-memory collector, ensuring tests do not depend on network access.

### Testing the Sprint

```bash
pytest tests/ -v --cov=src/vietfin
```

---

## 🛡 Ethical Data Policy & Compliance

1. **Auditability & Traceability:** Every ingested record carries lineage tags (`source_name`, `source_url`, `retrieved_at`, and `document_hash`). No collector performs authentication bypass, CAPTCHA solving, or rate-limit evasion.
2. **Polite Request Pacing:** The core `RateLimiter` enforces strict throttling mechanisms to prevent denial-of-service (DoS) conditions on public endpoints.
3. **Strict Compliance:** All data ingestion relies strictly on permitted endpoints and open data channels.
4. **No Credential Harcoding:** All API keys and JWT tokens are loaded via environment variables (`.env`) or Streamlit secrets. Generated local files (`*.duckdb`, logs, caches, scratch scripts) are excluded via `.gitignore`.

---

## 📈 Verified Testing Results

| Test suite | Command | Result |
| --- | --- | --- |
| Ingestion & entity integrity | `pytest tests/test_ingestion.py` | 19/19 passed |
| Financial statements collector | `pytest tests/test_financial_statements.py` | 9/9 passed |
| Full suite | `pytest tests/ -v` | **28/28 passed** |

Tests use fake collectors and monkeypatched backends, so they require no network access or live API credentials.

---

## 📄 License & Attribution

Distributed under the **MIT License**. See `LICENSE` for details.

Developed by **Nhat Duy Truong** (Fulbright MPP & UEH).
GitHub: [https://github.com/truong-nhat-duy](https://github.com/truong-nhat-duy)
