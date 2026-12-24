const GAS_URL = "https://script.google.com/macros/s/AKfycbySkvnp6UYgLlu9x0mqK6FeNYibmryOh6lEmbWedNmPWgUxq8isFhTLC8Uwirs1S-hq/exec";

const VILLES_BRETONNES = [
  { nom: "Lanvallay", lat: 48.4555, lon: -2.0375 },
  { nom: "Dinan", lat: 48.4539, lon: -2.0500 },
  { nom: "Rennes", lat: 48.1173, lon: -1.6778 },
  { nom: "Saint-Malo", lat: 48.6493, lon: -2.0257 },
  { nom: "Brest", lat: 48.3904, lon: -4.4861 },
  { nom: "Quimper", lat: 47.9960, lon: -4.1024 },
  { nom: "Vannes", lat: 47.6582, lon: -2.7608 },
  { nom: "Lorient", lat: 47.7482, lon: -3.3702 }
];

function parseFluxCsv(txt) {
  const byField = {};
  let header = null;
  let idxTime = -1;
  let idxVal = -1;
  let idxField = -1;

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
  const r = range || "-12h";
  const url = GAS_URL + "?action=history&range=" + encodeURIComponent(r);
  const resp = await fetch(url, { cache: "no-store" });
  const txt = await resp.text();
  if (!resp.ok || txt.trim().startsWith("{")) {
    throw new Error("HTTP " + resp.status);
  }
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
  const la = lat || 48.4555;
  const lo = lon || -2.0375;
  const u = "https://api.open-meteo.com/v1/forecast?latitude=" + la + "&longitude=" + lo +
    "&hourly=temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,sunshine_duration&forecast_days=2&timezone=Europe%2FParis";
  const r = await fetch(u, { cache: "no-store" });
  return r.json();
}

const nowVerticalLinePlugin = {
  id: "nowVerticalLine",
  afterDatasetsDraw(chart, _args, opts) {
    const idx = opts && typeof opts.index === "number" ? opts.index : -1;
    if (idx < 0) return;
    const xScale = chart.scales.x;
    const area = chart.chartArea;
    if (!xScale || !area) return;
    const x = xScale.getPixelForValue(idx);
    if (x < area.left || x > area.right) return;
    const ctx = chart.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.setLineDash([4, 4]);
    ctx.moveTo(x, area.top);
    ctx.lineTo(x, area.bottom);
    ctx.lineWidth = 1.25;
    ctx.strokeStyle = "rgba(239, 68, 68, 0.85)";
    ctx.stroke();
    ctx.restore();
  }
};

async function getHeatingMode() {
  const url = GAS_URL + "?action=get_heating&_t=" + Date.now();
  const r = await fetch(url, { cache: "no-store", redirect: "follow" });
  const txt = await r.text();
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = JSON.parse(txt);
  return Boolean(j && j.heatingMode);
}

async function setHeatingMode(enabled) {
  const url = GAS_URL + "?action=set_heating&enabled=" + (enabled ? "1" : "0") + "&_t=" + Date.now();
  const r = await fetch(url, { cache: "no-store", redirect: "follow" });
  const txt = await r.text();
  if (!r.ok) throw new Error("HTTP " + r.status);
  const j = JSON.parse(txt);
  if (!j || j.ok !== true) throw new Error("Réponse GAS invalide : " + txt.slice(0, 80));
  return Boolean(j.heatingMode);
}

async function getTvStatus() {
  const r = await fetch(GAS_URL + "?action=tv_status&_t=" + Date.now(), { cache: "no-store", redirect: "follow" });
  const j = await r.json();
  if (!j || !j.ok) throw new Error((j && j.error) || "TV indisponible");
  return j;
}

async function setTvPower(turnOn) {
  const state = turnOn ? "on" : "off";
  const r = await fetch(GAS_URL + "?action=tv_power&state=" + state + "&_t=" + Date.now(), { cache: "no-store", redirect: "follow" });
  const j = await r.json();
  if (!j || !j.ok) throw new Error((j && j.error) || "Commande TV échouée");
  return j;
}

window.__parseTvSeriesFromCsv = function (csvText) {
  const out = [];
  if (!csvText) return out;
  let idxTime = -1, idxVal = -1, idxField = -1;
  for (const raw of String(csvText).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const cols = line.split(",");
    if (cols.includes("_time") && cols.includes("_value") && cols.includes("_field")) {
      idxTime = cols.indexOf("_time");
      idxVal = cols.indexOf("_value");
      idxField = cols.indexOf("_field");
      continue;
    }
    if (idxTime < 0) continue;
    if ((cols[idxField] || "").trim() === "tv_on") {
      const ms = Date.parse((cols[idxTime] || "").trim());
      const v = Number((cols[idxVal] || "").trim());
      if (Number.isFinite(ms) && Number.isFinite(v)) out.push({ ms, v });
    }
  }
  out.sort((a, b) => a.ms - b.ms);
  return out;
};
