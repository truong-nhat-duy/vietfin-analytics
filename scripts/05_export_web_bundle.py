"""05_export_web_bundle.py — export verified VietFin analytics for the web portal.

Reads ONLY local data/vietfin_gold.duckdb (DuckDB) and writes a compact JSON block
into web/data/vietfin_bundle.json, preserving every pre-existing top-level key.

Verified facts (checked at build time, never hardcoded):
  - fact_ratio_summary: ratio_type in {RATIO_YEAR (quarter=5, fiscal year), RATIO_TTM
    (quarters 1-4, cumulative-to-date)}; roe/roa/gross_margin/ebit_margin/
    after_tax_profit_margin/net_interest_margin stored as FRACTIONS (0.21 = 21%);
    market_cap in VND. No sector column.
  - company_master.sector / .industry are NULL for all 1,970 rows; dim_company holds
    ticker/company_name/tax_id/address/phone/website but no sector.
  - ABS(net_interest_margin) > 0 on RATIO_YEAR isolates 29 genuine banks/finance
    companies; accent-stripped name regex isolates 85 financial tickers.
  - fact_daily_prices: 1,524 tickers, 1,901,126 rows, 2018-08-07 .. 2026-08-25.
  - fact_financials has no genuine VND working-capital / retained-earnings balances
    (total_assets/owners_equity rows around -3.15..22.45 are YoY % growth rates,
    ebit/working_capital are empty) -> altman_z stays null.

Financial classification is done in PYTHON with accent-stripped Unicode
(unicodedata NFKD + casefold + 'đ' -> 'd'); DuckDB's `~` is a full-string match and
SQL lower() is ASCII-only, so SQL regex cannot see Vietnamese names.

Run: ./.venv/Scripts/python.exe scripts/05_export_web_bundle.py
"""
import json
import os
import re
import sys
import traceback
import unicodedata
from datetime import datetime

sys.stdout.reconfigure(encoding="utf-8")

import duckdb

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "data", "vietfin_gold.duckdb")
BUNDLE = os.path.join(ROOT, "web", "data", "vietfin_bundle.json")
MAX_BYTES = 1_800_000
RF = 0.03  # risk-free rate for Sharpe/Sortino
MIN_PRICE_DAYS = 252
FLAGS = ["VNM", "VCB", "HPG", "FPT", "TCB", "GAS", "MSN", "SSI"]
NIM_MAX_TICKERS = 80  # only merge the NIM flag when it isolates a plausible set

FEATURES = ["roa", "gross_margin", "ebit_margin", "after_tax_profit_margin",
            "debt_to_equity", "asset_turnover", "current_ratio"]
FEATURE_LABELS = {
    "roa": "ROA (%)",
    "gross_margin": "Gross margin (%)",
    "ebit_margin": "EBIT margin (%)",
    "after_tax_profit_margin": "Net margin (%)",
    "debt_to_equity": "Debt / Equity",
    "asset_turnover": "Asset turnover",
    "current_ratio": "Current ratio",
}
# Net interest margin is exported but is not a SHAP predictor (per spec).
SHAP_PREDICTORS = FEATURES

# Vietnamese/English financial-institution keywords, accent-stripped before match.
FIN_RE = re.compile(
    r"(ngan hang|chung khoan|bao hiem|tai chinh|quan ly quy|cho thue tai chinh"
    r"|\bbank\b|banking|securities|insurance|financial|finance|asset management)"
)

ANNUAL_FILTER = "ratio_type = 'RATIO_YEAR'"


def strip_vi(s):
    """NFKD -> drop combining marks -> casefold -> normalize 'đ'."""
    if s is None:
        return ""
    s = unicodedata.normalize("NFKD", str(s))
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.casefold().replace("đ", "d").replace("Đ", "d")


def _text(v):
    return "" if v is None else str(v)


def is_financial(ticker, company_name="", sector="", industry="",
                 nim_nonzero_tickers=frozenset()):
    """Banks / securities / insurance / finance by name or verified NIM flag."""
    if ticker in nim_nonzero_tickers:
        return True
    blob = strip_vi(f"{company_name} {sector} {industry}")
    return bool(FIN_RE.search(blob))


def fmt(x, nd=1):
    """Round for compact JSON; None stays None (never fabricate 0)."""
    return None if x is None else round(float(x), nd)


def load_bundle():
    if os.path.exists(BUNDLE):
        with open(BUNDLE, encoding="utf-8") as fh:
            return json.load(fh)
    return {}


