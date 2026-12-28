const GAS_URL = "https://script.google.com/macros/s/AKfycbwh01fMSeLXIhD26gxp9sl1IX1hZ2IMd-2BX3Z0SLP70GbqoaBQozpHCH5hTxQpJOpX/exec";

const VILLES_BRETONNES = [
  { nom: "Dinan", lat: 48.4539, lon: -2.0500 },
  { nom: "Lanvallay", lat: 48.4555, lon: -2.0375 },
  { nom: "Saint-Malo", lat: 48.6493, lon: -2.0257 },
  { nom: "Rennes", lat: 48.1173, lon: -1.6778 },
  { nom: "Brest", lat: 48.3904, lon: -4.4861 },
  { nom: "Quimper", lat: 47.9960, lon: -4.1024 },
  { nom: "Vannes", lat: 47.6582, lon: -2.7608 },
  { nom: "Lorient", lat: 47.7482, lon: -3.3702 },
  { nom: "Concarneau", lat: 47.8739, lon: -3.9178 },
  { nom: "Morlaix", lat: 48.5778, lon: -3.8281 }
];

function parseFluxCsv(txt) {
  const byField = {};
  let header = null, idxTime = -1, idxVal = -1, idxField = -1;
  (txt || "").split(/\r?\n/).forEach(function (raw) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) {
      if (!line) header = null;
      return;
    }
    const cols = line.split(",");
    if (cols.includes("_time") && cols.includes("_value") && cols.includes("_field")) {
      header = cols;
      idxTime = header.indexOf("_time");
      idxVal = header.indexOf("_value");
      idxField = header.indexOf("_field");
      return;
    }
    if (!header || idxTime < 0 || idxVal < 0 || idxField < 0) return;
    const t = (cols[idxTime] || "").trim();
    const f = (cols[idxField] || "").trim();
    const v = Number((cols[idxVal] || "").trim());
    const ms = Date.parse(t);
    if (!f || !Number.isFinite(ms) || !Number.isFinite(v)) return;
    if (!byField[f]) byField[f] = [];
    byField[f].push({ t: t, ms: ms, v: v });
  });
  Object.keys(byField).forEach(function (k) {
    byField[k].sort(function (a, b) { return a.ms - b.ms; });
  });
  return byField;
}

async function fetchInfluxAll(range) {
  const url = GAS_URL + "?action=history&range=" + encodeURIComponent(range || "-12h") + "&_t=" + Date.now();
  const resp = await fetch(url, { cache: "no-store" });
  const txt = await resp.text();
  if (!resp.ok || txt.trim().startsWith("{")) throw new Error("HTTP " + resp.status);
  return parseFluxCsv(txt);
}

function pickField(data, candidates) {
  for (let i = 0; i < candidates.length; i++) {
    const k = candidates[i];
    if (data[k] && data[k].length) return data[k];
  }
  return [];
}

function lastPoint(arr) {
  return arr && arr.length ? arr[arr.length - 1] : null;
}

async function fetchMeteo48h(lat, lon) {
  const u =
    "https://api.open-meteo.com/v1/forecast?latitude=" + (lat || 48.4539) +
    "&longitude=" + (lon || -2.0500) +
    "&hourly=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,precipitation_probability,sunshine_duration" +
    "&past_days=1&forecast_days=2&timezone=Europe%2FParis";
  const r = await fetch(u, { cache: "no-store" });
  if (!r.ok) throw new Error("Open-Meteo HTTP " + r.status);
  return r.json();
}

function fmtHourLabel(ms) {
  return new Date(ms).toLocaleString("fr-FR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).replace(",", "");
}

function buildCombinedTimeline(influxArr, meteoTimes, meteoValues, cutoffMs) {
  const map = new Map();
  (influxArr || []).forEach(function (p) {
    const hourMs = Math.floor(p.ms / 3600000) * 3600000;
    if (hourMs <= cutoffMs + 3600000) {
      map.set(hourMs, { ms: hourMs, obs: p.v, fc: null });
    }
  });
  (meteoTimes || []).forEach(function (iso, i) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return;
    const prev = map.get(ms) || { ms: ms, obs: null, fc: null };
    prev.fc = (meteoValues && meteoValues[i] !== undefined) ? meteoValues[i] : null;
    map.set(ms, prev);
  });
  const rows = Array.from(map.values()).sort(function (a, b) { return a.ms - b.ms; });
  let nowIdx = 0, best = Infinity;
  rows.forEach(function (r, i) {
    const d = Math.abs(r.ms - cutoffMs);
    if (d < best) { best = d; nowIdx = i; }
  });
  return {
    labels: rows.map(function (r) { return fmtHourLabel(r.ms); }),
    obs: rows.map(function (r) { return r.obs; }),
    fc: rows.map(function (r) { return r.fc; }),
    nowIdx: nowIdx
  };
}

const nowVerticalLinePlugin = {
  id: "nowVerticalLine",
  afterDatasetsDraw(chart, _args, opts) {
    const idx = opts && typeof opts.index === "number" ? opts.index : -1;
    if (idx < 0 || !chart.scales.x || !chart.chartArea) return;
    const x = chart.scales.x.getPixelForValue(idx);
    if (x < chart.chartArea.left || x > chart.chartArea.right) return;
    const ctx = chart.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([4, 4]);
    ctx.moveTo(x, chart.chartArea.top);
    ctx.lineTo(x, chart.chartArea.bottom);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = "rgba(239, 68, 68, 0.85)";
    ctx.stroke();
    ctx.restore();
  }
};

async function getHeatingMode() {
  const r = await fetch(GAS_URL + "?action=get_heating&_t=" + Date.now(), { cache: "no-store", redirect: "follow" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  return Boolean((await r.json()).heatingMode);
}

async function setHeatingMode(enabled) {
  const r = await fetch(GAS_URL + "?action=set_heating&enabled=" + (enabled ? "1" : "0") + "&_t=" + Date.now(), { cache: "no-store", redirect: "follow" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = await r.json();
  if (!j || j.ok !== true) throw new Error("Réponse GAS invalide");
  return Boolean(j.heatingMode);
}

async function getTvStatus() {
  const r = await fetch(GAS_URL + "?action=tv_status&_t=" + Date.now(), { cache: "no-store", redirect: "follow" });
  const j = await r.json();
  if (!j || !j.ok) throw new Error((j && j.error) || "TV indisponible");
  return j;
}

async function setTvPower(turnOn) {
  const r = await fetch(GAS_URL + "?action=tv_power&state=" + (turnOn ? "on" : "off") + "&_t=" + Date.now(), { cache: "no-store", redirect: "follow" });
  const j = await r.json();
  if (!j || !j.ok) throw new Error((j && j.error) || "Commande TV échouée");
  return j;
}