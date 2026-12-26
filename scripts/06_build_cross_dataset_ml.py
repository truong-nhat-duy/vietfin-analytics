"""06_build_cross_dataset_ml.py — Cross-Dataset Econometrics & Causal ML Pipeline.

Integrates:
  1. VietFin Gold Lakehouse (data/vietfin_gold.duckdb):
     - fact_ratio_summary (RATIO_YEAR, quarter=5, 2018-2025)
     - company_master + dim_company (deduplicated metadata & financial-regime filter)
     - fact_daily_prices (annualized Sharpe ratio per ticker-year, Rf = 3%)
  2. Sector Crosswalk & VAT 8% Statutory Assignment (data/external/sector_crosswalk.csv|.parquet)
  3. GSO Vietnam Enterprise Survey (VES) Sector Aggregates (data/external/ves_sector.csv|.parquet)
  4. Harvard Growth Lab Atlas of Economic Complexity PCI/ECI (data/external/harvard_pci.csv|.parquet)
  5. World Bank WDI Macroeconomic Controls (data/external/worldbank_wdi.csv|.parquet)

Outputs:
  - web/data/vietfin_cross_ml.json (consumed by Layer 4 Workspace B in the web portal)
  - data/processed/vietfin_nonfin_panel.parquet (clean non-financial firm-year panel)

Usage:
  1. Generate CSV templates for external datasets:
     ./.venv/Scripts/python.exe scripts/06_build_cross_dataset_ml.py --init-templates
  2. Run full PyFixest DiD + EconML CausalForestDML + SHAP pipeline:
     ./.venv/Scripts/python.exe scripts/06_build_cross_dataset_ml.py
"""

from __future__ import annotations

import argparse
from datetime import datetime
import json
import math
import os
import re
import sys
from typing import Any, Dict, List, Optional, Tuple
import unicodedata

sys.stdout.reconfigure(encoding="utf-8")

import duckdb
import numpy as np
import pandas as pd

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB = os.path.join(ROOT, "data", "vietfin_gold.duckdb")
EXT_DIR = os.path.join(ROOT, "data", "external")
TEMPLATE_DIR = os.path.join(EXT_DIR, "templates")
PROC_DIR = os.path.join(ROOT, "data", "processed")
DEFAULT_OUT = os.path.join(ROOT, "web", "data", "vietfin_cross_ml.json")

RF = 0.03
MIN_ANNUAL_TRADING_DAYS = 120
PRE_YEARS = (2018, 2019, 2020, 2021)
POST_YEARS = (2022, 2023, 2024, 2025)

STATUTORY_DOSAGE = {
    2018: 0.0,
    2019: 0.0,
    2020: 0.0,
    2021: 0.0,
    2022: 11.0 / 12.0,
    2023: 6.0 / 12.0,
    2024: 12.0 / 12.0,
    2025: 6.0 / 12.0,
}

FIN_REGEX = re.compile(
    r"(ngan hang|chung khoan|bao hiem|tai chinh|quan ly quy|cho thue tai chinh"
    r"|\bbank\b|banking|securities|insurance|financial|finance|asset management)"
)


def strip_vi(text: Any) -> str:
    if text is None or (isinstance(text, float) and math.isnan(text)):
        return ""
    norm = unicodedata.normalize("NFKD", str(text))
    ascii_like = "".join(ch for ch in norm if not unicodedata.combining(ch))
    return ascii_like.casefold().replace("đ", "d").strip()


