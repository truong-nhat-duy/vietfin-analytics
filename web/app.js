/* VietFin Analytics — 6-Layer Enterprise Discovery Portal */
const htmlEl = document.documentElement;
const charts = {};
let BUNDLE = null;
let CROSS_ML = null;
let ACTIVE_TICKER = "VNM";
let PEERS = ["FPT", "HPG"];

const state = {
  lang: "vi",
  scrPreset: "all",
  scrSort: { key: "roe_pct", dir: -1 },
  scrPage: 1,
  scrPageSize: 25,
  kmRegime: "all",
  kmK: "3",
  sqlTables: {},
  sqlLastRows: [],
  duckEngine: null,
  gis: { map: null, baseLayers: {}, overlays: {}, activeBase: "dark", firmsByTicker: {} },
};

const $ = (id) => document.getElementById(id);
const fmtNum = (v, d = 1) => (v == null || !Number.isFinite(+v) ? "—" : (+v).toFixed(d));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (m) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));

function chartColors() {
  const dark = htmlEl.getAttribute("data-theme") !== "light";
  return {
    fg: dark ? "#E2E8F0" : "#0F172A",
    mut: dark ? "#94A3B8" : "#475569",
    grid: dark ? "rgba(148,163,184,0.14)" : "#E2E8F0",
    bg: dark ? "#131E35" : "#FFFFFF",
  };
}

function getChart(id) {
  const el = $(id);
  if (!el || typeof echarts === "undefined") return null;
  if (!charts[id]) charts[id] = echarts.init(el);
  return charts[id];
}

function resizeAllCharts() {
  Object.values(charts).forEach((c) => {
    try { c && c.resize(); } catch {}
  });
}

/* ---------------- Layer 0: Theme, Lang, Scrollspy, Ctrl+K ---------------- */
function setLang(lang) {
  state.lang = lang;
  htmlEl.setAttribute("lang", lang);
  $("bvi")?.classList.toggle("on", lang === "vi");
  $("ben")?.classList.toggle("on", lang === "en");
  try { localStorage.setItem("vf_lang", lang); } catch {}
  if (BUNDLE) {
    renderTearsheet();
    renderKMeans();
    renderShap();
  }
}

function setTheme(theme) {
  htmlEl.setAttribute("data-theme", theme);
  try { localStorage.setItem("vf_theme", theme); } catch {}
  if (BUNDLE) {
    renderMarketCharts();
    renderTearsheet();
    renderActiveModCharts();
  }
}

$("bvi")?.addEventListener("click", () => setLang("vi"));
$("ben")?.addEventListener("click", () => setLang("en"));
$("bth")?.addEventListener("click", () => {
  setTheme(htmlEl.getAttribute("data-theme") === "dark" ? "light" : "dark");
});

window.addEventListener("scroll", () => {
  const h = document.documentElement;
  const max = h.scrollHeight - h.clientHeight;
  if ($("prog") && max > 0) $("prog").style.width = `${(h.scrollTop / max) * 100}%`;
  const links = [...document.querySelectorAll("nav.top-nav a[href^='#']")];
  let cur = "#pulse";
  links.forEach((a) => {
    const sec = document.querySelector(a.getAttribute("href"));
    if (sec && window.scrollY >= sec.offsetTop - 130) cur = a.getAttribute("href");
  });
  links.forEach((a) => a.classList.toggle("on", a.getAttribute("href") === cur));
});

/* Command Palette (Ctrl+K) */
function openCmdK() {
  $("cmdk-modal")?.classList.add("open");
  $("cmdk-input")?.focus();
  renderCmdK("");
}
function closeCmdK() { $("cmdk-modal")?.classList.remove("open"); }

function renderCmdK(q) {
  const box = $("cmdk-list");
  if (!box || !BUNDLE) return;
  const term = q.trim().toLowerCase();
  const univ = BUNDLE.analytics?.universe_ratios || BUNDLE.top_performers || [];
  const hits = (term
    ? univ.filter((r) => r.ticker.toLowerCase().includes(term) || (r.company_name || "").toLowerCase().includes(term))
    : univ.slice(0, 20)
  ).slice(0, 25);
  box.innerHTML = hits.map((r) => `
    <div class="cmd-item" data-tk="${esc(r.ticker)}">
      <span><strong class="mono">${esc(r.ticker)}</strong> · ${esc(r.company_name || "—")}</span>
      <span class="mono" style="color:var(--mut);font-size:12px;">${esc(r.exchange || "—")} · ROE ${fmtNum(r.roe_pct)}%</span>
    </div>`).join("") || `<div style="padding:12px;color:var(--mut);">No matches</div>`;
  box.querySelectorAll(".cmd-item").forEach((el) => {
    el.addEventListener("click", () => {
      selectTicker(el.dataset.tk, true);
      closeCmdK();
    });
  });
}

$("btn-cmdk")?.addEventListener("click", openCmdK);
$("cmdk-modal")?.addEventListener("click", (e) => { if (e.target.id === "cmdk-modal") closeCmdK(); });
$("cmdk-input")?.addEventListener("input", (e) => renderCmdK(e.target.value));
window.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openCmdK(); }
  if (e.key === "Escape") closeCmdK();
});

$("ctx-ticker-pill")?.addEventListener("click", () => {
  $("tearsheet-card")?.scrollIntoView({ behavior: "smooth" });
});

/* ---------------- Global Ticker Selection & Sync ---------------- */
function getFirm(ticker) {
  const u = (BUNDLE?.analytics?.universe_ratios || []).find((r) => r.ticker === ticker);
  const tp = (BUNDLE?.top_performers || []).find((r) => r.ticker === ticker);
  return u ? { ...tp, ...u } : tp || null;
}

function selectTicker(ticker, scrollToTearsheet = false) {
  const f = getFirm(ticker);
  if (!f) return;
  ACTIVE_TICKER = f.ticker;
  if ($("ctx-ticker-text")) $("ctx-ticker-text").textContent = `${f.ticker} • ${f.exchange || "—"}`;
  renderTearsheet();
  renderScreener();
  preloadDCF(f);
  updateAIContext();
  if ($("shap-ticker-sel") && [...$("shap-ticker-sel").options].some((o) => o.value === f.ticker)) {
    $("shap-ticker-sel").value = f.ticker;
    renderShap();
  }
  if ($("sharpe-ticker-sel") && [...$("sharpe-ticker-sel").options].some((o) => o.value === f.ticker)) {
    $("sharpe-ticker-sel").value = f.ticker;
    renderSharpe();
  }
  if (scrollToTearsheet) $("tearsheet-card")?.scrollIntoView({ behavior: "smooth" });
}

/* ---------------- Layer 1: Pulse, Forensics & Market Charts ---------------- */
function renderPulseAndForensics() {
  const a = BUNDLE.analytics || {};
  const meta = a.meta || {};
  const univ = a.universe_ratios || [];
  if ($("meta-updated")) $("meta-updated").textContent = meta.generated_at || BUNDLE.system?.updated_at || "—";
  if ($("trust-universe")) $("trust-universe").textContent = univ.length.toLocaleString();
  if ($("trust-prices")) $("trust-prices").textContent = (meta.rows?.fact_daily_prices || 0).toLocaleString();
  const nFin = meta.financial_tickers_detected || 0;
  if ($("trust-fin-split")) $("trust-fin-split").textContent = `${nFin} / ${Math.max(0, univ.length - nFin)}`;

  if ($("kpi-firms")) $("kpi-firms").textContent = (BUNDLE.system?.total_companies || 1525).toLocaleString();
  if ($("kpi-annual")) $("kpi-annual").textContent = univ.length.toLocaleString();
  if ($("kpi-sharpe-n")) $("kpi-sharpe-n").textContent = (a.sharpe_history?.n_tickers || 0).toLocaleString();
  if ($("kpi-cv-r2")) $("kpi-cv-r2").textContent = a.shap_profitability?.cv_r2_mean != null ? a.shap_profitability.cv_r2_mean.toFixed(3) : "—";

  // Market Forensics
  const ex = BUNDLE.exchanges_summary || [];
  const totalCap = ex.reduce((s, r) => s + (r.market_cap_trillion_vnd || 0), 0);
  const hose = ex.find((r) => r.exchange === "HOSE");
  if (hose && totalCap > 0) {
    const share = (hose.market_cap_trillion_vnd / totalCap) * 100;
    $("for-hose-share").textContent = `${share.toFixed(1)}%`;
    $("for-hose-note").textContent = `${hose.market_cap_trillion_vnd.toLocaleString()} / ${totalCap.toLocaleString()} Tn VND (${hose.companies} DN)`;
  }
  const secs = BUNDLE.sector_distribution || [];
  const hhi = secs.reduce((s, r) => s + Math.pow(r.pct || 0, 2), 0);
  if ($("for-hhi")) $("for-hhi").textContent = Math.round(hhi).toLocaleString();

  const regs = BUNDLE.regional_clusters || [];
  const totReg = regs.reduce((s, r) => s + (r.companies || 0), 0);
  const duo = regs.slice(0, 2).reduce((s, r) => s + (r.companies || 0), 0);
  if ($("for-spatial") && totReg > 0) $("for-spatial").textContent = `${((duo / totReg) * 100).toFixed(1)}%`;

  renderMarketCharts();
}

function renderMarketCharts() {
  const c = chartColors();
  const chEx = getChart("chart-exchanges");
  if (chEx && BUNDLE.exchanges_summary) {
    const ex = BUNDLE.exchanges_summary;
    chEx.setOption({
      textStyle: { color: c.fg },
      tooltip: { trigger: "axis" },
      legend: { bottom: 0, textStyle: { color: c.mut } },
      grid: { left: 45, right: 48, top: 20, bottom: 45 },
      xAxis: { type: "category", data: ex.map((r) => r.exchange), axisLabel: { color: c.fg } },
      yAxis: [
        { type: "value", name: "Firms", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
        { type: "value", name: "Cap (Tn)", axisLabel: { color: c.mut }, splitLine: { show: false } },
      ],
      series: [
        { name: "Companies", type: "bar", data: ex.map((r) => r.companies), itemStyle: { color: "#0EA5E9", borderRadius: [4, 4, 0, 0] } },
        { name: "Market Cap (Tn VND)", type: "line", yAxisIndex: 1, data: ex.map((r) => r.market_cap_trillion_vnd), itemStyle: { color: "#F59E0B" }, lineStyle: { width: 3 } },
      ],
    });
  }

  const chSec = getChart("chart-sectors");
  if (chSec && BUNDLE.sector_distribution) {
    chSec.setOption({
      textStyle: { color: c.fg },
      tooltip: { trigger: "item", formatter: "{b}: {c} ({d}%)" },
      series: [{
        type: "pie",
        radius: ["42%", "72%"],
        label: { color: c.mut, fontSize: 11 },
        data: BUNDLE.sector_distribution.map((s) => ({ name: s.sector, value: s.count })),
      }],
    });
  }
}

document.querySelectorAll("[data-shortcut]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const k = btn.dataset.shortcut;
    if (k === "quality") {
      applyScreenerPreset("quality");
      $("enterprise-hub")?.scrollIntoView({ behavior: "smooth" });
    } else if (k === "gis-duopoly") {
      $("gis")?.scrollIntoView({ behavior: "smooth" });
    } else if (k === "ml-lab") {
      switchMod("kmeans");
      $("ml-studio")?.scrollIntoView({ behavior: "smooth" });
    } else if (k === "sql") {
      switchWorkbench("sql");
      $("workbench")?.scrollIntoView({ behavior: "smooth" });
    }
  });
});