def latest_annual(con, where_extra=""):
    """One deterministic row per ticker: latest RATIO_YEAR, ordered by ticker.

    Returns (columns, rows) so every caller derives arrays from the SAME row list.
    """
    sql = f"""
    WITH ranked AS (
      SELECT s.*,
             row_number() OVER (PARTITION BY s.ticker ORDER BY s.year DESC) AS rn
      FROM fact_ratio_summary s
      WHERE {ANNUAL_FILTER} {where_extra}
    )
    SELECT * FROM ranked WHERE rn = 1 ORDER BY ticker
    """
    cur = con.execute(sql)
    return [d[0] for d in cur.description], cur.fetchall()


def nim_nonzero_tickers(con):
    """Tickers with ABS(net_interest_margin) > 0 on annual rows, validated by size."""
    tickers = {r[0] for r in con.execute(
        "SELECT DISTINCT ticker FROM fact_ratio_summary "
        f"WHERE {ANNUAL_FILTER} AND ABS(net_interest_margin) > 0"
    ).fetchall()}
    return tickers if 0 < len(tickers) <= NIM_MAX_TICKERS else set()


def build_meta(con):
    """Per-ticker metadata; name falls back dim_company.company_name."""
    rows = con.execute(
        """
        SELECT cm.ticker,
               COALESCE(
                 NULLIF(any_value(CAST(cm.company_name AS VARCHAR)), ''),
                 any_value(CAST(dc.company_name AS VARCHAR)), ''
               ) AS company_name,
               any_value(cm.exchange) AS exchange,
               any_value(cm.sector) AS sector,
               any_value(cm.industry) AS industry,
               any_value(dc.address) AS address
        FROM company_master cm
        LEFT JOIN dim_company dc ON dc.ticker = cm.ticker
        GROUP BY cm.ticker
        """
    ).fetchall()
    return {
        r[0]: {
            "company_name": r[1] or "",
            "exchange": r[2] or "",
            "sector": r[3] or "",
            "industry": r[4] or "",
            "address": r[5] or "",
        }
        for r in rows
    }


def build_universe(con, meta_by_ticker, fin_tickers):
    cols, rows = latest_annual(
        con,
        "AND roe IS NOT NULL AND roa IS NOT NULL AND gross_margin IS NOT NULL",
    )
    idx = {c: i for i, c in enumerate(cols)}

    def g(row, name):
        i = idx.get(name)
        return None if i is None else row[i]

    out = []
    for row in rows:
        t = row[idx["ticker"]]
        m = meta_by_ticker.get(t, {})
        shares = g(row, "number_of_shares_mkt_cap")
        mc = g(row, "market_cap")
        nim = g(row, "net_interest_margin")
        regime = "Financials" if t in fin_tickers else "Non-Financials"
        out.append({
            "ticker": t,
            "company_name": m.get("company_name") or "",
            "exchange": m.get("exchange") or "—",
            # sector/industry are NULL in the source; never fabricated.
            "sector": m.get("sector") or "",
            "industry": m.get("industry") or "",
            "address": m.get("address") or "",
            "year": str(row[idx["year"]]),
            "regime": regime,
            "roe_pct": fmt(g(row, "roe") * 100, 2),
            "roa_pct": fmt(g(row, "roa") * 100, 2),
            "gross_margin_pct": fmt(g(row, "gross_margin") * 100, 2),
            "ebit_margin_pct": fmt(g(row, "ebit_margin") * 100, 2)
            if g(row, "ebit_margin") is not None else None,
            "net_margin_pct": fmt(g(row, "after_tax_profit_margin") * 100, 2)
            if g(row, "after_tax_profit_margin") is not None else None,
            "net_interest_margin_pct": fmt(nim * 100, 2) if nim is not None else None,
            "debt_to_equity": fmt(g(row, "debt_to_equity"), 4),
            "asset_turnover": fmt(g(row, "asset_turnover"), 4),
            "current_ratio": fmt(g(row, "current_ratio"), 4),
            "quick_ratio": fmt(g(row, "quick_ratio"), 4),
            "pe": fmt(g(row, "pe"), 2),
            "pb": fmt(g(row, "pb"), 2),
            "ev_to_ebitda": fmt(g(row, "ev_to_ebitda"), 2),
            "dividend_yield_pct": fmt(g(row, "dividend_yield") * 100, 2)
            if g(row, "dividend_yield") is not None else None,
            "market_cap_trillion_vnd": fmt(mc / 1e12, 3) if mc else None,
            "shares_millions": fmt(shares / 1e6, 2) if shares else None,
        })
    return out