def sanitize_json(obj: Any) -> Any:
    if obj is None:
        return None
    if isinstance(obj, (bool, np.bool_)):
        return bool(obj)
    if isinstance(obj, (int, np.integer)):
        return int(obj)
    if isinstance(obj, (float, np.floating)):
        val = float(obj)
        return None if (math.isnan(val) or math.isinf(val)) else round(val, 6)
    if isinstance(obj, dict):
        return {str(k): sanitize_json(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [sanitize_json(v) for v in obj]
    if pd.isna(obj):
        return None
    return obj


def resolve_optional_table(explicit_path: Optional[str], stem: str) -> Optional[str]:
    candidates = []
    if explicit_path:
        candidates.append(explicit_path)
    for ext in (".parquet", ".csv"):
        candidates.append(os.path.join(EXT_DIR, f"{stem}{ext}"))
    for path in candidates:
        if path and os.path.exists(path):
            return path
    return None


def read_tabular(path: str) -> pd.DataFrame:
    if path.lower().endswith(".parquet"):
        return pd.read_parquet(path)
    return pd.read_csv(path)


def winsorize_series(s: pd.Series, lower: float = 0.01, upper: float = 0.99) -> pd.Series:
    valid = s.dropna()
    if valid.empty:
        return s
    lo, hi = np.percentile(valid, [lower * 100, upper * 100])
    return s.clip(lower=lo, upper=hi)


def load_vietfin_nonfinancial_panel(db_path: str) -> Tuple[pd.DataFrame, Dict[str, Any]]:
    if not os.path.exists(db_path):
        raise FileNotFoundError(f"DuckDB database not found: {db_path}")

    con = duckdb.connect(db_path, read_only=True)

    meta_df = con.execute(
        """
        SELECT cm.ticker,
               COALESCE(NULLIF(any_value(cm.company_name), ''), any_value(dc.company_name), '') AS company_name,
               COALESCE(NULLIF(any_value(cm.exchange), ''), 'UNKNOWN') AS exchange,
               any_value(dc.address) AS address
        FROM company_master cm
        LEFT JOIN dim_company dc ON dc.ticker = cm.ticker
        GROUP BY cm.ticker
        """
    ).df()

    nim_rows = con.execute(
        """
        SELECT DISTINCT ticker
        FROM fact_ratio_summary
        WHERE ratio_type = 'RATIO_YEAR' AND ABS(net_interest_margin) > 0
        """
    ).fetchall()
    nim_tickers = {r[0] for r in nim_rows}
    use_nim_filter = 0 < len(nim_tickers) <= 80

    is_fin_flags = []
    for _, row in meta_df.iterrows():
        t = row["ticker"]
        nm_clean = strip_vi(row["company_name"])
        by_name = bool(FIN_REGEX.search(nm_clean))
        by_nim = (t in nim_tickers) if use_nim_filter else False
        is_fin_flags.append(by_name or by_nim)
    meta_df["is_financial"] = is_fin_flags

    ratios_df = con.execute(
        """
        SELECT ticker,
               TRY_CAST(year AS INTEGER) AS year,
               roe * 100.0 AS roe_pct,
               roa * 100.0 AS roa_pct,
               gross_margin * 100.0 AS gross_margin_pct,
               ebit_margin * 100.0 AS ebit_margin_pct,
               after_tax_profit_margin * 100.0 AS net_margin_pct,
               debt_to_equity,
               asset_turnover,
               current_ratio,
               quick_ratio,
               pe,
               pb,
               ev_to_ebitda,
               dividend_yield * 100.0 AS dividend_yield_pct,
               market_cap / 1e12 AS market_cap_trillion_vnd,
               number_of_shares_mkt_cap / 1e6 AS shares_millions
        FROM fact_ratio_summary
        WHERE ratio_type = 'RATIO_YEAR'
          AND TRY_CAST(year AS INTEGER) BETWEEN 2018 AND 2025
        """
    ).df()

    ratios_df = (
        ratios_df.sort_values(["ticker", "year"])
        .drop_duplicates(subset=["ticker", "year"], keep="last")
        .reset_index(drop=True)
    )

    prices_df = con.execute(
        """
        SELECT ticker,
               EXTRACT(YEAR FROM TRY_CAST(time AS DATE))::INTEGER AS year,
               time,
               close
        FROM fact_daily_prices
        WHERE close IS NOT NULL AND close > 0
          AND EXTRACT(YEAR FROM TRY_CAST(time AS DATE)) BETWEEN 2018 AND 2025
        ORDER BY ticker, time
        """
    ).df()
    con.close()

    sharpe_records = []
    for (t, yr), grp in prices_df.groupby(["ticker", "year"], sort=False):
        closes = grp["close"].to_numpy(dtype=float)
        if len(closes) < MIN_ANNUAL_TRADING_DAYS:
            continue
        rets = np.diff(closes) / closes[:-1]
        rets = rets[np.isfinite(rets)]
        if len(rets) < MIN_ANNUAL_TRADING_DAYS - 1:
            continue
        ann_ret = float(np.mean(rets)) * 252.0
        ann_vol = float(np.std(rets, ddof=1)) * math.sqrt(252.0)
        sharpe = (ann_ret - RF) / ann_vol if ann_vol > 1e-8 else np.nan
        sharpe_records.append(
            {
                "ticker": t,
                "year": int(yr),
                "ann_return_pct": ann_ret * 100.0,
                "ann_vol_pct": ann_vol * 100.0,
                "sharpe_annual": sharpe,
            }
        )
    sharpe_df = pd.DataFrame(sharpe_records)

    panel = ratios_df.merge(meta_df, on="ticker", how="left")
    panel["is_financial"] = panel["is_financial"].fillna(False)
    if not sharpe_df.empty:
        panel = panel.merge(sharpe_df, on=["ticker", "year"], how="left")
    else:
        panel["ann_return_pct"] = np.nan
        panel["ann_vol_pct"] = np.nan
        panel["sharpe_annual"] = np.nan

    n_total_firms = int(panel["ticker"].nunique())
    n_fin_firms = int(panel.loc[panel["is_financial"], "ticker"].nunique())
    nonfin = panel.loc[~panel["is_financial"]].copy().reset_index(drop=True)
    n_nonfin_firms = int(nonfin["ticker"].nunique())

    win_cols = [
        "roe_pct", "roa_pct", "gross_margin_pct", "ebit_margin_pct",
        "net_margin_pct", "debt_to_equity", "asset_turnover",
        "current_ratio", "quick_ratio", "sharpe_annual",
    ]
    for col in win_cols:
        if col in nonfin.columns:
            nonfin[col] = winsorize_series(nonfin[col], 0.01, 0.99)

    nonfin["ln_market_cap"] = np.where(
        nonfin["market_cap_trillion_vnd"] > 0,
        np.log(nonfin["market_cap_trillion_vnd"] * 1e12),
        np.nan,
    )
    nonfin = nonfin.sort_values(["ticker", "year"]).reset_index(drop=True)
    for col, lag_name in [
        ("ln_market_cap", "lag_ln_mc"),
        ("debt_to_equity", "lag_de"),
        ("current_ratio", "lag_cr"),
        ("asset_turnover", "lag_at"),
    ]:
        nonfin[lag_name] = nonfin.groupby("ticker")[col].shift(1)

    nonfin["post"] = (nonfin["year"] >= 2022).astype(int)
    nonfin["statutory_dosage"] = nonfin["year"].map(STATUTORY_DOSAGE).fillna(0.0)

    stats = {
        "total_listed_tickers": n_total_firms,
        "excluded_financial_tickers": n_fin_firms,
        "nim_nonzero_bank_tickers": len(nim_tickers),
        "non_financial_tickers": n_nonfin_firms,
        "non_financial_firm_years": int(len(nonfin)),
        "year_min": int(nonfin["year"].min()),
        "year_max": int(nonfin["year"].max()),
    }
    return nonfin, stats


def export_external_templates(nonfin_panel: pd.DataFrame) -> List[str]:
    os.makedirs(TEMPLATE_DIR, exist_ok=True)
    written = []

    firms = (
        nonfin_panel[["ticker", "company_name", "exchange"]]
        .drop_duplicates(subset=["ticker"])
        .sort_values("ticker")
        .copy()
    )
    firms["vsic2"] = ""
    firms["sector_name"] = ""
    firms["treated_vat8"] = ""
    p_cw = os.path.join(TEMPLATE_DIR, "sector_crosswalk_template.csv")
    firms.to_csv(p_cw, index=False, encoding="utf-8-sig")
    written.append(p_cw)

    ves_cols = pd.DataFrame(
        columns=[
            "vsic2", "year", "ves_firms_count", "ves_mean_revenue_bn_vnd",
            "ves_labor_productivity_mn_vnd", "ves_net_margin_pct",
            "ves_roa_pct", "ves_debt_to_equity",
        ]
    )
    p_ves = os.path.join(TEMPLATE_DIR, "ves_sector_template.csv")
    ves_cols.to_csv(p_ves, index=False, encoding="utf-8-sig")
    written.append(p_ves)

    pci_cols = pd.DataFrame(
        columns=["vsic2", "year", "pci_weighted", "eci_vietnam", "rca_sector", "export_value_usd"]
    )
    p_pci = os.path.join(TEMPLATE_DIR, "harvard_pci_template.csv")
    pci_cols.to_csv(p_pci, index=False, encoding="utf-8-sig")
    written.append(p_pci)

    wb_cols = pd.DataFrame(
        columns=[
            "year", "gdp_growth_pct", "cpi_inflation_pct", "real_interest_rate_pct",
            "private_credit_pct_gdp", "fdi_net_inflows_pct_gdp",
        ]
    )
    p_wb = os.path.join(TEMPLATE_DIR, "worldbank_wdi_template.csv")
    wb_cols.to_csv(p_wb, index=False, encoding="utf-8-sig")
    written.append(p_wb)

    return written


def _extract_pyfixest_term(tidy_df: pd.DataFrame, term_name: str) -> Optional[Dict[str, Any]]:
    if tidy_df is None or tidy_df.empty:
        return None
    if term_name in tidy_df.index:
        row = tidy_df.loc[term_name]
    else:
        matches = [idx for idx in tidy_df.index if term_name in str(idx)]
        if not matches:
            return None
        row = tidy_df.loc[matches[0]]

    def pick(candidates: Tuple[str, ...]) -> Optional[float]:
        for c in candidates:
            if c in row.index and pd.notna(row[c]):
                return float(row[c])
        return None

    return {
        "term": term_name,
        "estimate": pick(("Estimate", "estimate", "coef")),
        "std_error": pick(("Std. Error", "std_error", "se")),
        "t_stat": pick(("t value", "t_stat", "t")),
        "p_value": pick(("Pr(>|t|)", "p_value", "pvalue")),
        "ci_low": pick(("2.5%", "ci_low", "conf_low")),
        "ci_high": pick(("97.5%", "ci_high", "conf_high")),
    }


def run_pyfixest_suite(df: pd.DataFrame, has_pci: bool) -> Dict[str, Any]:
    try:
        import pyfixest as pf
    except ImportError as exc:
        return {
            "status": "missing_dependency",
            "error": f"pyfixest not installed ({exc}). Install via: pip install pyfixest",
        }

    outcomes = [
        ("net_margin_pct", "Net Profit Margin (%)"),
        ("roe_pct", "Return on Equity — ROE (%)"),
        ("roa_pct", "Return on Assets — ROA (%)"),
        ("gross_margin_pct", "Gross Profit Margin (%)"),
        ("asset_turnover", "Asset Turnover (x)"),
        ("sharpe_annual", "Annualized Equity Sharpe Ratio"),
    ]

    df = df.copy()
    df["did_term"] = df["treated_vat8"] * df["post"]
    df["dosage_did"] = df["treated_vat8"] * df["statutory_dosage"]

    baseline_did, dosage_did, placebo_tests = [], [], []
    event_studies = {}

    for y_col, y_label in outcomes:
        sub = df.dropna(subset=[y_col, "treated_vat8", "lag_ln_mc", "lag_de", "lag_cr", "vsic2"]).copy()
        if len(sub) < 100 or sub["treated_vat8"].nunique() < 2:
            continue

        fml_base = f"{y_col} ~ did_term + lag_ln_mc + lag_de + lag_cr | ticker + year"
        fit_base = pf.feols(fml_base, data=sub, vcov={"CRV1": "vsic2"})
        coef_base = _extract_pyfixest_term(fit_base.tidy(), "did_term")
        if coef_base:
            coef_base.update({
                "outcome": y_col, "label": y_label,
                "n_obs": int(fit_base._N),
                "n_firms": int(sub["ticker"].nunique()),
                "n_clusters": int(sub["vsic2"].nunique()),
                "r2": float(fit_base._r2),
            })
            baseline_did.append(coef_base)

        fml_dos = f"{y_col} ~ dosage_did + lag_ln_mc + lag_de + lag_cr | ticker + year"
        fit_dos = pf.feols(fml_dos, data=sub, vcov={"CRV1": "vsic2"})
        coef_dos = _extract_pyfixest_term(fit_dos.tidy(), "dosage_did")
        if coef_dos:
            coef_dos.update({"outcome": y_col, "label": y_label, "n_obs": int(fit_dos._N)})
            dosage_did.append(coef_dos)

        fml_es = f"{y_col} ~ i(year, treated_vat8, ref=2021) + lag_ln_mc + lag_de + lag_cr | ticker + year"
        fit_es = pf.feols(fml_es, data=sub, vcov={"CRV1": "vsic2"})
        tidy_es = fit_es.tidy()
        es_points = []
        for yr in sorted(sub["year"].unique()):
            if yr == 2021:
                es_points.append({
                    "year": int(yr), "estimate": 0.0, "std_error": 0.0,
                    "p_value": None, "ci_low": 0.0, "ci_high": 0.0, "is_reference": True,
                })
                continue
            matched_idx = [idx for idx in tidy_es.index if f"{yr}" in str(idx) and "treated_vat8" in str(idx)]
            if matched_idx:
                pt = _extract_pyfixest_term(tidy_es, matched_idx[0])
                if pt:
                    pt["year"] = int(yr)
                    pt["is_reference"] = False
                    es_points.append(pt)
        event_studies[y_col] = {
            "label": y_label, "reference_year": 2021, "n_obs": int(fit_es._N), "series": es_points,
        }

        pre_sub = sub[sub["year"] <= 2021].copy()
        if len(pre_sub) >= 60 and pre_sub["year"].nunique() >= 3:
            pre_sub["placebo_did"] = pre_sub["treated_vat8"] * (pre_sub["year"] >= 2020).astype(int)
            fit_pl = pf.feols(
                f"{y_col} ~ placebo_did + lag_ln_mc + lag_de + lag_cr | ticker + year",
                data=pre_sub, vcov={"CRV1": "vsic2"},
            )
            coef_pl = _extract_pyfixest_term(fit_pl.tidy(), "placebo_did")
            if coef_pl:
                coef_pl.update({"outcome": y_col, "label": y_label, "n_obs": int(fit_pl._N)})
                placebo_tests.append(coef_pl)

    triple_diff = []
    if has_pci and "pci_2019" in df.columns:
        for y_col, y_label in outcomes[:4]:
            sub_ddd = df.dropna(subset=[y_col, "treated_vat8", "pci_2019", "lag_ln_mc", "lag_de", "lag_cr", "vsic2"]).copy()
            if len(sub_ddd) < 100 or sub_ddd["pci_2019"].nunique() < 3:
                continue
            sub_ddd["ddd_term"] = sub_ddd["treated_vat8"] * sub_ddd["post"] * sub_ddd["pci_2019"]
            sub_ddd["pci_post"] = sub_ddd["pci_2019"] * sub_ddd["post"]
            fml_ddd = f"{y_col} ~ did_term + pci_post + ddd_term + lag_ln_mc + lag_de + lag_cr | ticker + year"
            fit_ddd = pf.feols(fml_ddd, data=sub_ddd, vcov={"CRV1": "vsic2"})
            tidy_ddd = fit_ddd.tidy()
            ddd_coef = _extract_pyfixest_term(tidy_ddd, "ddd_term")
            did_coef = _extract_pyfixest_term(tidy_ddd, "did_term")
            if ddd_coef:
                ddd_coef.update({
                    "outcome": y_col, "label": y_label,
                    "base_did_estimate": did_coef["estimate"] if did_coef else None,
                    "n_obs": int(fit_ddd._N),
                })
                triple_diff.append(ddd_coef)

    return {
        "status": "verified",
        "baseline_did": baseline_did,
        "dosage_did": dosage_did,
        "event_studies": event_studies,
        "triple_diff_pci": triple_diff,
        "placebo_pre_trend": placebo_tests,
    }


def run_econml_cate_shap(df: pd.DataFrame, has_pci: bool, has_ves: bool) -> Dict[str, Any]:
    try:
        from econml.dml import CausalForestDML
        from sklearn.ensemble import GradientBoostingClassifier, GradientBoostingRegressor
        from sklearn.impute import SimpleImputer
    except ImportError as exc:
        return {
            "status": "missing_dependency",
            "error": f"econml/scikit-learn not installed ({exc}). Install via: pip install econml shap",
        }

    outcome_candidates = ["net_margin_pct", "roe_pct", "roa_pct", "gross_margin_pct"]
    pre_cov_cols = [
        "roe_pct", "roa_pct", "gross_margin_pct", "debt_to_equity",
        "asset_turnover", "current_ratio", "ln_market_cap",
    ]
    if has_pci and "pci_2019" in df.columns:
        pre_cov_cols.append("pci_2019")
    if has_ves and "ves_productivity_gap" in df.columns:
        pre_cov_cols.append("ves_productivity_gap")

    pre_df = df[df["year"].isin(PRE_YEARS)]
    post_df = df[df["year"].isin(POST_YEARS)]

    pre_baseline = (
        df[df["year"].isin((2019, 2020, 2021))]
        .groupby("ticker", as_index=False)[pre_cov_cols]
        .mean()
    )
    firm_meta = (
        df[["ticker", "company_name", "exchange", "vsic2", "sector_name", "treated_vat8"]]
        .dropna(subset=["treated_vat8"])
        .drop_duplicates(subset=["ticker"])
    )

    pre_y = pre_df.groupby("ticker", as_index=False)[outcome_candidates].mean()
    post_y = post_df.groupby("ticker", as_index=False)[outcome_candidates].mean()

    merged = (
        firm_meta.merge(pre_baseline, on="ticker", how="inner")
        .merge(pre_y, on="ticker", suffixes=("_pre_x", "_pre_y"))
        .merge(post_y, on="ticker", suffixes=("", "_post_y"))
    )

    cov_map = {}
    for c in pre_cov_cols:
        if c in merged.columns:
            cov_map[c] = c
        elif f"{c}_pre_x" in merged.columns:
            cov_map[c] = f"{c}_pre_x"

    X_raw = merged[[cov_map[c] for c in pre_cov_cols]].copy()
    X_raw.columns = [f"pre_{c}" for c in pre_cov_cols]
    feature_names = list(X_raw.columns)

    imp = SimpleImputer(strategy="median")
    X_mat = imp.fit_transform(X_raw)
    T_vec = merged["treated_vat8"].astype(int).to_numpy()

    if len(merged) < 80 or len(np.unique(T_vec)) < 2:
        return {
            "status": "insufficient_sample",
            "reason": f"Need >=80 balanced pre/post firms across treated & control; got {len(merged)}.",
        }

    results_by_outcome = {}
    for y_col in outcome_candidates:
        pre_col = f"{y_col}_pre_y" if f"{y_col}_pre_y" in merged.columns else y_col
        post_col = f"{y_col}_post_y" if f"{y_col}_post_y" in merged.columns else y_col
        if pre_col not in merged.columns or post_col not in merged.columns:
            continue

        delta_y = (merged[post_col] - merged[pre_col]).to_numpy(dtype=float)
        valid = np.isfinite(delta_y)
        if valid.sum() < 80 or len(np.unique(T_vec[valid])) < 2:
            continue

        Xv, Tv, Yv = X_mat[valid], T_vec[valid], delta_y[valid]
        firms_v = merged.loc[valid].reset_index(drop=True)

        est = CausalForestDML(
            model_y=GradientBoostingRegressor(n_estimators=150, max_depth=3, random_state=42),
            model_t=GradientBoostingClassifier(n_estimators=150, max_depth=3, random_state=42),
            discrete_treatment=True, n_estimators=200, min_samples_leaf=15,
            cv=5, honest=True, random_state=42,
        )
        est.fit(Yv, Tv, X=Xv, W=Xv)

        cate = est.effect(Xv).ravel()
        ci_low, ci_high = est.effect_interval(Xv, alpha=0.05)
        ci_low, ci_high = ci_low.ravel(), ci_high.ravel()
        ate_val = float(est.ate(Xv))

        q_labels = pd.qcut(cate, q=4, labels=["Q1 (Lowest)", "Q2", "Q3", "Q4 (Highest)"], duplicates="drop")
        quartile_summary = []
        for q_name in q_labels.categories:
            mask = (q_labels == q_name).to_numpy()
            if mask.sum() == 0:
                continue
            quartile_summary.append({
                "quartile": str(q_name),
                "n_firms": int(mask.sum()),
                "mean_cate": float(np.mean(cate[mask])),
                "median_cate": float(np.median(cate[mask])),
                "mean_pre_de": float(np.nanmean(firms_v.loc[mask, cov_map["debt_to_equity"]])),
                "mean_pre_cr": float(np.nanmean(firms_v.loc[mask, cov_map["current_ratio"]])),
                "mean_pre_pci": float(np.nanmean(firms_v.loc[mask, cov_map["pci_2019"]])) if "pci_2019" in cov_map else None,
            })

        shap_global = {}
        shap_method = "econml_shap_values"
        try:
            sv_raw = est.shap_values(Xv)
            if isinstance(sv_raw, dict):
                y_key = next(iter(sv_raw.keys()))
                t_key = next(iter(sv_raw[y_key].keys()))
                exp_obj = sv_raw[y_key][t_key]
                sv_arr = np.asarray(getattr(exp_obj, "values", exp_obj), dtype=float)
            else:
                sv_arr = np.asarray(getattr(sv_raw, "values", sv_raw), dtype=float)
            if sv_arr.ndim == 3:
                sv_arr = sv_arr[:, :, 0]
            mean_abs = np.mean(np.abs(sv_arr), axis=0)
            shap_global = {feature_names[j]: float(mean_abs[j]) for j in np.argsort(-mean_abs)}
        except Exception:
            import shap
            shap_method = "surrogate_tree_shap"
            surr = GradientBoostingRegressor(n_estimators=150, max_depth=3, random_state=42).fit(Xv, cate)
            sv_arr = np.asarray(shap.TreeExplainer(surr).shap_values(Xv), dtype=float)
            mean_abs = np.mean(np.abs(sv_arr), axis=0)
            shap_global = {feature_names[j]: float(mean_abs[j]) for j in np.argsort(-mean_abs)}

        firms_v["cate"] = cate
        firms_v["cate_ci_low"] = ci_low
        firms_v["cate_ci_high"] = ci_high
        top15 = firms_v.sort_values("cate", ascending=False).head(15)
        bot15 = firms_v.sort_values("cate", ascending=True).head(15)

        def pack_firms(sub_f: pd.DataFrame) -> List[Dict[str, Any]]:
            return [
                {
                    "ticker": r["ticker"], "company_name": r["company_name"],
                    "exchange": r["exchange"], "vsic2": str(r["vsic2"]),
                    "treated_vat8": int(r["treated_vat8"]),
                    "cate": float(r["cate"]), "ci_low": float(r["cate_ci_low"]), "ci_high": float(r["cate_ci_high"]),
                }
                for _, r in sub_f.iterrows()
            ]

        results_by_outcome[y_col] = {
            "n_firms": int(valid.sum()), "ate": ate_val,
            "cate_mean": float(np.mean(cate)), "cate_std": float(np.std(cate)),
            "cate_p10": float(np.percentile(cate, 10)), "cate_p50": float(np.percentile(cate, 50)), "cate_p90": float(np.percentile(cate, 90)),
            "quartiles": quartile_summary,
            "shap_method": shap_method, "shap_global_importance": shap_global,
            "top15_beneficiaries": pack_firms(top15), "bottom15_firms": pack_firms(bot15),
        }

    return {
        "status": "verified",
        "estimator": "CausalForestDML (5-fold cross-fitting, honest trees)",
        "covariates": feature_names,
        "outcomes": results_by_outcome,
    }


def build_cross_benchmarks(
    df: pd.DataFrame,
    ves_df: Optional[pd.DataFrame],
    pci_df: Optional[pd.DataFrame],
    wb_df: Optional[pd.DataFrame],
) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ves_comparison": None, "harvard_pci_summary": None, "worldbank_macro": None}

    if ves_df is not None and not ves_df.empty and "vsic2" in df.columns:
        df["vsic2"] = df["vsic2"].astype(str).str.strip()
        ves_df = ves_df.copy()
        ves_df["vsic2"] = ves_df["vsic2"].astype(str).str.strip()
        ves_df["year"] = ves_df["year"].astype(int)

        listed_sec = (
            df.groupby(["vsic2", "year"], as_index=False)
            .agg(
                listed_firms=("ticker", "nunique"),
                listed_median_roe_pct=("roe_pct", "median"),
                listed_median_roa_pct=("roa_pct", "median"),
                listed_median_net_margin_pct=("net_margin_pct", "median"),
                listed_median_de=("debt_to_equity", "median"),
            )
        )
        comp = listed_sec.merge(ves_df, on=["vsic2", "year"], how="inner")
        if not comp.empty and "ves_net_margin_pct" in comp.columns:
            comp["listed_minus_ves_net_margin_pp"] = comp["listed_median_net_margin_pct"] - comp["ves_net_margin_pct"]
        out["ves_comparison"] = {"n_sector_years": int(len(comp)), "records": comp.head(120).to_dict(orient="records")}

    if pci_df is not None and not pci_df.empty:
        pci_df = pci_df.copy()
        pci_df["vsic2"] = pci_df["vsic2"].astype(str).str.strip()
        pci_df["year"] = pci_df["year"].astype(int)
        out["harvard_pci_summary"] = {
            "n_sector_years": int(len(pci_df)),
            "records": pci_df.sort_values(["year", "vsic2"]).head(120).to_dict(orient="records"),
        }

    if wb_df is not None and not wb_df.empty:
        wb_df = wb_df.copy()
        wb_df["year"] = wb_df["year"].astype(int)
        out["worldbank_macro"] = wb_df.sort_values("year").to_dict(orient="records")

    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Build cross-dataset DiD & Causal ML JSON bundle for VietFin.")
    parser.add_argument("--db", default=DEFAULT_DB)
    parser.add_argument("--crosswalk", default=None)
    parser.add_argument("--ves", default=None)
    parser.add_argument("--harvard", default=None)
    parser.add_argument("--worldbank", default=None)
    parser.add_argument("--out", default=DEFAULT_OUT)
    parser.add_argument("--init-templates", action="store_true")
    args = parser.parse_args()

    nonfin_panel, panel_stats = load_vietfin_nonfinancial_panel(args.db)

    os.makedirs(PROC_DIR, exist_ok=True)
    parquet_out = os.path.join(PROC_DIR, "vietfin_nonfin_panel.parquet")
    nonfin_panel.to_parquet(parquet_out, index=False)

    if args.init_templates:
        tpl_paths = export_external_templates(nonfin_panel)
        print("Exported external dataset templates:")
        for p in tpl_paths:
            print("  -", p)
        print(f"Saved non-financial firm-year panel: {parquet_out} ({len(nonfin_panel)} rows)")
        return

    cw_path = resolve_optional_table(args.crosswalk, "sector_crosswalk")
    ves_path = resolve_optional_table(args.ves, "ves_sector")
    pci_path = resolve_optional_table(args.harvard, "harvard_pci")
    wb_path = resolve_optional_table(args.worldbank, "worldbank_wdi")

    ves_df = read_tabular(ves_path) if ves_path else None
    pci_df = read_tabular(pci_path) if pci_path else None
    wb_df = read_tabular(wb_path) if wb_path else None

    if not cw_path:
        tpl_paths = export_external_templates(nonfin_panel)
        payload = sanitize_json({
            "meta": {
                "generated_at": datetime.now().strftime("%Y-%m-%d"),
                "status": "awaiting_crosswalk",
                "source_db": "data/vietfin_gold.duckdb",
                "panel_stats": panel_stats,
                "external_sources": {
                    "sector_crosswalk": None, "gso_ves": ves_path,
                    "harvard_atlas_pci": pci_path, "worldbank_wdi": wb_path,
                },
                "note": (
                    "company_master.sector is NULL in vietfin_gold.duckdb. Populate "
                    "data/external/sector_crosswalk.csv (ticker, vsic2, treated_vat8) from "
                    "the generated templates and re-run 06_build_cross_dataset_ml.py to "
                    "unlock PyFixest DiD and EconML CausalForestDML estimates."
                ),
                "templates_generated": [os.path.relpath(p, ROOT) for p in tpl_paths],
            },
            "pyfixest_did": None,
            "econml_causal_forest": None,
            "cross_benchmarks": build_cross_benchmarks(nonfin_panel, ves_df, pci_df, wb_df),
        })
    else:
        cw_df = read_tabular(cw_path)
        required_cw = {"ticker", "vsic2", "treated_vat8"}
        missing_cw = required_cw - set(cw_df.columns)
        if missing_cw:
            raise ValueError(f"Crosswalk file {cw_path} missing required columns: {sorted(missing_cw)}")

        cw_clean = (
            cw_df[["ticker", "vsic2", "treated_vat8"] + ([c for c in ("sector_name",) if c in cw_df.columns])]
            .dropna(subset=["ticker", "vsic2", "treated_vat8"])
            .drop_duplicates(subset=["ticker"])
            .copy()
        )
        cw_clean["vsic2"] = cw_clean["vsic2"].astype(str).str.strip()
        cw_clean["treated_vat8"] = cw_clean["treated_vat8"].astype(int)
        if "sector_name" not in cw_clean.columns:
            cw_clean["sector_name"] = "VSIC-" + cw_clean["vsic2"]

        panel = nonfin_panel.merge(cw_clean, on="ticker", how="inner")

        has_pci = False
        if pci_df is not None and {"vsic2", "year", "pci_weighted"}.issubset(pci_df.columns):
            pci_tmp = pci_df.copy()
            pci_tmp["vsic2"] = pci_tmp["vsic2"].astype(str).str.strip()
            pci_2019 = (
                pci_tmp[pci_tmp["year"].astype(int) == 2019][["vsic2", "pci_weighted"]]
                .drop_duplicates(subset=["vsic2"])
                .rename(columns={"pci_weighted": "pci_2019"})
            )
            if not pci_2019.empty:
                panel = panel.merge(pci_2019, on="vsic2", how="left")
                has_pci = panel["pci_2019"].notna().sum() >= 30

        has_ves = False
        if ves_df is not None and {"vsic2", "year", "ves_roa_pct"}.issubset(ves_df.columns):
            ves_tmp = ves_df.copy()
            ves_tmp["vsic2"] = ves_tmp["vsic2"].astype(str).str.strip()
            ves_tmp["year"] = ves_tmp["year"].astype(int)
            panel = panel.merge(
                ves_tmp[["vsic2", "year", "ves_roa_pct"]].drop_duplicates(subset=["vsic2", "year"]),
                on=["vsic2", "year"], how="left",
            )
            panel["ves_productivity_gap"] = panel["roa_pct"] - panel["ves_roa_pct"]
            has_ves = panel["ves_productivity_gap"].notna().sum() >= 30

        did_out = run_pyfixest_suite(panel, has_pci=has_pci)
        cate_out = run_econml_cate_shap(panel, has_pci=has_pci, has_ves=has_ves)
        bench_out = build_cross_benchmarks(panel, ves_df, pci_df, wb_df)

        payload = sanitize_json({
            "meta": {
                "generated_at": datetime.now().strftime("%Y-%m-%d"),
                "status": "verified",
                "source_db": "data/vietfin_gold.duckdb",
                "panel_stats": {
                    **panel_stats,
                    "matched_crosswalk_tickers": int(panel["ticker"].nunique()),
                    "matched_firm_years": int(len(panel)),
                    "treated_tickers": int(panel.loc[panel["treated_vat8"] == 1, "ticker"].nunique()),
                    "control_tickers": int(panel.loc[panel["treated_vat8"] == 0, "ticker"].nunique()),
                },
                "external_sources": {
                    "sector_crosswalk": os.path.relpath(cw_path, ROOT),
                    "gso_ves": os.path.relpath(ves_path, ROOT) if ves_path else None,
                    "harvard_atlas_pci": os.path.relpath(pci_path, ROOT) if pci_path else None,
                    "worldbank_wdi": os.path.relpath(wb_path, ROOT) if wb_path else None,
                },
            },
            "pyfixest_did": did_out,
            "econml_causal_forest": cate_out,
            "cross_benchmarks": bench_out,
        })

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    tmp_path = args.out + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, args.out)

    size_kb = os.path.getsize(args.out) / 1024.0
    print(f"Wrote {args.out} ({size_kb:.1f} KB) | status={payload['meta']['status']}")
    print(f"Panel stats: {payload['meta']['panel_stats']}")


if __name__ == "__main__":
    main()