/* ---------------- Layer 2: Multi-Layer GIS ---------------- */
function metricColor(f, metric) {
  const v = f[metric];
  if (metric === "sector") {
    const map = { "Ngân hàng": "#F59E0B", "Hàng tiêu dùng": "#10B981", "Công nghệ thông tin": "#0EA5E9", "Vật liệu xây dựng": "#6366F1" };
    return map[f.sector] || "#EC4899";
  }
  if (v == null) return "#94A3B8";
  if (metric === "debt_to_equity") return v > 2 ? "#EF4444" : v > 1 ? "#F59E0B" : "#10B981";
  return v >= 20 ? "#10B981" : v >= 10 ? "#0EA5E9" : "#F59E0B";
}

function initGIS() {
  if (typeof L === "undefined" || !$("map-vietfin")) return;
  const bases = {
    dark: L.tileLayer("https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png", { maxZoom: 18, attribution: "CARTO" }),
    voyager: L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png", { maxZoom: 18, attribution: "CARTO" }),
    sat: L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 18, attribution: "Esri" }),
    topo: L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 18, attribution: "OSM" }),
  };
  const map = L.map("map-vietfin", { scrollWheelZoom: false, layers: [bases.dark] }).fitBounds([[8.8, 102.2], [23.2, 109.5]]);
  state.gis.map = map;
  state.gis.baseLayers = bases;
  state.gis.overlays = {
    clusters: L.layerGroup().addTo(map),
    firms: L.layerGroup().addTo(map),
    halos: L.layerGroup().addTo(map),
    labels: L.layerGroup().addTo(map),
  };

  const firms = BUNDLE.top_performers || [];
  const secSel = $("gis-sector-filter");
  if (secSel) {
    [...new Set(firms.map((f) => f.sector))].forEach((s) => {
      const opt = document.createElement("option");
      opt.value = s; opt.textContent = s; secSel.appendChild(opt);
    });
  }

  drawGISOverlays();
  renderInspector("regions");
}

function drawGISOverlays() {
  const { clusters, firms, halos, labels } = state.gis.overlays;
  if (!clusters) return;
  [clusters, firms, halos, labels].forEach((g) => g.clearLayers());
  const metric = $("gis-metric")?.value || "roe_pct";
  const secFilter = $("gis-sector-filter")?.value || "";
  if ($("gis-legend-title")) $("gis-legend-title").textContent = $("gis-metric")?.selectedOptions[0]?.textContent || metric;

  (BUNDLE.regional_clusters || []).forEach((cl) => {
    L.circleMarker([cl.lat, cl.lon], {
      radius: Math.max(12, Math.sqrt(cl.companies) * 1.15),
      color: "#0EA5E9", fillColor: "#0EA5E9", fillOpacity: 0.25, weight: 2,
    }).bindPopup(`<strong>${esc(cl.region)}</strong><br/>Firms: <b>${cl.companies}</b><br/>${esc(cl.description)}`).addTo(clusters);
    L.circle([cl.lat, cl.lon], { radius: 42000, color: "#6366F1", weight: 1, fillOpacity: 0.06 }).addTo(halos);
  });

  // Deterministic jitter so overlapping Hanoi / HCMC markers remain individually clickable
  const seen = {};
  (BUNDLE.top_performers || []).filter((f) => !secFilter || f.sector === secFilter).forEach((f) => {
    const key = `${f.lat.toFixed(2)},${f.lon.toFixed(2)}`;
    const idx = (seen[key] = (seen[key] || 0) + 1) - 1;
    const angle = idx * 2.1;
    const r = idx === 0 ? 0 : 0.025 + idx * 0.008;
    const lat = f.lat + Math.sin(angle) * r;
    const lon = f.lon + Math.cos(angle) * r;
    const col = metricColor(f, metric);
    const m = L.circleMarker([lat, lon], {
      radius: 8, color: "#fff", weight: 1.5, fillColor: col, fillOpacity: 0.92,
    }).on("click", () => {
      selectTicker(f.ticker, false);
      renderInspector("hq", f);
    });
    m.bindPopup(`<strong>${esc(f.ticker)}</strong> — ${esc(f.company_name)}<br/>ROE: ${f.roe_pct}% | D/E: ${f.debt_to_equity}x`).addTo(firms);
    L.marker([lat, lon], {
      icon: L.divIcon({ className: "mono", html: `<span style="background:rgba(15,23,42,.82);color:#fff;padding:1px 5px;border-radius:4px;font-size:10px;border:1px solid ${col};">${esc(f.ticker)}</span>`, iconSize: [42, 16], iconAnchor: [-8, 8] }),
      interactive: false,
    }).addTo(labels);
  });
}

function renderInspector(tab, firmObj = null) {
  $("insp-tab-reg")?.classList.toggle("on", tab === "regions");
  $("insp-tab-hq")?.classList.toggle("on", tab === "hq");
  const body = $("inspector-body");
  if (!body || !BUNDLE) return;

  if (tab === "regions") {
    body.innerHTML = (BUNDLE.regional_clusters || []).map((cl) => `
      <div class="region-item" data-lat="${cl.lat}" data-lon="${cl.lon}">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong style="font-size:13px;">${esc(cl.region)}</strong>
          <span class="pill mono">${cl.companies} DN</span>
        </div>
        <div style="font-size:12px;color:var(--mut);margin-top:4px;">${esc(cl.description)}</div>
      </div>`).join("");
    body.querySelectorAll(".region-item").forEach((el) => {
      el.addEventListener("click", () => state.gis.map?.flyTo([+el.dataset.lat, +el.dataset.lon], 10, { duration: 0.6 }));
    });
  } else {
    const f = firmObj || getFirm(ACTIVE_TICKER) || (BUNDLE.top_performers || [])[0];
    if (!f) return;
    body.innerHTML = `
      <div class="card" style="padding:12px;background:var(--surf);">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <strong class="mono" style="font-size:16px;">${esc(f.ticker)}</strong>
          <span class="pill">${esc(f.exchange || "—")}</span>
        </div>
        <div style="font-size:12.5px;margin:4px 0 8px;">${esc(f.company_name || "—")}</div>
        <div class="check-row"><span>ROE</span><strong class="mono">${fmtNum(f.roe_pct)}%</strong></div>
        <div class="check-row"><span>ROA</span><strong class="mono">${fmtNum(f.roa_pct)}%</strong></div>
        <div class="check-row"><span>Debt / Equity</span><strong class="mono">${fmtNum(f.debt_to_equity, 2)}x</strong></div>
        <div class="check-row"><span>Gross Margin</span><strong class="mono">${fmtNum(f.gross_margin_pct)}%</strong></div>
        <div class="check-row"><span>Net Margin</span><strong class="mono">${fmtNum(f.net_margin_pct)}%</strong></div>
        <div style="display:flex;gap:8px;margin-top:10px;">
          <button id="insp-open-ts" class="btn-primary" type="button" style="flex:1;">Open Tearsheet</button>
          <button id="insp-ask-ai" type="button">Ask AI</button>
        </div>
      </div>`;
    $("insp-open-ts")?.addEventListener("click", () => selectTicker(f.ticker, true));
    $("insp-ask-ai")?.addEventListener("click", () => {
      selectTicker(f.ticker, false);
      switchWorkbench("ai");
      $("workbench")?.scrollIntoView({ behavior: "smooth" });
    });
  }
}

$("insp-tab-reg")?.addEventListener("click", () => renderInspector("regions"));
$("insp-tab-hq")?.addEventListener("click", () => renderInspector("hq"));
$("gis-basemap")?.addEventListener("change", (e) => {
  const { map, baseLayers, activeBase } = state.gis;
  if (!map) return;
  if (baseLayers[activeBase]) map.removeLayer(baseLayers[activeBase]);
  baseLayers[e.target.value]?.addTo(map);
  state.gis.activeBase = e.target.value;
});
$("gis-metric")?.addEventListener("change", drawGISOverlays);
$("gis-sector-filter")?.addEventListener("change", drawGISOverlays);
$("gis-layers-btn")?.addEventListener("click", () => $("gis-layers-pop")?.classList.toggle("hidden"));
[["lay-clusters", "clusters"], ["lay-firms", "firms"], ["lay-halos", "halos"], ["lay-labels", "labels"]].forEach(([id, key]) => {
  $(id)?.addEventListener("change", (e) => {
    const { map, overlays } = state.gis;
    if (!map || !overlays[key]) return;
    if (e.target.checked) overlays[key].addTo(map);
    else map.removeLayer(overlays[key]);
  });
});
document.querySelectorAll("[data-cam]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const m = state.gis.map;
    if (!m) return;
    const cams = { all: [[8.8, 102.2], [23.2, 109.5]], hn: [21.0285, 105.82, 11], dn: [16.0544, 108.202, 11], hcm: [10.7769, 106.7, 11] };
    const c = cams[btn.dataset.cam];
    if (Array.isArray(c[0])) m.fitBounds(c);
    else m.flyTo([c[0], c[1]], c[2], { duration: 0.6 });
  });
});
$("gis-fs-btn")?.addEventListener("click", () => {
  $("map-shell")?.classList.toggle("fullscreen");
  setTimeout(() => state.gis.map?.invalidateSize(), 200);
});

/* ---------------- Layer 3: Screener + Snowflake Tearsheet ---------------- */
function applyScreenerPreset(preset) {
  state.scrPreset = preset;
  state.scrPage = 1;
  document.querySelectorAll("[data-preset]").forEach((b) => b.classList.toggle("active", b.dataset.preset === preset));
  renderScreener();
}