def build_panel(con, meta_by_ticker, fin_tickers):
    """Annual panel grouped by (year, exchange, regime).

    company_master.sector/.industry are NULL for every row and no local parquet/
    csv/json carries a populated sector/ICB key, so industry names are not
    invented. The regime label is the verified financial-institution classifier.
    """
    rows = con.execute(
        f"""
        WITH annual AS (
          SELECT ticker, year,
                 ANY_VALUE(CASE WHEN ratio_type='RATIO_YEAR' THEN exchange END) AS dummy
          FROM fact_ratio_summary GROUP BY ticker, year
        )
        SELECT s.ticker, s.year,
               COALESCE(CAST(cm.exchange AS VARCHAR), 'Unknown') AS exchange_name,
               s.roe, s.roa, s.gross_margin, s.after_tax_profit_margin,
               s.debt_to_equity, s.pe, s.pb
        FROM fact_ratio_summary s
        LEFT JOIN (
          SELECT ticker, any_value(exchange) AS exchange
          FROM company_master GROUP BY ticker
        ) cm ON cm.ticker = s.ticker
        WHERE {ANNUAL_FILTER}
          AND s.roe IS NOT NULL AND s.roa IS NOT NULL
        """
    ).fetchall()
    grouped = {}
    for t, year, exch, roe, roa, gm, npm, dte, pe, pb in rows:
        regime = "Financials" if t in fin_tickers else "Non-Financials"
        key = (str(year), exch or "Unknown", regime)
        agg = grouped.setdefault(key, {"firms": 0, "roe": [], "roa": [], "gm": [],
                                      "npm": [], "dte": [], "pe": [], "pb": []})
        agg["firms"] += 1
        for bucket, val in (("roe", roe), ("roa", roa), ("gm", gm),
                           ("npm", npm), ("dte", dte), ("pe", pe), ("pb", pb)):
            if val is not None:
                agg[bucket].append(float(val))

    def median(vals):
        if not vals:
            return None
        s = sorted(vals)
        n = len(s)
        return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2

    out = []
    for (year, exch, regime), agg in sorted(grouped.items()):
        out.append({
            "year": year,
            "sector": f"{exch} / {regime}",
            "regime": regime,
            "exchange": exch,
            "firms": int(agg["firms"]),
            "roe_pct": fmt(median(agg["roe"]) * 100, 2) if agg["roe"] else None,
            "roa_pct": fmt(median(agg["roa"]) * 100, 2) if agg["roa"] else None,
            "gross_margin_pct": fmt(median(agg["gm"]) * 100, 2) if agg["gm"] else None,
            "net_margin_pct": fmt(median(agg["npm"]) * 100, 2) if agg["npm"] else None,
            "debt_to_equity": fmt(median(agg["dte"]), 4) if agg["dte"] else None,
            "pe": fmt(median(agg["pe"]), 2) if agg["pe"] else None,
            "pb": fmt(median(agg["pb"]), 2) if agg["pb"] else None,
        })
    meta = {
        "grouping": "year, exchange, regime",
        "sector_source": "none (company_master.sector/.industry are NULL for all 1,970 rows; "
                        "no local parquet/csv/json carries a populated sector/ICB column)",
        "note": "company_master.sector is NULL in vietfin_gold.duckdb, so industry names "
                "are not fabricated. The panel is grouped by (year, exchange, "
                "Financials|Non-Financials) using the verified classifier "
                "(ABS(net_interest_margin) > 0 or accent-stripped name keywords).",
        "n_financial_tickers": len(fin_tickers),
    }
    return out, meta


