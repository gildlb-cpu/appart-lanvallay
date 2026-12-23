const GAS_URL = "https://script.google.com/macros/s/AKfycbymkofvvtsf2jZiEq5ggctJOCBx96LJFb_FfQnqq_dJsJCmGuQsvP8qqfdkDZejgiDY/exec";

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
  let idxTime = -1, idxVal = -1, idxField = -1;

  (txt || "").split(/\r?\n/).forEach(raw => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const cols = line.split(",");
    if (cols[1] === "result" && cols[2] === "table") {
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
    byField[f].push({ t, ms, v });
  });

  Object.keys(byField).forEach(k => byField[k].sort((a, b) => a.ms - b.ms));
  return byField;
}

async function fetchInfluxAll(range = "-12h") {
  const url = ${GAS_URL}?action=history&range=;
  const r = await fetch(url, { cache: "no-store" });
  const txt = await r.text();
  if (txt.trim().startsWith("{")) return {};
  return parseFluxCsv(txt);
}

function pickField(data, candidates) {
  for (const k of candidates) {
    if (data[k] && data[k].length) return data[k];
  }
  return [];
}

function lastPoint(arr) {
  return arr && arr.length ? arr[arr.length - 1] : null;
}

async function fetchMeteo48h(lat = 48.4555, lon = -2.0375) {
  const u = https://api.open-meteo.com/v1/forecast?latitude=&longitude=&hourly=temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,sunshine_duration&forecast_days=2&timezone=Europe%2FParis;
  const r = await fetch(u, { cache: "no-store" });
  return r.json();
}

async function fetchSupAppState() {
  const r = await fetch(GAS_URL, { cache: "no-store" });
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
    ctx.moveTo(x, area.top);
    ctx.lineTo(x, area.bottom);
    ctx.lineWidth = 2;
    ctx.strokeStyle = "#ef4444";
    ctx.stroke();
    ctx.fillStyle = "#ef4444";
    ctx.font = "600 11px system-ui, sans-serif";
    ctx.fillText("Maintenant", Math.min(x + 6, area.right - 64), area.top + 14);
    ctx.restore();
  }
};