function getFilteredUniverse() {
  const rows = BUNDLE?.analytics?.universe_ratios || BUNDLE?.top_performers || [];
  const q = ($("scr-q")?.value || "").trim().toLowerCase();
  const exch = $("scr-exch")?.value || "";
  const reg = $("scr-regime")?.value || "";
  const minRoe = $("scr-min-roe")?.value !== "" ? +$("scr-min-roe").value : null;
  const maxDe = $("scr-max-de")?.value !== "" ? +$("scr-max-de").value : null;

  return rows.filter((r) => {
    if (q && !r.ticker.toLowerCase().includes(q) && !(r.company_name || "").toLowerCase().includes(q)) return false;
    if (exch && r.exchange !== exch) return false;
    if (reg && r.regime !== reg) return false;
    if (minRoe != null && (r.roe_pct == null || r.roe_pct < minRoe)) return false;
    if (maxDe != null && (r.debt_to_equity == null || r.debt_to_equity > maxDe)) return false;
    if (state.scrPreset === "quality") return r.regime === "Non-Financials" && (r.roe_pct || 0) > 15 && (r.debt_to_equity ?? 99) < 1;
    if (state.scrPreset === "margin") return (r.gross_margin_pct || 0) > 30;
    if (state.scrPreset === "financials") return r.regime === "Financials";
    if (state.scrPreset === "leverage") return (r.debt_to_equity || 0) > 2;
    return true;
  }).sort((a, b) => {
    const k = state.scrSort.key;
    const va = a[k] ?? -1e12;
    const vb = b[k] ?? -1e12;
    if (typeof va === "string" || typeof vb === "string") return state.scrSort.dir * String(va).localeCompare(String(vb));
    return state.scrSort.dir * (va - vb);
  });
}

function renderScreener() {
  const tbody = document.querySelector("#screener-table tbody");
  if (!tbody || !BUNDLE) return;
  const univ = BUNDLE.analytics?.universe_ratios || [];
  if ($("scr-total-lbl")) $("scr-total-lbl").textContent = univ.length.toLocaleString();
  if ($("scr-total-lbl-en")) $("scr-total-lbl-en").textContent = univ.length.toLocaleString();

  const list = getFilteredUniverse();
  const totalPages = Math.max(1, Math.ceil(list.length / state.scrPageSize));
  state.scrPage = Math.min(state.scrPage, totalPages);
  const start = (state.scrPage - 1) * state.scrPageSize;
  const pageRows = list.slice(start, start + state.scrPageSize);

  tbody.innerHTML = pageRows.map((r) => `
    <tr data-tk="${esc(r.ticker)}" class="${r.ticker === ACTIVE_TICKER ? "active" : ""}">
      <td><strong class="mono">${esc(r.ticker)}</strong></td>
      <td style="max-width:240px;overflow:hidden;text-overflow:ellipsis;">${esc(r.company_name || "—")}</td>
      <td>${esc(r.exchange || "—")}</td>
      <td><span class="pill ${r.regime === "Financials" ? "warn" : ""}">${esc(r.regime || "—")}</span></td>
      <td class="num mono">${fmtNum(r.roe_pct)}%</td>
      <td class="num mono">${fmtNum(r.roa_pct)}%</td>
      <td class="num mono">${fmtNum(r.debt_to_equity, 2)}x</td>
      <td class="num mono">${fmtNum(r.gross_margin_pct)}%</td>
      <td class="num mono">${fmtNum(r.net_margin_pct)}%</td>
      <td class="num mono">${fmtNum(r.pe, 1)}</td>
      <td class="num mono">${fmtNum(r.market_cap_trillion_vnd, 2)}</td>
    </tr>`).join("");

  tbody.querySelectorAll("tr").forEach((tr) => {
    tr.addEventListener("click", () => selectTicker(tr.dataset.tk, false));
  });
  if ($("scr-count-info")) $("scr-count-info").textContent = `${list.length.toLocaleString()} matches (showing ${start + 1}–${Math.min(start + state.scrPageSize, list.length)})`;
  if ($("scr-page-info")) $("scr-page-info").textContent = `${state.scrPage} / ${totalPages}`;
}