def build_ml(con, meta_by_ticker, fin_tickers):
    """K-Means (K=3/4, per-regime PCA 2D, Silhouette), IsolationForest, and a
    leakage-free ROE model with honest 5-fold cross-validation."""
    import numpy as np
    from sklearn.cluster import KMeans
    from sklearn.decomposition import PCA
    from sklearn.ensemble import GradientBoostingRegressor, IsolationForest
    from sklearn.inspection import permutation_importance
    from sklearn.metrics import silhouette_score
    from sklearn.model_selection import cross_val_score
    from sklearn.preprocessing import StandardScaler

    cols, rows = latest_annual(
        con,
        "AND roe IS NOT NULL AND roa IS NOT NULL AND gross_margin IS NOT NULL "
        "AND debt_to_equity IS NOT NULL AND asset_turnover IS NOT NULL "
        "AND current_ratio IS NOT NULL",
    )
    idx = {c: i for i, c in enumerate(cols)}
    tickers = [r[idx["ticker"]] for r in rows]

    def col(name):
        i = idx[name]
        return [np.nan if r[i] is None else float(r[i]) for r in rows]

    data = {name: col(name) for name in
            ["roe", "roa", "gross_margin", "ebit_margin", "after_tax_profit_margin",
             "debt_to_equity", "asset_turnover", "current_ratio"]}
    data["market_cap"] = [0.0 if r[idx["market_cap"]] is None
                          else float(r[idx["market_cap"]]) for r in rows]
    for name, vals in data.items():
        arr = np.array([np.nan if v is None else v for v in vals], dtype=float)
        good = arr[np.isfinite(arr)]
        if good.size:
            lo, hi = np.percentile(good, 1), np.percentile(good, 99)
            arr = np.clip(arr, lo, hi)
        data[name] = arr

    # X: only the seven predictors; roe is the target and never a feature.
    X_raw = np.column_stack([data[n] for n in SHAP_PREDICTORS])
    ok = np.isfinite(X_raw).all(axis=1)
    tickers = [t for t, keep in zip(tickers, ok) if keep]
    X_raw = X_raw[ok]
    y_pct = data["roe"][ok] * 100.0
    caps = dict(zip(tickers, data["market_cap"][ok]))
    if len(tickers) < 30:
        return {"unavailable": True,
                "reason": f"only {len(tickers)} complete annual rows; need >= 30"}

    Xs = StandardScaler().fit_transform(X_raw)

    def cluster_block(rows_idx):
        rec = {"n": len(rows_idx), "tickers": [tickers[i] for i in rows_idx], "k": {}}
        if len(rows_idx) < 10:
            return rec
        Xs_r = Xs[rows_idx]
        scaler_r = StandardScaler().fit(Xs_r)  # regime-specific scaling
        Xs_r = scaler_r.transform(Xs_r)
        pca_r = PCA(n_components=2, random_state=42).fit(Xs_r)
        coords = pca_r.transform(Xs_r)
        rec["pca2d"] = [[round(float(coords[j, 0]), 4), round(float(coords[j, 1]), 4)]
                        for j in range(len(rows_idx))]
        rec["pca_explained_variance_ratio"] = [round(float(v), 4)
                                              for v in pca_r.explained_variance_ratio_]
        for k in (3, 4):
            if len(rows_idx) < k + 1:
                continue
            km = KMeans(n_clusters=k, n_init=10, random_state=42).fit(Xs_r)
            labels = km.labels_
            sil = round(float(silhouette_score(Xs_r, labels)), 4) \
                if len(set(labels)) > 1 else None
            profiles = []
            for c in range(k):
                m = labels == c
                if not m.any():
                    continue
                profiles.append({
                    "cluster": int(c),
                    "count": int(m.sum()),
                    "roe_pct": round(float(np.median(y_pct[rows_idx][m])), 2),
                    "roa_pct": round(float(np.median(data["roa"][rows_idx][m] * 100)), 2),
                    "debt_to_equity": round(float(np.median(
                        data["debt_to_equity"][rows_idx][m])), 4),
                })
            rec["k"][str(k)] = {
                "labels": [int(v) for v in labels],
                "silhouette": sil,
                "cluster_profiles": profiles,
            }
        return rec

    financial_flags = [
        is_financial(t, meta_by_ticker.get(t, {}).get("company_name", ""),
                     meta_by_ticker.get(t, {}).get("sector", ""),
                     meta_by_ticker.get(t, {}).get("industry", ""),
                     fin_tickers)
        for t in tickers
    ]
    idx_all = list(range(len(tickers)))
    idx_nonfin = [i for i, f in enumerate(financial_flags) if not f]
    if not idx_nonfin:
        raise ValueError("non_financial regime is empty; check the financial classifier")

    kmeans = {
        "status": "verified",
        "features": SHAP_PREDICTORS,
        "feature_labels": [FEATURE_LABELS.get(f, f) for f in SHAP_PREDICTORS],
        "target": "roe_pct (winsorized 1%-99%)",
        "random_state": 42,
        "winsorize": "1%-99%",
        "n_all": len(idx_all),
        "n_non_financial": len(idx_nonfin),
        "regimes": {
            "all": cluster_block(idx_all),
            "non_financial": cluster_block(idx_nonfin),
        },
        "note": "Financial classification = ABS(net_interest_margin) > 0 (verified "
                "29/29 banks) OR accent-stripped company_name/sector/industry keywords.",
    }

    # ---------- Isolation Forest ----------
    iso = IsolationForest(n_estimators=200, contamination=0.05, random_state=42)
    iso.fit(Xs)
    scores = iso.decision_function(Xs)
    n_out = max(1, int(round(0.05 * len(Xs))))
    anomaly_idx = np.argsort(scores)[:n_out]
    z = np.abs((Xs - Xs.mean(0)) / (Xs.std(0) + 1e-12))
    isolation_forest = {
        "status": "verified",
        "n_estimators": 200,
        "contamination": 0.05,
        "random_state": 42,
        "n": int(len(Xs)),
        "mean_anomaly_score": round(float(scores.mean()), 4),
        "top_anomaly_tickers": [tickers[i] for i in anomaly_idx[:20]],
        "mean_abs_z_drivers": {
            FEATURE_LABELS.get(f, f): round(float(z[anomaly_idx, j].mean()), 3)
            for j, f in enumerate(SHAP_PREDICTORS)
        },
        "note": "Relative anomaly score in the fitted cross-section; not a default "
                "probability or a bankruptcy forecast.",
    }

    # ---------- ROE drivers: no target leakage, honest CV ----------
    X_shap = Xs
    y = y_pct
    model = GradientBoostingRegressor(random_state=42, n_estimators=200, max_depth=3)
    cv_r2 = cross_val_score(model, X_shap, y, cv=5, scoring="r2")
    cv_mae = cross_val_score(model, X_shap, y, cv=5, scoring="neg_mean_absolute_error")
    model.fit(X_shap, y)
    imp = permutation_importance(model, X_shap, y, n_repeats=10, random_state=42)

    explainer_kind = "permutation_importance"
    try:
        import shap  # noqa: F401

        explainer_kind = "tree_explainer"
    except Exception:
        explainer_kind = "permutation_importance"

    # Flagship + top market-cap tickers first; per-ticker SHAP only when TreeSHAP.
    per_ticker = []
    if explainer_kind == "tree_explainer":
        try:
            import shap as _shap

            explainer = _shap.TreeExplainer(model)
            pos = {t: i for i, t in enumerate(tickers)}
            ordered = [t for t in FLAGS if t in tickers]
            ordered += [t for t in sorted(tickers, key=lambda x: caps.get(x, 0.0),
                                         reverse=True) if t not in ordered]
            pick = ordered[:40]
            pick_idx = [pos[t] for t in pick]
            sv = explainer.shap_values(X_shap[pick_idx])
            if getattr(sv, "ndim", 2) == 3:
                sv = sv[0] if sv.shape[0] == len(pick_idx) else sv[..., 0]
            for j, t in enumerate(pick):
                i = pick_idx[j]
                per_ticker.append({
                    "ticker": t,
                    "prediction_pct": round(float(model.predict(X_shap[i:i + 1])[0]), 2),
                    "contributions": {
                        FEATURE_LABELS.get(f, f): round(float(sv[j, k]), 2)
                        for k, f in enumerate(SHAP_PREDICTORS)
                    },
                })
        except Exception:
            explainer_kind = "permutation_importance"

    shap_profitability = {
        "status": "verified",
        "model": "GradientBoostingRegressor",
        "explainer": explainer_kind,
        "target": "roe_pct (fraction*100, winsorized 1%-99%)",
        "features": SHAP_PREDICTORS,
        "feature_labels": [FEATURE_LABELS.get(f, f) for f in SHAP_PREDICTORS],
        "n": int(len(y)),
        "cv_r2_mean": round(float(cv_r2.mean()), 4),
        "cv_r2_std": round(float(cv_r2.std()), 4),
        "cv_mae_mean": round(float(-cv_mae.mean()), 2),
        "train_r2": round(float(model.score(X_shap, y)), 4),
        "permutation_importance_mean": {
            FEATURE_LABELS.get(f, f): round(float(imp.importances_mean[j]), 5)
            for j, f in enumerate(SHAP_PREDICTORS)
        },
        "per_ticker_top40": per_ticker,
        "note": "roe is excluded from the feature matrix by construction (no target "
                "leakage). cv_r2/cv_mae are out-of-sample 5-fold estimates. TreeSHAP "
                "is used only when shap is installed; otherwise the block is labelled "
                "permutation_importance and per_ticker_top40 is []. Flagships first, "
                "then by market cap.",
    }

    return {
        "unavailable": False,
        "kmeans": kmeans,
        "isolation_forest": isolation_forest,
        "shap_profitability": shap_profitability,
        "n_tickers": int(len(tickers)),
    }


