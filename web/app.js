const htmlEl = document.documentElement;
const bvi = document.getElementById("bvi");
const ben = document.getElementById("ben");
const bth = document.getElementById("bth");
const charts = {};

function setLang(lang) {
  htmlEl.setAttribute("lang", lang);
  bvi?.classList.toggle("on", lang === "vi");
  ben?.classList.toggle("on", lang === "en");
  try { localStorage.setItem("vf_lang", lang); } catch {}
}
bvi?.addEventListener("click", () => setLang("vi"));
ben?.addEventListener("click", () => setLang("en"));

function isDarkTheme() {
  const t = htmlEl.getAttribute("data-theme");
  if (t === "dark") return true;
  if (t === "light") return false;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function applyChartTheme() {
  const dark = isDarkTheme();
  const fg = dark ? "#e2e8f0" : "#1e293b";
  const line = dark ? "#334155" : "#e2e8f0";
  Object.values(charts).forEach((ch) => {
    if (!ch || typeof ch.setOption !== "function") return;
    ch.setOption({
      textStyle: { color: fg },
      legend: { textStyle: { color: fg } },
      xAxis: { axisLabel: { color: fg }, nameTextStyle: { color: fg }, splitLine: { lineStyle: { color: line } } },
      yAxis: { axisLabel: { color: fg }, nameTextStyle: { color: fg }, splitLine: { lineStyle: { color: line } } },
    });
  });
}

bth?.addEventListener("click", () => {
  const cur = htmlEl.getAttribute("data-theme");
  const next = cur === "dark" ? "light" : "dark";
  htmlEl.setAttribute("data-theme", next);
  try { localStorage.setItem("vf_theme", next); } catch {}
  applyChartTheme();
});

try {
  const savedLang = localStorage.getItem("vf_lang");
  if (savedLang === "en" || savedLang === "vi") setLang(savedLang);
  const savedTheme = localStorage.getItem("vf_theme");
  if (savedTheme === "dark" || savedTheme === "light") htmlEl.setAttribute("data-theme", savedTheme);
} catch {}

// Scrollspy & reading progress
const progEl = document.getElementById("prog");
const navLinks = [...document.querySelectorAll('header nav a[href^="#"]')];
const sections = navLinks.map((a) => document.querySelector(a.getAttribute("href"))).filter(Boolean);

window.addEventListener("scroll", () => {
  const h = document.documentElement;
  const max = h.scrollHeight - h.clientHeight;
  if (progEl && max > 0) progEl.style.width = `${(h.scrollTop / max) * 100}%`;

  let current = "";
  sections.forEach((sec) => {
    if (window.scrollY >= sec.offsetTop - 120) current = `#${sec.id}`;
  });
  navLinks.forEach((a) => a.classList.toggle("on", a.getAttribute("href") === current));
});

let topPerformersCache = [];

function renderRatiosTable(filterText = "") {
  const tbody = document.querySelector("#ratios-table tbody");
  if (!tbody) return;
  const q = filterText.trim().toLowerCase();
  const list = q
    ? topPerformersCache.filter(
        (c) =>
          c.ticker.toLowerCase().includes(q) ||
          c.company_name.toLowerCase().includes(q) ||
          c.sector.toLowerCase().includes(q)
      )
    : topPerformersCache;

  tbody.innerHTML = list
    .map(
      (c) => `
    <tr>
      <td><strong>${c.ticker}</strong></td>
      <td>${c.company_name}</td>
      <td>${c.exchange}</td>
      <td>${c.sector}</td>
      <td><strong>${c.roe_pct.toFixed(1)}%</strong></td>
      <td>${c.roa_pct.toFixed(1)}%</td>
      <td>${c.debt_to_equity.toFixed(2)}x</td>
      <td>${c.gross_margin_pct.toFixed(1)}%</td>
      <td>${c.net_margin_pct.toFixed(1)}%</td>
    </tr>`
    )
    .join("");
}

document.getElementById("ticker-search")?.addEventListener("input", (e) => renderRatiosTable(e.target.value));

function initGISMap(clusters, firms) {
  if (typeof L === "undefined" || !document.getElementById("map-vietfin")) return;
  const ESRI = "https://server.arcgisonline.com/ArcGIS/rest/services";
  const baseLight = L.layerGroup([
    L.tileLayer(`${ESRI}/Canvas/World_Light_Gray_Base/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16 }),
    L.tileLayer(`${ESRI}/Canvas/World_Light_Gray_Reference/MapServer/tile/{z}/{y}/{x}`, { maxZoom: 16 }),
  ]);

  const layerClusters = L.layerGroup();
  const layerFirms = L.layerGroup();

  (clusters || []).forEach((cl) => {
    L.circleMarker([cl.lat, cl.lon], {
      radius: Math.max(10, Math.sqrt(cl.companies) * 1.15),
      color: "#0f4c81",
      fillColor: "#0284c7",
      fillOpacity: 0.45,
      weight: 2,
    })
      .bindPopup(`<strong>${cl.region}</strong><br/>Số doanh nghiệp niêm yết: <strong>${cl.companies}</strong><br/>${cl.description}`)
      .addTo(layerClusters);
  });

  (firms || []).forEach((f) => {
    L.circleMarker([f.lat, f.lon], {
      radius: 7,
      color: "#b91c1c",
      fillColor: "#ef4444",
      fillOpacity: 0.85,
      weight: 1.5,
    })
      .bindPopup(`<strong>${f.ticker} — ${f.company_name}</strong><br/>Ngành: ${f.sector}<br/>ROE: ${f.roe_pct}% | ROA: ${f.roa_pct}%`)
      .addTo(layerFirms);
  });

  const map = L.map("map-vietfin", {
    scrollWheelZoom: false,
    layers: [baseLight, layerClusters, layerFirms],
  }).fitBounds([[8.5, 102.2], [23.3, 109.5]]);

  L.control.layers(
    { "Esri Canvas": baseLight },
    { "Cụm Doanh nghiệp KEZ": layerClusters, "Trụ sở Doanh nghiệp Đầu ngành": layerFirms },
    { collapsed: false }
  ).addTo(map);
}

function initDashboard() {
  fetch("data/vietfin_bundle.json")
    .then((r) => (r.ok ? r.json() : null))
    .then((bundle) => {
      if (!bundle) return;

      // 1. Exchange distribution pie/donut
      const exEl = document.getElementById("chart-exchanges");
      if (exEl && bundle.exchanges_summary) {
        charts.exchanges = echarts.init(exEl);
        charts.exchanges.setOption({
          tooltip: { trigger: "item", formatter: "{b}: {c} DN ({d}%)" },
          legend: { bottom: 0 },
          series: [{
            type: "pie",
            radius: ["45%", "72%"],
            data: bundle.exchanges_summary.map((e) => ({ name: e.exchange, value: e.companies })),
            itemStyle: { borderRadius: 6, borderColor: "#fff", borderWidth: 2 },
          }],
        });
      }

      // 2. Sector distribution bar chart
      const secEl = document.getElementById("chart-sectors");
      if (secEl && bundle.sector_distribution) {
        charts.sectors = echarts.init(secEl);
        const sorted = [...bundle.sector_distribution].sort((a, b) => a.count - b.count);
        charts.sectors.setOption({
          tooltip: { trigger: "axis" },
          grid: { left: 10, right: 30, top: 15, bottom: 25, containLabel: true },
          xAxis: { type: "value", name: "Số DN" },
          yAxis: { type: "category", data: sorted.map((s) => s.sector), axisLabel: { fontSize: 11 } },
          series: [{ type: "bar", data: sorted.map((s) => s.count), itemStyle: { color: "#0f4c81" } }],
        });
      }

      // 3. Top performers ROE bar chart
      const roeEl = document.getElementById("chart-top-roe");
      if (roeEl && bundle.top_performers) {
        charts.topRoe = echarts.init(roeEl);
        const sortedFirms = [...bundle.top_performers].sort((a, b) => a.roe_pct - b.roe_pct);
        charts.topRoe.setOption({
          tooltip: { trigger: "axis" },
          legend: { bottom: 0 },
          grid: { left: 55, right: 20, top: 20, bottom: 40 },
          xAxis: { type: "value", name: "%" },
          yAxis: { type: "category", data: sortedFirms.map((f) => f.ticker) },
          series: [
            { name: "ROE (%)", type: "bar", data: sortedFirms.map((f) => f.roe_pct), itemStyle: { color: "#0284c7" } },
            { name: "Biên LN Ròng (%)", type: "bar", data: sortedFirms.map((f) => f.net_margin_pct), itemStyle: { color: "#15803d" } },
          ],
        });
        topPerformersCache = bundle.top_performers;
        renderRatiosTable();
      }

      // 4. GIS Map
      initGISMap(bundle.regional_clusters, bundle.top_performers);
      applyChartTheme();
    })
    .catch((err) => console.error("Failed loading vietfin_bundle.json:", err));
}

window.addEventListener("resize", () => Object.values(charts).forEach((c) => c && c.resize()));
initDashboard();