document.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => applyScreenerPreset(b.dataset.preset)));
["scr-q", "scr-exch", "scr-regime", "scr-min-roe", "scr-max-de"].forEach((id) => {
  $(id)?.addEventListener("input", () => { state.scrPage = 1; renderScreener(); });
});
document.querySelectorAll("#screener-table th[data-sort]").forEach((th) => {
  th.addEventListener("click", () => {
    const k = th.dataset.sort;
    state.scrSort.dir = state.scrSort.key === k ? -state.scrSort.dir : -1;
    state.scrSort.key = k;
    renderScreener();
  });
});
$("scr-prev")?.addEventListener("click", () => { if (state.scrPage > 1) { state.scrPage--; renderScreener(); } });
$("scr-next")?.addEventListener("click", () => { state.scrPage++; renderScreener(); });
$("scr-csv")?.addEventListener("click", () => {
  const rows = getFilteredUniverse();
  const cols = ["ticker", "company_name", "exchange", "regime", "year", "roe_pct", "roa_pct", "debt_to_equity", "gross_margin_pct", "net_margin_pct", "pe", "pb", "market_cap_trillion_vnd"];
  const csv = [cols.join(","), ...rows.map((r) => cols.map((c) => `"${String(r[c] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
  downloadBlob(csv, "vietfin_screener.csv", "text/csv;charset=utf-8");
});

function downloadBlob(text, filename, mime) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime }));
  a.download = filename;
  a.click();
}

/* Snowflake 5-Axis & Tearsheet */
function computeSnowflake(f) {
  const isFin = f.regime === "Financials";
  const prof = Math.min(6, Math.max(0, ((f.roe_pct || 0) >= 20 ? 3 : (f.roe_pct || 0) >= 12 ? 2 : 1) + ((f.roa_pct || 0) >= (isFin ? 1.5 : 8) ? 3 : (f.roa_pct || 0) >= 4 ? 2 : 0)));
  const margin = Math.min(6, Math.max(0, ((f.gross_margin_pct || 0) >= 35 ? 3 : (f.gross_margin_pct || 0) >= 18 ? 2 : 1) + ((f.net_margin_pct || 0) >= 15 ? 3 : (f.net_margin_pct || 0) >= 7 ? 2 : 0)));
  const health = isFin
    ? ((f.roa_pct || 0) >= 1.2 ? 4 : 3)
    : Math.min(6, Math.max(0, ((f.debt_to_equity ?? 9) < 0.8 ? 3 : (f.debt_to_equity ?? 9) < 1.5 ? 2 : 1) + ((f.current_ratio || 0) >= 1.5 ? 3 : (f.current_ratio || 0) >= 1.0 ? 2 : 0)));
  const eff = Math.min(6, Math.max(0, (f.asset_turnover || 0) >= 1.2 ? 5 : (f.asset_turnover || 0) >= 0.6 ? 3 : 2));
  const val = Math.min(6, Math.max(0, (f.pe && f.pe > 0 && f.pe <= 15 ? 3 : f.pe && f.pe <= 22 ? 2 : 1) + (f.pb && f.pb > 0 && f.pb <= 2.5 ? 3 : 1)));
  return [prof, margin, health, eff, val];
}

function renderTearsheet() {
  const f = getFirm(ACTIVE_TICKER);
  if (!f) return;
  $("ts-title").textContent = `${f.ticker} — ${f.company_name || "—"}`;
  $("ts-exch").textContent = f.exchange || "—";
  $("ts-regime").textContent = f.regime || "Non-Financials";
  $("ts-regime").className = `pill ${f.regime === "Financials" ? "warn" : ""}`;
  $("ts-sub").textContent = `${f.year || "2025"} · Cap: ${fmtNum(f.market_cap_trillion_vnd, 2)} Tn VND · P/E: ${fmtNum(f.pe, 1)} · P/B: ${fmtNum(f.pb, 2)} · ${f.address || ""}`;

  const axes = computeSnowflake(f);
  const total = axes.reduce((s, v) => s + v, 0);
  $("ts-score-lbl").textContent = `${total} / 30`;
  const tier = total >= 24 ? ["Excellent", "pass"] : total >= 19 ? ["Strong", "pass"] : total >= 14 ? ["Balanced", "warn"] : total >= 9 ? ["Caution", "warn"] : ["Watchout", "fail"];
  $("ts-health-badge").textContent = tier[0];
  $("ts-health-badge").className = `pill ${tier[1]}`;

  const col = total >= 20 ? "#10B981" : total >= 14 ? "#0EA5E9" : "#F59E0B";
  const c = chartColors();
  const chSnow = getChart("chart-snowflake");
  if (chSnow) {
    chSnow.setOption({
      radar: {
        indicator: [
          { name: "Profitability", max: 6 },
          { name: "Margins", max: 6 },
          { name: "Health", max: 6 },
          { name: "Efficiency", max: 6 },
          { name: "Valuation", max: 6 },
        ],
        axisName: { color: c.mut, fontSize: 11 },
        splitArea: { areaStyle: { color: ["transparent"] } },
        splitLine: { lineStyle: { color: c.grid } },
      },
      series: [{
        type: "radar",
        data: [{ value: axes, name: f.ticker }],
        areaStyle: { color: col, opacity: 0.35 },
        lineStyle: { color: col, width: 2 },
        itemStyle: { color: col },
      }],
    });
  }

  // 6 Forensic Checks
  const isFin = f.regime === "Financials";
  const checks = [
    ["ROE ≥ 15%", `${fmtNum(f.roe_pct)}%`, (f.roe_pct || 0) >= 15 ? "pass" : (f.roe_pct || 0) >= 8 ? "warn" : "fail"],
    ["ROA Threshold", `${fmtNum(f.roa_pct)}%`, (f.roa_pct || 0) >= (isFin ? 1.2 : 7) ? "pass" : "warn"],
    [isFin ? "Bank Leverage Regime" : "D/E ≤ 1.5x", `${fmtNum(f.debt_to_equity, 2)}x`, isFin ? "warn" : (f.debt_to_equity ?? 9) <= 1.5 ? "pass" : "fail"],
    ["Gross Margin ≥ 25%", `${fmtNum(f.gross_margin_pct)}%`, (f.gross_margin_pct || 0) >= 25 ? "pass" : "warn"],
    ["Net Margin ≥ 10%", `${fmtNum(f.net_margin_pct)}%`, (f.net_margin_pct || 0) >= 10 ? "pass" : (f.net_margin_pct || 0) > 0 ? "warn" : "fail"],
    ["P/E Reasonable (0–20x)", `${fmtNum(f.pe, 1)}x`, f.pe > 0 && f.pe <= 20 ? "pass" : "warn"],
  ];
  $("ts-checks").innerHTML = checks.map(([lbl, val, cls]) => `
    <div class="check-row">
      <span>${esc(lbl)}</span>
      <span class="pill ${cls} mono">${esc(val)}</span>
    </div>`).join("");

  // DuPont + Operating Drag
  const impliedEqMult = 1 + Math.max(0, f.debt_to_equity || 0);
  const impliedTurn = f.net_margin_pct && f.roa_pct ? f.roa_pct / f.net_margin_pct : f.asset_turnover;
  const opDrag = f.gross_margin_pct && f.net_margin_pct != null ? (1 - f.net_margin_pct / f.gross_margin_pct) * 100 : null;
  $("ts-dupont").innerHTML = `
    <div class="check-row"><span>DuPont ROE ≈ Net Margin × Turn × (1+D/E)</span><strong class="mono">${fmtNum(f.roe_pct)}%</strong></div>
    <div class="check-row"><span>Implied Asset Turnover (ROA/NM)</span><strong class="mono">${fmtNum(impliedTurn, 2)}x</strong></div>
    <div class="check-row"><span>Equity Multiplier (1 + D/E)</span><strong class="mono">${fmtNum(impliedEqMult, 2)}x</strong></div>
    <div class="check-row"><span>Operating &amp; Tax Drag (1 − NM/GM)</span><strong class="mono">${opDrag != null ? fmtNum(opDrag, 1) + "%" : "—"}</strong></div>`;

  // Peer Radar
  const chPeer = getChart("chart-peer");
  if (chPeer) {
    const compareList = [f.ticker, ...PEERS.filter((p) => p !== f.ticker)].slice(0, 3);
    const seriesData = compareList.map((tk) => {
      const p = getFirm(tk);
      return p ? { name: tk, value: computeSnowflake(p) } : null;
    }).filter(Boolean);
    chPeer.setOption({
      tooltip: {},
      legend: { bottom: 0, textStyle: { color: c.mut, fontSize: 11 } },
      radar: {
        indicator: [
          { name: "Prof", max: 6 }, { name: "Margin", max: 6 }, { name: "Health", max: 6 },
          { name: "Eff", max: 6 }, { name: "Val", max: 6 },
        ],
        axisName: { color: c.mut, fontSize: 10 },
        splitLine: { lineStyle: { color: c.grid } },
      },
      series: [{ type: "radar", data: seriesData }],
    }, true);
  }
}

$("peer-add")?.addEventListener("click", () => {
  const tk = ($("peer-input")?.value || "").trim().toUpperCase();
  if (tk && getFirm(tk) && !PEERS.includes(tk)) { PEERS = [tk, ...PEERS].slice(0, 2); renderTearsheet(); }
  if ($("peer-input")) $("peer-input").value = "";
});
$("peer-clear")?.addEventListener("click", () => { PEERS = []; renderTearsheet(); });
$("ts-print")?.addEventListener("click", () => window.print());
$("ts-ask-ai")?.addEventListener("click", () => { switchWorkbench("ai"); $("workbench")?.scrollIntoView({ behavior: "smooth" }); });

/* ---------------- Layer 4: Two-Tier Quant & ML Studio ---------------- */
function switchWorkspace(ws) {
  $("ws-a-btn")?.classList.toggle("active", ws === "a");
  $("ws-b-btn")?.classList.toggle("active", ws === "b");
  $("ws-a-panel")?.classList.toggle("hidden", ws !== "a");
  $("ws-b-panel")?.classList.toggle("hidden", ws !== "b");
  if (ws === "b") renderWorkspaceB();
  setTimeout(resizeAllCharts, 50);
}
$("ws-a-btn")?.addEventListener("click", () => switchWorkspace("a"));
$("ws-b-btn")?.addEventListener("click", () => switchWorkspace("b"));

function switchMod(mod) {
  document.querySelectorAll("#ws-a-tabs button").forEach((b) => b.classList.toggle("on", b.dataset.mod === mod));
  document.querySelectorAll(".mod-pane").forEach((p) => p.classList.toggle("hidden", p.id !== `mod-${mod}`));
  renderActiveModCharts();
  setTimeout(resizeAllCharts, 50);
}
document.querySelectorAll("#ws-a-tabs button").forEach((b) => b.addEventListener("click", () => switchMod(b.dataset.mod)));

function renderActiveModCharts() {
  renderDCF();
  renderAltman();
  renderSharpe();
  renderKMeans();
  renderIsoForest();
  renderShap();
}

function preloadDCF(f) {
  if (!f) return;
  if (f.shares_millions && $("dcf-shares")) $("dcf-shares").value = Math.round(f.shares_millions);
  renderDCF();
}

function renderDCF() {
  const fcf0 = +($("dcf-fcf")?.value || 6500);
  const g5 = +($("dcf-g5")?.value || 8) / 100;
  const wacc = +($("dcf-wacc")?.value || 11) / 100;
  const gt = +($("dcf-gt")?.value || 3) / 100;
  const shares = Math.max(1, +($("dcf-shares")?.value || 2089));
  const c = chartColors();

  if (wacc <= gt) {
    if ($("dcf-ev-pill")) $("dcf-ev-pill").textContent = "WACC must > g";
    return;
  }
  const years = [1, 2, 3, 4, 5];
  const pvs = years.map((t) => (fcf0 * Math.pow(1 + g5, t)) / Math.pow(1 + wacc, t));
  const fcf5 = fcf0 * Math.pow(1 + g5, 5);
  const tvPv = (fcf5 * (1 + gt)) / ((wacc - gt) * Math.pow(1 + wacc, 5));
  const ev = pvs.reduce((s, v) => s + v, 0) + tvPv;
  const intrinsic = (ev * 1e9) / (shares * 1e6);
  $("dcf-ev-pill").textContent = `EV: ${(ev / 1000).toFixed(1)} Tn VND (${Math.round(intrinsic).toLocaleString()} VND/sh)`;

  const firm = getFirm(ACTIVE_TICKER);
  if (firm?.market_cap_trillion_vnd) {
    const mos = ((ev / 1000 - firm.market_cap_trillion_vnd) / (ev / 1000)) * 100;
    $("dcf-mos-pill").textContent = `MoS vs Cap: ${mos.toFixed(1)}%`;
  }

  getChart("chart-dcf-bar")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    grid: { left: 55, right: 20, top: 20, bottom: 30 },
    xAxis: { type: "category", data: ["PV Y1", "PV Y2", "PV Y3", "PV Y4", "PV Y5", "PV Terminal"], axisLabel: { color: c.mut } },
    yAxis: { type: "value", name: "Bn VND", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    series: [{ type: "bar", data: [...pvs, tvPv].map((v) => Math.round(v)), itemStyle: { color: "#0EA5E9" } }],
  });

  const waccs = [wacc - 0.02, wacc - 0.01, wacc, wacc + 0.01, wacc + 0.02];
  const gts = [gt - 0.01, gt - 0.005, gt, gt + 0.005, gt + 0.01];
  const heat = [];
  waccs.forEach((w, i) => gts.forEach((g, j) => {
    const val = w > g ? years.reduce((s, t) => s + (fcf0 * Math.pow(1 + g5, t)) / Math.pow(1 + w, t), 0) + (fcf5 * (1 + g)) / ((w - g) * Math.pow(1 + w, 5)) : 0;
    heat.push([j, i, Math.round((val * 1e9) / (shares * 1e6) / 1000)]);
  }));
  getChart("chart-dcf-heat")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { formatter: (p) => `${p.value[2]}k VND/share` },
    grid: { left: 65, right: 20, top: 20, bottom: 40 },
    xAxis: { type: "category", data: gts.map((g) => (g * 100).toFixed(1) + "%"), name: "g", axisLabel: { color: c.mut } },
    yAxis: { type: "category", data: waccs.map((w) => (w * 100).toFixed(1) + "%"), name: "WACC", axisLabel: { color: c.mut } },
    visualMap: { min: 10, max: 120, show: false, inRange: { color: ["#1E293B", "#0EA5E9", "#10B981"] } },
    series: [{ type: "heatmap", data: heat, label: { show: true, color: "#fff", formatter: (p) => p.value[2] + "k" } }],
  });
}
$("dcf-calc")?.addEventListener("click", renderDCF);

function renderAltman() {
  const note = BUNDLE?.analytics?.altman_note;
  if ($("altman-caveat")) {
    $("altman-caveat").textContent = note?.reason || "Banks & financial institutions are excluded from Altman Z''-Score.";
  }
  const x1 = +($("alt-x1")?.value || 0), x2 = +($("alt-x2")?.value || 0), x3 = +($("alt-x3")?.value || 0), x4 = +($("alt-x4")?.value || 0);
  const contribs = [3.25, 6.56 * x1, 3.26 * x2, 6.72 * x3, 1.05 * x4];
  const z = contribs.reduce((s, v) => s + v, 0);
  const zone = z > 2.6 ? "Safe Zone (>2.6)" : z >= 1.1 ? "Grey Zone (1.1–2.6)" : "Distress (<1.1)";
  $("alt-zone-pill").textContent = `Z'' = ${z.toFixed(2)} · ${zone}`;
  const c = chartColors();
  getChart("chart-altman-gauge")?.setOption({
    series: [{
      type: "gauge", min: 0, max: 10,
      axisLine: { lineStyle: { width: 16, color: [[0.11, "#EF4444"], [0.26, "#F59E0B"], [1, "#10B981"]] } },
      detail: { valueAnimation: true, formatter: "{value}", color: c.fg, fontSize: 22 },
      data: [{ value: +z.toFixed(2), name: "Z''-Score" }],
    }],
  });
  getChart("chart-altman-bars")?.setOption({
    textStyle: { color: c.fg },
    grid: { left: 70, right: 20, top: 20, bottom: 30 },
    xAxis: { type: "value", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    yAxis: { type: "category", data: ["Const", "6.56·X₁", "3.26·X₂", "6.72·X₃", "1.05·X₄"], axisLabel: { color: c.mut } },
    series: [{ type: "bar", data: contribs.map((v) => +v.toFixed(2)), itemStyle: { color: "#6366F1" } }],
  });
}
$("alt-calc")?.addEventListener("click", renderAltman);

function populateSharpeSelect() {
  const sh = BUNDLE?.analytics?.sharpe_history;
  const sel = $("sharpe-ticker-sel");
  if (!sel || !sh?.curve_tickers) return;
  sel.innerHTML = sh.curve_tickers.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join("");
  if (sh.curve_tickers.includes(ACTIVE_TICKER)) sel.value = ACTIVE_TICKER;
}

function renderSharpe() {
  const sh = BUNDLE?.analytics?.sharpe_history;
  if (!sh || sh.status !== "verified") return;
  const tk = $("sharpe-ticker-sel")?.value || sh.curve_tickers?.[0];
  const row = (sh.summary_top80 || []).find((r) => r.ticker === tk) || sh.summary_top80?.[0];
  if (row) {
    $("sharpe-val-pill").textContent = `Sharpe: ${fmtNum(row.sharpe, 2)}`;
    $("sortino-val-pill").textContent = `Sortino: ${fmtNum(row.sortino, 2)}`;
    $("mdd-val-pill").textContent = `MaxDD: ${fmtNum(row.max_drawdown_pct, 1)}%`;
  }
  const c = chartColors();
  const curve = sh.curves?.[tk] || [];
  getChart("chart-sharpe-curve")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    grid: { left: 50, right: 20, top: 24, bottom: 30 },
    xAxis: { type: "category", data: curve.map((p) => p[0]), axisLabel: { color: c.mut } },
    yAxis: { type: "value", name: "Cum %", axisLabel: { color: c.mut, formatter: (v) => (v * 100).toFixed(0) + "%" }, splitLine: { lineStyle: { color: c.grid } } },
    series: [{ name: tk, type: "line", showSymbol: false, data: curve.map((p) => p[1]), lineStyle: { width: 2.5, color: "#10B981" }, areaStyle: { color: "rgba(16,185,129,0.15)" } }],
  });
  getChart("chart-sharpe-scatter")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { formatter: (p) => `${p.data[2]}: Vol ${p.data[0]}% · Ret ${p.data[1]}% · Sharpe ${p.data[3]}` },
    grid: { left: 50, right: 20, top: 24, bottom: 35 },
    xAxis: { type: "value", name: "Ann Vol %", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    yAxis: { type: "value", name: "Ann Ret %", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    series: [{
      type: "scatter",
      symbolSize: 8,
      data: (sh.summary_top80 || []).map((r) => [r.ann_vol_pct, r.ann_return_pct, r.ticker, r.sharpe]),
      itemStyle: { color: (p) => (p.data[2] === tk ? "#F59E0B" : "#0EA5E9") },
    }],
  });
}
$("sharpe-ticker-sel")?.addEventListener("change", renderSharpe);
$("sharpe-custom-btn")?.addEventListener("click", () => {
  const raw = ($("sharpe-custom-csv")?.value || "").split(/[\s,;]+/).map(Number).filter((v) => Number.isFinite(v) && v > 0);
  if (raw.length < 5) { $("sharpe-custom-out").textContent = "Need >= 5 valid closing prices."; return; }
  const rets = raw.slice(1).map((p, i) => p / raw[i] - 1);
  const mu = rets.reduce((s, r) => s + r, 0) / rets.length;
  const sd = Math.sqrt(rets.reduce((s, r) => s + Math.pow(r - mu, 2), 0) / Math.max(1, rets.length - 1));
  const annMu = mu * 252, annSd = sd * Math.sqrt(252);
  $("sharpe-custom-out").textContent = `n=${rets.length} returns | Ann Ret ${(annMu * 100).toFixed(2)}% | Ann Vol ${(annSd * 100).toFixed(2)}% | Sharpe (Rf=3%): ${((annMu - 0.03) / (annSd || 1)).toFixed(3)}`;
});

/* K-Means + PCA 2D */
function renderKMeans() {
  const km = BUNDLE?.analytics?.kmeans;
  if (!km || km.status !== "verified") return;
  const reg = km.regimes?.[state.kmRegime];
  const kBlk = reg?.k?.[state.kmK];
  if (!reg || !kBlk) return;

  $("km-n-pill").textContent = `n = ${reg.n}`;
  $("km-sil-pill").textContent = `Silhouette = ${kBlk.silhouette}`;
  const evr = reg.pca_explained_variance_ratio || [0, 0];
  $("km-var-pill").textContent = `PCA Var = ${((evr[0] + evr[1]) * 100).toFixed(1)}%`;

  const palette = ["#0EA5E9", "#10B981", "#F59E0B", "#EF4444"];
  const c = chartColors();
  const series = [];
  for (let cl = 0; cl < +state.kmK; cl++) {
    const pts = [];
    (reg.pca2d || []).forEach((xy, i) => {
      if (kBlk.labels[i] === cl) pts.push([xy[0], xy[1], reg.tickers[i]]);
    });
    series.push({ name: `Cluster ${cl}`, type: "scatter", symbolSize: 6, data: pts, itemStyle: { color: palette[cl % palette.length], opacity: 0.78 } });
  }
  getChart("chart-kmeans-pca")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { formatter: (p) => `${p.data[2]} (${p.seriesName})` },
    legend: { bottom: 0, textStyle: { color: c.mut } },
    grid: { left: 45, right: 20, top: 20, bottom: 45 },
    xAxis: { type: "value", name: `PC1 (${(evr[0] * 100).toFixed(1)}%)`, axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    yAxis: { type: "value", name: `PC2 (${(evr[1] * 100).toFixed(1)}%)`, axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    series,
  }, true);

  const profs = kBlk.cluster_profiles || [];
  getChart("chart-kmeans-prof")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    legend: { bottom: 0, textStyle: { color: c.mut } },
    grid: { left: 45, right: 20, top: 20, bottom: 45 },
    xAxis: { type: "category", data: profs.map((p) => `C${p.cluster} (n=${p.count})`), axisLabel: { color: c.mut } },
    yAxis: { type: "value", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    series: [
      { name: "Median ROE%", type: "bar", data: profs.map((p) => p.roe_pct), itemStyle: { color: "#0EA5E9" } },
      { name: "Median ROA%", type: "bar", data: profs.map((p) => p.roa_pct), itemStyle: { color: "#10B981" } },
    ],
  }, true);

  $("km-takeaway").textContent = state.kmRegime === "non_financial"
    ? `Chế độ Phi tài chính (n=${reg.n}) loại trừ ${km.n_all - km.n_non_financial} ngân hàng/tài chính có đòn bẩy đặc thù, Silhouette K=${state.kmK} đạt ${kBlk.silhouette}.`
    : `Toàn thị trường (n=${reg.n}) đạt Silhouette ${kBlk.silhouette} ở K=${state.kmK}. Chuyển sang "Non-Financials Only" để tách tác động đòn bẩy ngân hàng.`;
}
$("km-reg-all")?.addEventListener("click", () => { state.kmRegime = "all"; $("km-reg-all").classList.add("on"); $("km-reg-nonfin").classList.remove("on"); renderKMeans(); });
$("km-reg-nonfin")?.addEventListener("click", () => { state.kmRegime = "non_financial"; $("km-reg-nonfin").classList.add("on"); $("km-reg-all").classList.remove("on"); renderKMeans(); });
$("km-k3")?.addEventListener("click", () => { state.kmK = "3"; $("km-k3").classList.add("on"); $("km-k4").classList.remove("on"); renderKMeans(); });
$("km-k4")?.addEventListener("click", () => { state.kmK = "4"; $("km-k4").classList.add("on"); $("km-k3").classList.remove("on"); renderKMeans(); });

/* Isolation Forest */
function renderIsoForest() {
  const iso = BUNDLE?.analytics?.isolation_forest;
  if (!iso || iso.status !== "verified") return;
  $("iso-n-pill").textContent = `n = ${iso.n}`;
  $("iso-score-pill").textContent = `Mean Score = ${iso.mean_anomaly_score}`;
  const c = chartColors();
  const entries = Object.entries(iso.mean_abs_z_drivers || {}).sort((a, b) => a[1] - b[1]);
  getChart("chart-iso-z")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    grid: { left: 115, right: 25, top: 20, bottom: 30 },
    xAxis: { type: "value", name: "Mean |Z|", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    yAxis: { type: "category", data: entries.map((e) => e[0]), axisLabel: { color: c.mut, fontSize: 11 } },
    series: [{ type: "bar", data: entries.map((e) => e[1]), itemStyle: { color: "#EF4444" } }],
  });

  const tbody = document.querySelector("#iso-table tbody");
  if (tbody) {
    tbody.innerHTML = (iso.top_anomaly_tickers || []).map((tk, i) => {
      const f = getFirm(tk) || {};
      return `<tr data-tk="${esc(tk)}">
        <td class="mono">${i + 1}</td>
        <td><strong class="mono">${esc(tk)}</strong></td>
        <td style="max-width:170px;overflow:hidden;text-overflow:ellipsis;">${esc(f.company_name || "—")}</td>
        <td>${esc(f.regime || "—")}</td>
        <td class="num mono">${fmtNum(f.roe_pct)}%</td>
        <td class="num mono">${fmtNum(f.debt_to_equity, 2)}x</td>
      </tr>`;
    }).join("");
    tbody.querySelectorAll("tr").forEach((tr) => tr.addEventListener("click", () => selectTicker(tr.dataset.tk, true)));
  }
  $("iso-takeaway").textContent = iso.note || "";
}

/* TreeSHAP */
function populateShapSelect() {
  const sp = BUNDLE?.analytics?.shap_profitability;
  const sel = $("shap-ticker-sel");
  if (!sel || !sp?.per_ticker_top40) return;
  sel.innerHTML = sp.per_ticker_top40.map((r) => `<option value="${esc(r.ticker)}">${esc(r.ticker)} (Pred ROE ${r.prediction_pct}%)</option>`).join("");
}

function renderShap() {
  const sp = BUNDLE?.analytics?.shap_profitability;
  if (!sp || sp.status !== "verified") return;
  $("shap-exp-pill").textContent = sp.explainer || "tree_explainer";
  $("shap-r2-pill").textContent = `5-Fold CV R² = ${sp.cv_r2_mean}`;
  $("shap-mae-pill").textContent = `CV MAE = ${sp.cv_mae_mean}%`;
  const c = chartColors();

  const entries = Object.entries(sp.permutation_importance_mean || {}).sort((a, b) => a[1] - b[1]);
  getChart("chart-shap-global")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    grid: { left: 115, right: 25, top: 20, bottom: 30 },
    xAxis: { type: "value", name: "Perm Imp", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    yAxis: { type: "category", data: entries.map((e) => e[0]), axisLabel: { color: c.mut, fontSize: 11 } },
    series: [{ type: "bar", data: entries.map((e) => e[1]), itemStyle: { color: "#0EA5E9" } }],
  });

  const tk = $("shap-ticker-sel")?.value || sp.per_ticker_top40?.[0]?.ticker;
  const rec = (sp.per_ticker_top40 || []).find((r) => r.ticker === tk) || sp.per_ticker_top40?.[0];
  if (rec) {
    const loc = Object.entries(rec.contributions || {}).sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]));
    getChart("chart-shap-local")?.setOption({
      textStyle: { color: c.fg },
      tooltip: { trigger: "axis" },
      title: { text: `${rec.ticker} SHAP (Pred ${rec.prediction_pct}%)`, left: "center", textStyle: { color: c.mut, fontSize: 12 } },
      grid: { left: 115, right: 25, top: 32, bottom: 30 },
      xAxis: { type: "value", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
      yAxis: { type: "category", data: loc.map((e) => e[0]), axisLabel: { color: c.mut, fontSize: 11 } },
      series: [{ type: "bar", data: loc.map((e) => ({ value: e[1], itemStyle: { color: e[1] >= 0 ? "#10B981" : "#EF4444" } })) }],
    });
  }
  $("shap-takeaway").textContent = sp.note || "";
}
$("shap-ticker-sel")?.addEventListener("change", renderShap);

/* Workspace B: Annual Panel */
function renderWorkspaceB() {
  const panel = BUNDLE?.analytics?.panel_annual_sector || [];
  if ($("panel-note-lbl")) $("panel-note-lbl").textContent = BUNDLE?.analytics?.panel_meta?.note || "";
  const metric = $("panel-metric-sel")?.value || "roe_pct";
  const years = [...new Set(panel.map((r) => r.year))].sort();
  const groups = [...new Set(panel.map((r) => r.sector))].sort();
  const c = chartColors();
  getChart("chart-panel-trends")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    legend: { bottom: 0, textStyle: { color: c.mut, fontSize: 11 } },
    grid: { left: 50, right: 20, top: 20, bottom: 55 },
    xAxis: { type: "category", data: years, axisLabel: { color: c.mut } },
    yAxis: { type: "value", axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    series: groups.map((g) => ({
      name: g, type: "line",
      data: years.map((y) => panel.find((r) => r.year === y && r.sector === g)?.[metric] ?? null),
    })),
  }, true);

  if (CROSS_ML && $("cross-ml-status")) {
    $("cross-ml-status").textContent = `Cross-Dataset ML loaded (${Object.keys(CROSS_ML).length} blocks).`;
  }
}
$("panel-metric-sel")?.addEventListener("change", renderWorkspaceB);

/* ---------------- Layer 5: DuckDB-Wasm SQL & Zero-Secret Gemini AI ---------------- */
function switchWorkbench(tab) {
  $("wb-tab-sql")?.classList.toggle("on", tab === "sql");
  $("wb-tab-ai")?.classList.toggle("on", tab === "ai");
  $("wb-sql-panel")?.classList.toggle("hidden", tab !== "sql");
  $("wb-ai-panel")?.classList.toggle("hidden", tab !== "ai");
  setTimeout(resizeAllCharts, 50);
}
$("wb-tab-sql")?.addEventListener("click", () => switchWorkbench("sql"));
$("wb-tab-ai")?.addEventListener("click", () => switchWorkbench("ai"));

const SQL_TEMPLATES = [
  ["Top 20 Non-Financial ROE", "SELECT ticker, exchange, regime, roe_pct, roa_pct, debt_to_equity, market_cap_trillion_vnd FROM universe_ratios WHERE regime = 'Non-Financials' AND roe_pct > 20 ORDER BY roe_pct DESC LIMIT 20;"],
  ["Exchange × Regime Panel", "SELECT year, exchange, regime, firms, roe_pct, roa_pct, debt_to_equity FROM panel_annual_sector ORDER BY year DESC, exchange;"],
  ["Top 20 Risk-Adjusted Sharpe", "SELECT ticker, company_name, ann_return_pct, ann_vol_pct, sharpe, sortino, max_drawdown_pct FROM sharpe_summary ORDER BY sharpe DESC LIMIT 20;"],
  ["Exchange Summary", "SELECT exchange, companies, market_cap_trillion_vnd, top_sector FROM exchanges_summary;"],
];

function initSQLWorkbench() {
  const a = BUNDLE?.analytics || {};
  state.sqlTables = {
    universe_ratios: a.universe_ratios || [],
    panel_annual_sector: a.panel_annual_sector || [],
    sharpe_summary: a.sharpe_history?.summary_top80 || [],
    exchanges_summary: BUNDLE?.exchanges_summary || [],
    sector_distribution: BUNDLE?.sector_distribution || [],
    regional_clusters: BUNDLE?.regional_clusters || [],
  };
  renderSchemaList();
  const tplBox = $("sql-templates");
  if (tplBox) {
    tplBox.innerHTML = SQL_TEMPLATES.map(([lbl, sql], i) => `<button type="button" class="chip-btn" data-tpli="${i}" style="justify-content:flex-start;border-radius:8px;">${esc(lbl)}</button>`).join("");
    tplBox.querySelectorAll("button").forEach((b) => {
      b.addEventListener("click", () => {
        $("sql-editor").value = SQL_TEMPLATES[+b.dataset.tpli][1];
        runSQL();
      });
    });
  }
  runSQL();
}

function renderSchemaList() {
  const box = $("sql-schema-list");
  if (!box) return;
  box.innerHTML = Object.entries(state.sqlTables).map(([k, rows]) => `<div><code class="mono">${esc(k)}</code> (${rows.length})</div>`).join("");
}

/* Lightweight deterministic client-side SQL evaluator (SELECT / FROM / WHERE / ORDER BY / LIMIT) */
function evalClientSQL(query) {
  const q = query.trim().replace(/;+\s*$/, "");
  const m = q.match(/^SELECT\s+([\s\S]+?)\s+FROM\s+([a-zA-Z0-9_]+)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\d+))?$/i);
  if (!m) throw new Error("Client SQL supports: SELECT cols FROM table [WHERE ...] [ORDER BY ...] [LIMIT n]");
  const [, selCols, tblName, whereClause, orderClause, limitStr] = m;
  let rows = [...(state.sqlTables[tblName] || [])];
  if (!state.sqlTables[tblName]) throw new Error(`Unknown table: ${tblName}`);

  if (whereClause) {
    const conds = whereClause.split(/\s+AND\s+/i);
    rows = rows.filter((r) => conds.every((c) => {
      const p = c.trim().match(/^([a-zA-Z0-9_]+)\s*(=|!=|<>|>=|<=|>|<)\s*(.+)$/);
      if (!p) return true;
      const [, col, op, rawVal] = p;
      const val = rawVal.replace(/^['"]|['"]$/g, "");
      const numVal = Number(val);
      const cell = r[col];
      const cmp = !Number.isNaN(numVal) && rawVal.trim()[0] !== "'" && rawVal.trim()[0] !== '"' ? numVal : val;
      if (op === "=") return cell == cmp;
      if (op === "!=" || op === "<>") return cell != cmp;
      if (op === ">") return Number(cell) > Number(cmp);
      if (op === "<") return Number(cell) < Number(cmp);
      if (op === ">=") return Number(cell) >= Number(cmp);
      if (op === "<=") return Number(cell) <= Number(cmp);
      return true;
    }));
  }
  if (orderClause) {
    const parts = orderClause.split(",").map((s) => s.trim().split(/\s+/));
    rows.sort((a, b) => {
      for (const [col, dir] of parts) {
        const d = /^desc$/i.test(dir || "") ? -1 : 1;
        const va = a[col], vb = b[col];
        if (va === vb) continue;
        if (va == null) return 1;
        if (vb == null) return -1;
        return typeof va === "number" && typeof vb === "number" ? d * (va - vb) : d * String(va).localeCompare(String(vb));
      }
      return 0;
    });
  }
  if (limitStr) rows = rows.slice(0, +limitStr);
  const cols = selCols.trim() === "*" ? Object.keys(rows[0] || {}) : selCols.split(",").map((c) => c.trim().split(/\s+AS\s+/i).pop().trim());
  return { cols, rows: rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))) };
}

function runSQL() {
  const sql = $("sql-editor")?.value || "";
  try {
    const { cols, rows } = evalClientSQL(sql);
    state.sqlLastRows = rows;
    $("sql-status").textContent = `${rows.length} rows`;
    $("sql-out-tbl").innerHTML = rows.length
      ? `<table class="vf-table"><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${cols.map((c) => `<td class="mono">${esc(r[c] ?? "")}</td>`).join("")}</tr>`).join("")}</tbody></table>`
      : `<div style="padding:12px;color:var(--mut);">0 rows</div>`;
    renderSQLChart(cols, rows);
  } catch (err) {
    $("sql-status").textContent = err.message;
  }
}

function renderSQLChart(cols, rows) {
  if (!rows.length || cols.length < 2) return;
  const xCol = cols[0];
  const yCol = cols.find((c, i) => i > 0 && typeof rows[0][c] === "number") || cols[1];
  const c = chartColors();
  getChart("sql-out-chart")?.setOption({
    textStyle: { color: c.fg },
    tooltip: { trigger: "axis" },
    grid: { left: 55, right: 20, top: 20, bottom: 45 },
    xAxis: { type: "category", data: rows.slice(0, 30).map((r) => r[xCol]), axisLabel: { color: c.mut, rotate: 20 } },
    yAxis: { type: "value", name: yCol, axisLabel: { color: c.mut }, splitLine: { lineStyle: { color: c.grid } } },
    series: [{ type: "bar", data: rows.slice(0, 30).map((r) => r[yCol]), itemStyle: { color: "#0EA5E9" } }],
  }, true);
}

$("sql-run")?.addEventListener("click", runSQL);
$("sql-editor")?.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") { e.preventDefault(); runSQL(); } });
$("sql-view-tbl")?.addEventListener("click", () => { $("sql-view-tbl").classList.add("on"); $("sql-view-chart").classList.remove("on"); $("sql-out-tbl").classList.remove("hidden"); $("sql-out-chart").classList.add("hidden"); });
$("sql-view-chart")?.addEventListener("click", () => { $("sql-view-chart").classList.add("on"); $("sql-view-tbl").classList.remove("on"); $("sql-out-chart").classList.remove("hidden"); $("sql-out-tbl").classList.add("hidden"); setTimeout(resizeAllCharts, 40); });
$("sql-exp-csv")?.addEventListener("click", () => {
  if (!state.sqlLastRows.length) return;
  const cols = Object.keys(state.sqlLastRows[0]);
  const csv = [cols.join(","), ...state.sqlLastRows.map((r) => cols.map((c) => `"${String(r[c] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
  downloadBlob(csv, "vietfin_sql_result.csv", "text/csv;charset=utf-8");
});
$("sql-exp-json")?.addEventListener("click", () => downloadBlob(JSON.stringify(state.sqlLastRows, null, 2), "vietfin_sql_result.json", "application/json"));

const dz = $("sql-dropzone");
dz?.addEventListener("click", () => $("sql-file-input")?.click());
dz?.addEventListener("dragover", (e) => { e.preventDefault(); dz.classList.add("over"); });
dz?.addEventListener("dragleave", () => dz.classList.remove("over"));
dz?.addEventListener("drop", (e) => { e.preventDefault(); dz.classList.remove("over"); handleLocalFile(e.dataTransfer.files[0]); });
$("sql-file-input")?.addEventListener("change", (e) => handleLocalFile(e.target.files[0]));

function handleLocalFile(file) {
  if (!file) return;
  const name = file.name.replace(/\.[^.]+$/, "").replace(/[^a-zA-Z0-9_]/g, "_");
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const txt = String(reader.result || "");
      let rows = [];
      if (file.name.endsWith(".json")) rows = JSON.parse(txt);
      else if (file.name.endsWith(".csv")) {
        const lines = txt.trim().split(/\r?\n/);
        const hdr = lines[0].split(",").map((s) => s.trim().replace(/^"|"$/g, ""));
        rows = lines.slice(1).map((ln) => {
          const vals = ln.split(",");
          return Object.fromEntries(hdr.map((h, i) => [h, Number.isFinite(+vals[i]) && vals[i] !== "" ? +vals[i] : vals[i]]));
        });
      }
      if (Array.isArray(rows) && rows.length) {
        state.sqlTables[name] = rows;
        renderSchemaList();
        $("sql-editor").value = `SELECT * FROM ${name} LIMIT 20;`;
        runSQL();
      }
    } catch (err) { $("sql-status").textContent = err.message; }
  };
  reader.readAsText(file);
}

/* Zero-Secret Gemini AI Advisor (sessionStorage only) */
function updateAIContext() {
  const f = getFirm(ACTIVE_TICKER);
  if (!f) return;
  if ($("ai-ctx-ticker")) $("ai-ctx-ticker").textContent = f.ticker;
  if ($("ai-ctx-preview")) $("ai-ctx-preview").textContent = JSON.stringify(f, null, 2);
}

$("ai-save-cfg")?.addEventListener("click", () => {
  try {
    sessionStorage.setItem("vf_proxy", $("ai-proxy")?.value.trim() || "");
    sessionStorage.setItem("vf_gkey", $("ai-key")?.value.trim() || "");
    $("ai-answer").textContent = "Session config saved (sessionStorage only; cleared on tab close).";
  } catch {}
});
$("ai-clear-cfg")?.addEventListener("click", () => {
  try { sessionStorage.removeItem("vf_proxy"); sessionStorage.removeItem("vf_gkey"); } catch {}
  if ($("ai-proxy")) $("ai-proxy").value = "";
  if ($("ai-key")) $("ai-key").value = "";
  $("ai-answer").textContent = "Session credentials cleared.";
});
document.querySelectorAll("[data-aip]").forEach((b) => b.addEventListener("click", () => { $("ai-prompt").value = b.dataset.aip; sendAI(); }));
$("ai-send")?.addEventListener("click", sendAI);

async function sendAI() {
  const q = ($("ai-prompt")?.value || "").trim();
  if (!q) return;
  const f = getFirm(ACTIVE_TICKER);
  const proxy = $("ai-proxy")?.value.trim() || sessionStorage.getItem("vf_proxy") || "";
  const key = $("ai-key")?.value.trim() || sessionStorage.getItem("vf_gkey") || "";
  if (!proxy && !key) {
    $("ai-answer").textContent = "Chưa cấu hình Proxy URL hoặc Gemini BYOK Key (sessionStorage). Vui lòng nhập ở khung bên trái để gửi truy vấn.";
    return;
  }
  $("ai-answer").textContent = "Analyzing verified metrics...";
  const sysPrompt = `You are a quantitative financial analyst for VietFin Analytics. Answer strictly using ONLY the verified JSON data below. Never invent numbers.\n\nVERIFIED_COMPANY_JSON:\n${JSON.stringify(f)}\n\nQUESTION: ${q}`;
  try {
    let text = "";
    if (proxy) {
      const res = await fetch(proxy, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prompt: sysPrompt }) });
      const data = await res.json();
      text = data.text || data.answer || JSON.stringify(data);
    } else {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`;
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ contents: [{ parts: [{ text: sysPrompt }] }] }) });
      const data = await res.json();
      text = data?.candidates?.[0]?.content?.parts?.[0]?.text || JSON.stringify(data);
    }
    $("ai-answer").textContent = text;
  } catch (err) {
    $("ai-answer").textContent = `Request failed: ${err.message}`;
  }
}

/* ---------------- Layer 6: Medallion Stepper, 16 References & Citations ---------------- */
const ACADEMIC_REFS = [
  {
    id: "altman2005ems", topic: "corp_fin", role: "Altman Z'' / EM Score",
    apa: "Altman, E. I. (2005). An emerging market credit scoring system for corporate bonds. Emerging Markets Review, 6(4), 311–323. https://doi.org/10.1016/j.ememar.2005.09.007",
    url: "https://doi.org/10.1016/j.ememar.2005.09.007",
    bib: "@article{altman2005ems, author = {Altman, Edward I.}, title = {An emerging market credit scoring system for corporate bonds}, journal = {Emerging Markets Review}, volume = {6}, number = {4}, pages = {311--323}, year = {2005}, doi = {10.1016/j.ememar.2005.09.007}}",
  },
  {
    id: "altman2006corporate", topic: "corp_fin", role: "Distress & Bank Exclusion",
    apa: "Altman, E. I., & Hotchkiss, E. (2006). Corporate financial distress and bankruptcy: Predict and avoid bankruptcy, analyze and invest in distressed debt (3rd ed.). John Wiley & Sons.",
    url: "",
    bib: "@book{altman2006corporate, author = {Altman, Edward I. and Hotchkiss, Edith}, title = {Corporate Financial Distress and Bankruptcy: Predict and Avoid Bankruptcy, Analyze and Invest in Distressed Debt}, edition = {3rd}, publisher = {John Wiley \\& Sons}, address = {Hoboken, NJ}, year = {2006}, isbn = {978-0-471-69189-1}}",
  },
  {
    id: "altman2017international", topic: "corp_fin", role: "Cross-Country Z'' Benchmark",
    apa: "Altman, E. I., Iwanicz-Drozdowska, M., Laitinen, E. K., & Suvas, A. (2017). Financial distress prediction in an international context: A review and empirical analysis of Altman's Z-score model. Journal of International Financial Management & Accounting, 28(2), 131–171. https://doi.org/10.1111/jifm.12053",
    url: "https://doi.org/10.1111/jifm.12053",
    bib: "@article{altman2017international, author = {Altman, Edward I. and Iwanicz-Drozdowska, Ma{\\l}gorzata and Laitinen, Erkki K. and Suvas, Arto}, title = {Financial distress prediction in an international context: A review and empirical analysis of {Altman's} {Z-Score} model}, journal = {Journal of International Financial Management \\& Accounting}, volume = {28}, number = {2}, pages = {131--171}, year = {2017}, doi = {10.1111/jifm.12053}}",
  },
  {
    id: "athey2019grf", topic: "causal_xai", role: "Generalized Random Forests / CATE",
    apa: "Athey, S., Tibshirani, J., & Wager, S. (2019). Generalized random forests. The Annals of Statistics, 47(2), 1148–1178. https://doi.org/10.1214/18-AOS1709",
    url: "https://doi.org/10.1214/18-AOS1709",
    bib: "@article{athey2019grf, author = {Athey, Susan and Tibshirani, Julie and Wager, Stefan}, title = {Generalized random forests}, journal = {The Annals of Statistics}, volume = {47}, number = {2}, pages = {1148--1178}, year = {2019}, doi = {10.1214/18-AOS1709}}",
  },
  {
    id: "benzarti2020vat", topic: "vat_complexity", role: "Asymmetric VAT Pass-Through",
    apa: "Benzarti, Y., Carloni, D., Harju, J., & Kosonen, T. (2020). What goes up may not come down: Asymmetric incidence of value-added taxes. Journal of Political Economy, 128(12), 4438–4474. https://doi.org/10.1086/710558",
    url: "https://doi.org/10.1086/710558",
    bib: "@article{benzarti2020vat, author = {Benzarti, Youssef and Carloni, Dorian and Harju, Jarkko and Kosonen, Tuomas}, title = {What goes up may not come down: Asymmetric incidence of value-added taxes}, journal = {Journal of Political Economy}, volume = {128}, number = {12}, pages = {4438--4474}, year = {2020}, doi = {10.1086/710558}}",
  },
  {
    id: "bustos2026harvard", topic: "vat_complexity", role: "Harvard Growth Lab Trade Data",
    apa: "Bustos, S., et al. (2026). Tackling discrepancies in trade data: The Harvard Growth Lab international trade datasets. Scientific Data, 13, 170. https://doi.org/10.1038/s41597-025-06488-2",
    url: "https://doi.org/10.1038/s41597-025-06488-2",
    bib: "@article{bustos2026harvard, author = {Bustos, Sebasti{\\'a}n and others}, title = {Tackling discrepancies in trade data: The {Harvard Growth Lab} international trade datasets}, journal = {Scientific Data}, volume = {13}, pages = {170}, year = {2026}, doi = {10.1038/s41597-025-06488-2}}",
  },
  {
    id: "callaway2021did", topic: "did", role: "Multi-Period DiD",
    apa: "Callaway, B., & Sant'Anna, P. H. C. (2021). Difference-in-differences with multiple time periods. Journal of Econometrics, 225(2), 200–230. https://doi.org/10.1016/j.jeconom.2020.12.001",
    url: "https://doi.org/10.1016/j.jeconom.2020.12.001",
    bib: "@article{callaway2021did, author = {Callaway, Brantly and Sant'Anna, Pedro H. C.}, title = {Difference-in-differences with multiple time periods}, journal = {Journal of Econometrics}, volume = {225}, number = {2}, pages = {200--230}, year = {2021}, doi = {10.1016/j.jeconom.2020.12.001}}",
  },
  {
    id: "chernozhukov2018dml", topic: "causal_xai", role: "Double/Debiased ML (EconML)",
    apa: "Chernozhukov, V., Chetverikov, D., Demirer, M., Duflo, E., Hansen, C., Newey, W., & Robins, J. (2018). Double/debiased machine learning for treatment and structural parameters. The Econometrics Journal, 21(1), C1–C68. https://doi.org/10.1111/ectj.12097",
    url: "https://doi.org/10.1111/ectj.12097",
    bib: "@article{chernozhukov2018dml, author = {Chernozhukov, Victor and Chetverikov, Denis and Demirer, Mert and Duflo, Esther and Hansen, Christian and Newey, Whitney and Robins, James}, title = {Double/debiased machine learning for treatment and structural parameters}, journal = {The Econometrics Journal}, volume = {21}, number = {1}, pages = {C1--C68}, year = {2018}, doi = {10.1111/ectj.12097}}",
  },
  {
    id: "goodmanbacon2021did", topic: "did", role: "TWFE Decomposition",
    apa: "Goodman-Bacon, A. (2021). Difference-in-differences with variation in treatment timing. Journal of Econometrics, 225(2), 254–277. https://doi.org/10.1016/j.jeconom.2021.03.014",
    url: "https://doi.org/10.1016/j.jeconom.2021.03.014",
    bib: "@article{goodmanbacon2021did, author = {Goodman-Bacon, Andrew}, title = {Difference-in-differences with variation in treatment timing}, journal = {Journal of Econometrics}, volume = {225}, number = {2}, pages = {254--277}, year = {2021}, doi = {10.1016/j.jeconom.2021.03.014}}",
  },
  {
    id: "hidalgo2009blocks", topic: "vat_complexity", role: "ECI / PCI Complexity Theory",
    apa: "Hidalgo, C. A., & Hausmann, R. (2009). The building blocks of economic complexity. Proceedings of the National Academy of Sciences, 106(26), 10570–10575. https://doi.org/10.1073/pnas.0900943106",
    url: "https://doi.org/10.1073/pnas.0900943106",
    bib: "@article{hidalgo2009blocks, author = {Hidalgo, C{\\'e}sar A. and Hausmann, Ricardo}, title = {The building blocks of economic complexity}, journal = {Proceedings of the National Academy of Sciences}, volume = {106}, number = {26}, pages = {10570--10575}, year = {2009}, doi = {10.1073/pnas.0900943106}}",
  },
  {
    id: "liu2008isolation", topic: "causal_xai", role: "Isolation Forest Anomaly Detection",
    apa: "Liu, F. T., Ting, K. M., & Zhou, Z.-H. (2008). Isolation forest. In 2008 Eighth IEEE International Conference on Data Mining (pp. 413–422). IEEE. https://doi.org/10.1109/ICDM.2008.17",
    url: "https://doi.org/10.1109/ICDM.2008.17",
    bib: "@inproceedings{liu2008isolation, author = {Liu, Fei Tony and Ting, Kai Ming and Zhou, Zhi-Hua}, title = {Isolation forest}, booktitle = {2008 Eighth IEEE International Conference on Data Mining}, pages = {413--422}, year = {2008}, doi = {10.1109/ICDM.2008.17}}",
  },
  {
    id: "lundberg2017shap", topic: "causal_xai", role: "SHAP Framework",
    apa: "Lundberg, S. M., & Lee, S.-I. (2017). A unified approach to interpreting model predictions. In Advances in Neural Information Processing Systems (Vol. 30, pp. 4765–4774). https://proceedings.neurips.cc/paper/2017/hash/8a20a8621978632d76c43dfd28b67767-Abstract.html",
    url: "https://proceedings.neurips.cc/paper/2017/hash/8a20a8621978632d76c43dfd28b67767-Abstract.html",
    bib: "@inproceedings{lundberg2017shap, author = {Lundberg, Scott M. and Lee, Su-In}, title = {A unified approach to interpreting model predictions}, booktitle = {Advances in Neural Information Processing Systems}, volume = {30}, pages = {4765--4774}, year = {2017}, url = {https://proceedings.neurips.cc/paper/2017/hash/8a20a8621978632d76c43dfd28b67767-Abstract.html}}",
  },
  {
    id: "lundberg2020treeshap", topic: "causal_xai", role: "TreeSHAP Exact Attribution",
    apa: "Lundberg, S. M., Erion, G., Chen, H., DeGrave, A., Prutkin, J. M., Nair, B., Katz, R., Himmelfarb, J., Bansal, N., & Lee, S.-I. (2020). From local explanations to global understanding with explainable AI for trees. Nature Machine Intelligence, 2(1), 56–67. https://doi.org/10.1038/s42256-019-0138-9",
    url: "https://doi.org/10.1038/s42256-019-0138-9",
    bib: "@article{lundberg2020treeshap, author = {Lundberg, Scott M. and Erion, Gabriel and Chen, Hugh and DeGrave, Alex and Prutkin, Jordan M. and Nair, Bala and Katz, Ronit and Himmelfarb, Jonathan and Bansal, Nisha and Lee, Su-In}, title = {From local explanations to global understanding with explainable {AI} for trees}, journal = {Nature Machine Intelligence}, volume = {2}, number = {1}, pages = {56--67}, year = {2020}, doi = {10.1038/s42256-019-0138-9}}",
  },
  {
    id: "rambachan2023honestdid", topic: "did", role: "HonestDiD Parallel Trends Sensitivity",
    apa: "Rambachan, A., & Roth, J. (2023). A more credible approach to parallel trends. The Review of Economic Studies, 90(5), 2555–2591. https://doi.org/10.1093/restud/rdad018",
    url: "https://doi.org/10.1093/restud/rdad018",
    bib: "@article{rambachan2023honestdid, author = {Rambachan, Ashesh and Roth, Jonathan}, title = {A more credible approach to parallel trends}, journal = {The Review of Economic Studies}, volume = {90}, number = {5}, pages = {2555--2591}, year = {2023}, doi = {10.1093/restud/rdad018}}",
  },
  {
    id: "roth2023trending", topic: "did", role: "Modern DiD Synthesis",
    apa: "Roth, J., Sant'Anna, P. H. C., Bilinski, A., & Poe, J. (2023). What's trending in difference-in-differences? A synthesis of the recent econometrics literature. Journal of Econometrics, 235(2), 2218–2244. https://doi.org/10.1016/j.jeconom.2023.03.008",
    url: "https://doi.org/10.1016/j.jeconom.2023.03.008",
    bib: "@article{roth2023trending, author = {Roth, Jonathan and Sant'Anna, Pedro H. C. and Bilinski, Alyssa and Poe, John}, title = {What's trending in difference-in-differences? A synthesis of the recent econometrics literature}, journal = {Journal of Econometrics}, volume = {235}, number = {2}, pages = {2218--2244}, year = {2023}, doi = {10.1016/j.jeconom.2023.03.008}}",
  },
  {
    id: "sun2021event", topic: "did", role: "Heterogeneous Event Study",
    apa: "Sun, L., & Abraham, S. (2021). Estimating dynamic treatment effects in event studies with heterogeneous treatment effects. Journal of Econometrics, 225(2), 175–199. https://doi.org/10.1016/j.jeconom.2020.09.006",
    url: "https://doi.org/10.1016/j.jeconom.2020.09.006",
    bib: "@article{sun2021event, author = {Sun, Liyang and Abraham, Sarah}, title = {Estimating dynamic treatment effects in event studies with heterogeneous treatment effects}, journal = {Journal of Econometrics}, volume = {225}, number = {2}, pages = {175--199}, year = {2021}, doi = {10.1016/j.jeconom.2020.09.006}}",
  },
];

let refTopic = "all";
let refFmt = "apa";

function renderReferences() {
  const listEl = $("ref-list");
  if (!listEl) return;
  const rows = refTopic === "all" ? ACADEMIC_REFS : ACADEMIC_REFS.filter((r) => r.topic === refTopic);
  listEl.innerHTML = rows.map((r) => {
    const body = refFmt === "apa"
      ? `<div style="font-size:12.5px;line-height:1.5;">${esc(r.apa)}${r.url ? ` <a href="${esc(r.url)}" target="_blank" rel="noopener">↗</a>` : ""}</div>`
      : `<pre class="mono" style="font-size:11px;margin:4px 0 0;white-space:pre-wrap;color:var(--mut);">${esc(r.bib)}</pre>`;
    return `
      <div style="border:1px solid var(--bd);background:var(--surf);border-radius:10px;padding:10px 12px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;flex-wrap:wrap;">
          <div style="display:flex;gap:6px;align-items:center;">
            <span class="pill">${esc(r.topic)}</span>
            <span class="pill pass">${esc(r.role)}</span>
          </div>
          <button type="button" class="ref-copy-one" data-refid="${esc(r.id)}" style="font-size:11.5px;padding:3px 8px;">${refFmt === "apa" ? "Copy APA" : "Copy BibTeX"}</button>
        </div>
        ${body}
      </div>`;
  }).join("");

  listEl.querySelectorAll(".ref-copy-one").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rec = ACADEMIC_REFS.find((x) => x.id === btn.dataset.refid);
      if (!rec) return;
      navigator.clipboard?.writeText(refFmt === "apa" ? rec.apa : rec.bib);
      btn.textContent = "Copied ✓";
      setTimeout(() => { btn.textContent = refFmt === "apa" ? "Copy APA" : "Copy BibTeX"; }, 1500);
    });
  });
}