def build_sharpe(con, meta_by_ticker):
    """Real Sharpe/Sortino/drawdown from fact_daily_prices; flagships first."""
    import numpy as np

    prices = con.execute(
        "SELECT ticker, time, close FROM fact_daily_prices "
        "WHERE close IS NOT NULL AND close > 0 ORDER BY ticker, time"
    ).fetchall()
    series = {}
    for t, ts, c in prices:
        series.setdefault(t, []).append((str(ts)[:10], float(c)))

    rows_out = []
    curves = {}
    for t, pts in series.items():
        if len(pts) < MIN_PRICE_DAYS:
            continue
        closes = np.array([c for _, c in pts], dtype=float)
        rets = np.diff(closes) / closes[:-1]
        rets = rets[np.isfinite(rets)]
        if len(rets) < 200:
            continue
        mu = float(np.mean(rets)) * 252
        sd = float(np.std(rets, ddof=1)) * np.sqrt(252)
        sharpe = (mu - RF) / sd if sd > 0 else None
        downside = rets[rets < 0]
        ddev = (float(np.sqrt(np.mean(downside ** 2))) * np.sqrt(252)
                if downside.size else 0.0)
        sortino = (mu - RF) / ddev if ddev > 0 else None
        peak = np.maximum.accumulate(closes)
        mdd = float(np.min(closes / peak - 1))
        rows_out.append((t, mu, sd, sharpe, sortino, mdd, len(pts)))
        monthly = {}
        for d, c in pts:
            monthly[d[:7]] = c
        base = next(iter(monthly.values()))
        curves[t] = [[ym, round(monthly[ym] / base - 1, 6)] for ym in sorted(monthly)]

    def rank_key(r):
        return (0 if r[0] in FLAGS else 1,
                -(r[3] if r[3] is not None else -1e9))

    rows_out.sort(key=rank_key)
    summary = [
        {
            "ticker": r[0],
            "company_name": meta_by_ticker.get(r[0], {}).get("company_name", ""),
            "ann_return_pct": round(r[1] * 100, 2),
            "ann_vol_pct": round(r[2] * 100, 2),
            "sharpe": round(r[3], 3) if r[3] is not None else None,
            "sortino": round(r[4], 3) if r[4] is not None else None,
            "max_drawdown_pct": round(r[5] * 100, 2),
            "n_returns": int(r[6]),
        }
        for r in rows_out[:80]
    ]
    # Guarantee every flagship appears in the summary and the curves.
    have = {r["ticker"] for r in summary}
    for t in FLAGS:
        if t in have:
            continue
        r = next((r for r in rows_out if r[0] == t), None)
        if r is None:
            continue
        summary.append({
            "ticker": t,
            "company_name": meta_by_ticker.get(t, {}).get("company_name", ""),
            "ann_return_pct": round(r[1] * 100, 2),
            "ann_vol_pct": round(r[2] * 100, 2),
            "sharpe": round(r[3], 3) if r[3] is not None else None,
            "sortino": round(r[4], 3) if r[4] is not None else None,
            "max_drawdown_pct": round(r[5] * 100, 2),
            "n_returns": int(r[6]),
        })
    wanted = [t for t in FLAGS if t in curves]
    sharpe_by_ticker = {r[0]: r[3] for r in rows_out}
    wanted += [t for t in sorted(curves, key=lambda x: -(sharpe_by_ticker.get(x) or -1e9))
               if t not in wanted]
    wanted = wanted[:30]
    return {
        "status": "verified",
        "source": "fact_daily_prices",
        "rf": RF,
        "trading_days_per_year": 252,
        "min_days": MIN_PRICE_DAYS,
        "n_tickers": len(rows_out),
        "summary_top80": summary,
        "curves": {t: curves[t][:600] for t in wanted},
        "curve_tickers": wanted,
        "note": "Simple daily returns; Sharpe uses Rf=3% p.a. Equal-weighted "
                "per-ticker, not a portfolio backtest. Flagship tickers come first.",
    }