document.querySelectorAll("#ref-filters [data-reftopic]").forEach((btn) => {
  btn.addEventListener("click", () => {
    refTopic = btn.dataset.reftopic;
    document.querySelectorAll("#ref-filters [data-reftopic]").forEach((b) => b.classList.toggle("active", b === btn));
    renderReferences();
  });
});
$("ref-fmt-apa")?.addEventListener("click", () => { refFmt = "apa"; $("ref-fmt-apa").classList.add("on"); $("ref-fmt-bib").classList.remove("on"); renderReferences(); });
$("ref-fmt-bib")?.addEventListener("click", () => { refFmt = "bib"; $("ref-fmt-bib").classList.add("on"); $("ref-fmt-apa").classList.remove("on"); renderReferences(); });
$("ref-copy-all")?.addEventListener("click", () => {
  const rows = refTopic === "all" ? ACADEMIC_REFS : ACADEMIC_REFS.filter((r) => r.topic === refTopic);
  navigator.clipboard?.writeText(rows.map((r) => r.bib).join("\n\n"));
  const btn = $("ref-copy-all");
  btn.textContent = "Copied!";
  setTimeout(() => { btn.textContent = "Copy All Filtered (.bib)"; }, 1500);
});

const MED_INFO = {
  bronze: "Bronze Layer: Immutable Parquet/JSON staging from vnstock/CafeF APIs preserving source_name, retrieved_at, and document_id.",
  silver: "Silver Layer: Deduplicated VAS-standardized statements (Thông tư 200/2014/TT-BTC), isolating RATIO_YEAR (quarter=5) vs RATIO_TTM.",
  gold: "Gold Layer: DuckDB OLAP tables (fact_ratio_summary 48,459 rows; fact_daily_prices 1.9M rows) exported via scripts/05_export_web_bundle.py (Pytest 28/28 passed).",
};
document.querySelectorAll("#med-stepper .step-card").forEach((el) => {
  el.addEventListener("click", () => {
    document.querySelectorAll("#med-stepper .step-card").forEach((c) => c.classList.remove("active"));
    el.classList.add("active");
    if ($("med-detail")) $("med-detail").textContent = MED_INFO[el.dataset.step] || "";
  });
});
$("copy-bib")?.addEventListener("click", () => {
  const txt = `@misc{truong2026vietfin,\n  author = {Truong, Nhat Duy},\n  title = {VietFin Analytics: Vietnamese Corporate Financial Intelligence Platform},\n  year = {2026},\n  url = {https://github.com/truong-nhat-duy/vietfin-analytics}\n}`;
  if ($("cite-box")) $("cite-box").textContent = txt;
  navigator.clipboard?.writeText(txt);
});
$("copy-apa")?.addEventListener("click", () => {
  const txt = `Truong, N. D. (2026). VietFin Analytics: Enterprise Corporate Financial Intelligence Platform for Vietnamese Equity Markets. GitHub. https://github.com/truong-nhat-duy/vietfin-analytics`;
  if ($("cite-box")) $("cite-box").textContent = txt;
  navigator.clipboard?.writeText(txt);
});