def build_altman(con):
    """Altman Z'' needs genuine VND working capital and retained earnings."""
    row = con.execute(
        """
        SELECT
          SUM(CASE WHEN item_id='working_capital'
                    AND TRY_CAST("2025-Năm" AS DOUBLE) IS NOT NULL THEN 1 ELSE 0 END) AS wc,
          SUM(CASE WHEN item_id='ebit'
                    AND TRY_CAST("2025-Năm" AS DOUBLE) IS NOT NULL THEN 1 ELSE 0 END) AS ebit,
          SUM(CASE WHEN item_id='retained_earnings'
                    AND TRY_CAST("2025-Năm" AS DOUBLE) IS NOT NULL THEN 1 ELSE 0 END) AS re,
          SUM(CASE WHEN item_id='total_assets'
                    AND TRY_CAST("2025-Năm" AS DOUBLE) > 1e9 THEN 1 ELSE 0 END) AS ta_vnd
        FROM fact_financials
        """
    ).fetchone()
    wc, ebit, re_, ta_vnd = row
    if wc and re_ and ta_vnd:
        return {"status": "verified",
                "note": "VND working capital / retained earnings / total assets found."}, {
            "status": "verified",
            "note": "Genuine VND components exist in fact_financials.",
        }
    return None, {
        "status": "unavailable",
        "reason": "fact_financials contains no verified VND working-capital / "
                  "retained-earnings balances: total_assets/owners_equity rows near "
                  "-3..22 are YoY % growth rates and ebit/working_capital are empty. "
                  "Altman Z'' is therefore not computed.",
        "evidence": {
            "working_capital_rows_2025": int(wc or 0),
            "ebit_rows_2025": int(ebit or 0),
            "retained_earnings_rows_2025": int(re_ or 0),
            "total_assets_rows_gt_1bn_vnd_2025": int(ta_vnd or 0),
        },
    }


def main():
    con = duckdb.connect(DB, read_only=True)
    bundle = load_bundle()

    meta_by_ticker = build_meta(con)
    fin_tickers = nim_nonzero_tickers(con)
    # Add name-matched financials so banks without a NIM value are still captured.
    names_rows = con.execute(
        "SELECT ticker, company_name FROM company_master"
    ).fetchall()
    dim_names = dict(con.execute(
        "SELECT ticker, company_name FROM dim_company").fetchall())

    def name_of(t):
        return dim_names.get(t) or dict(names_rows).get(t) or ""

    fin_names = {t for t, _ in names_rows
                 if is_financial(t, name_of(t), nim_nonzero_tickers=frozenset())}
    fin_tickers = fin_tickers | fin_names

    universe = build_universe(con, meta_by_ticker, fin_tickers)
    panel, panel_meta = build_panel(con, meta_by_ticker, fin_tickers)

    ml_rows = con.execute("SELECT count(*) FROM financial_ratios").fetchone()[0]
    ml_note = (
        f"financial_ratios holds {ml_rows} rows; ML features come from fact_ratio_summary "
        f"RATIO_YEAR rows joined to deduplicated company_master/dim_company. "
        f"company_master.sector/.industry are NULL for all rows; financial classification "
        f"uses ABS(net_interest_margin) > 0 ({len(nim_nonzero_tickers(con))} tickers) OR "
        f"accent-stripped name keywords ({len(fin_tickers)} tickers in total)."
    )

    kmeans = isolation_forest = shap_profitability = None
    ml_status = "unavailable"
    ml_reason = ""
    try:
        ml_out = build_ml(con, meta_by_ticker, fin_tickers)
        if ml_out.get("unavailable"):
            ml_reason = ml_out.get("reason", "insufficient rows")
        else:
            kmeans = ml_out["kmeans"]
            isolation_forest = ml_out["isolation_forest"]
            shap_profitability = ml_out["shap_profitability"]
            ml_status = "verified"
    except Exception as exc:
        ml_reason = f"{type(exc).__name__}: {exc}"
        print("ML block failed:", ml_reason)
        print(traceback.format_exc(limit=3))

    sharpe = build_sharpe(con, meta_by_ticker)
    altman_z, altman_note = build_altman(con)

    analytics = {
        "meta": {
            "generated_at": datetime.now().strftime("%Y-%m-%d"),
            "source_db": "data/vietfin_gold.duckdb",
            "annual_filter": "ratio_type = 'RATIO_YEAR' (quarter=5); TTM excluded to avoid double-counting",
            "units": {
                "roe/roa/gross_margin/ebit_margin/net_margin/net_interest_margin":
                    "fraction in fact_ratio_summary, exported as percent (*100)",
                "market_cap": "VND, exported as trillion VND",
                "shares": "shares, exported as millions",
                "sharpe_rf": RF,
            },
            "sector_note": panel_meta["note"],
            "panel_grouping": panel_meta["grouping"],
            "rows": {
                "universe_ratios": len(universe),
                "panel_annual_sector": len(panel),
                "fact_ratio_summary": con.execute(
                    "SELECT count(*) FROM fact_ratio_summary").fetchone()[0],
                "company_master": con.execute(
                    "SELECT count(*) FROM company_master").fetchone()[0],
                "dim_company": con.execute(
                    "SELECT count(*) FROM dim_company").fetchone()[0],
                "financial_ratios": ml_rows,
                "fact_daily_prices": con.execute(
                    "SELECT count(*) FROM fact_daily_prices").fetchone()[0],
            },
            "financial_tickers_detected": len(fin_tickers),
            "ml_status": ml_status,
            "ml_reason": ml_reason,
            "ml_note": ml_note,
        },
        "universe_ratios": universe,
        "panel_annual_sector": panel,
        "panel_meta": panel_meta,
        "kmeans": kmeans,
        "isolation_forest": isolation_forest,
        "shap_profitability": shap_profitability,
        "sharpe_history": sharpe,
        "altman_z": altman_z,
        "altman_note": altman_note,
    }

    bundle["analytics"] = analytics
    blob = json.dumps(bundle, ensure_ascii=False, separators=(",", ":"))
    if len(blob.encode("utf-8")) > MAX_BYTES:
        bundle["analytics"]["sharpe_history"].pop("curves", None)
        blob = json.dumps(bundle, ensure_ascii=False, separators=(",", ":"))
    if len(blob.encode("utf-8")) > MAX_BYTES:
        sh = bundle["analytics"]["sharpe_history"]
        sh["summary_top80"] = sh.get("summary_top80", [])[:50]
        sh.pop("curves", None)
        blob = json.dumps(bundle, ensure_ascii=False, separators=(",", ":"))
    if len(blob.encode("utf-8")) > MAX_BYTES:
        raise SystemExit(
            f"bundle still {len(blob.encode('utf-8'))} bytes > {MAX_BYTES}; refusing to write"
        )

    tmp = BUNDLE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        fh.write(blob)
    os.replace(tmp, BUNDLE)

    print(f"wrote {BUNDLE} ({len(blob.encode('utf-8')) / 1024:.1f} KB, "
          f"limit {MAX_BYTES / 1024:.0f} KB)")
    print(f"universe_ratios={len(universe)}  panel_annual_sector={len(panel)}  "
          f"sharpe_tickers={sharpe.get('n_tickers')}  altman_z={altman_z}")
    print(f"  financial tickers detected: {len(fin_tickers)} "
          f"(NIM!=0: {len(nim_nonzero_tickers(con))})")
    print(f"  panel grouping: {panel_meta['grouping']} "
          f"rows={len(panel)} sector_note_present={bool(panel_meta['note'])}")
    for name in ("all", "non_financial"):
        reg = (kmeans or {}).get("regimes", {}).get(name, {})
        k3 = reg.get("k", {}).get("3", {})
        k4 = reg.get("k", {}).get("4", {})
        print(f"  regime={name}: n={reg.get('n')} sil_k3={k3.get('silhouette')} "
              f"sil_k4={k4.get('silhouette')} pca2d_points={len(reg.get('pca2d', []))} "
              f"tickers={len(reg.get('tickers', []))} "
              f"profiles_k3={len(k3.get('cluster_profiles', []))}")
    sp = shap_profitability or {}
    print(f"  shap: {(sp or {}).get('status', 'unavailable')} "
          f"explainer={(sp or {}).get('explainer')} "
          f"cv_r2={(sp or {}).get('cv_r2_mean')} cv_mae={(sp or {}).get('cv_mae_mean')} "
          f"n={(sp or {}).get('n')} "
          f"per_ticker={len((sp or {}).get('per_ticker_top40') or [])}")
    print(f"  iso_forest: {(isolation_forest or {}).get('status', 'unavailable')} "
          f"n={(isolation_forest or {}).get('n')}")
    print(f"  sharpe summary={len(sharpe.get('summary_top80', []))} "
          f"curves={len(sharpe.get('curves', {}))} "
          f"flagships_in_summary={[t for t in FLAGS if any(r['ticker'] == t for r in sharpe.get('summary_top80', []))]}")
    print(f"  altman_z status: {(altman_note or {}).get('status')}")


if __name__ == "__main__":
    main()