/* ---------------- Boot ---------------- */
async function boot() {
  try {
    const savedLang = localStorage.getItem("vf_lang");
    if (savedLang === "en" || savedLang === "vi") setLang(savedLang);
    const savedTheme = localStorage.getItem("vf_theme");
    if (savedTheme === "dark" || savedTheme === "light") htmlEl.setAttribute("data-theme", savedTheme);
  } catch {}
  try {
    if ($("ai-proxy")) $("ai-proxy").value = sessionStorage.getItem("vf_proxy") || "";
    if ($("ai-key")) $("ai-key").value = sessionStorage.getItem("vf_gkey") || "";
  } catch {}

  if ($("med-detail")) $("med-detail").textContent = MED_INFO.bronze;
  renderReferences();

  try {
    const res = await fetch("data/vietfin_bundle.json");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    BUNDLE = await res.json();
  } catch (err) {
    console.error("Bundle load failed:", err);
    return;
  }

  try {
    const cr = await fetch("data/vietfin_cross_ml.json");
    if (cr.ok) CROSS_ML = await cr.json();
  } catch {}

  renderPulseAndForensics();
  initGIS();
  populateSharpeSelect();
  populateShapSelect();
  selectTicker("VNM", false);
  renderActiveModCharts();
  initSQLWorkbench();
}

window.addEventListener("resize", resizeAllCharts);
boot();
