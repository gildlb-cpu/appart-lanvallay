const WIFI_FIELDS = ["wifi_non_permanent","wifi_devices","wifi_count","nb_wifi","wifi_clients","clients_wifi","appareils_wifi","wifi"];
const GAS_URL = "https://script.google.com/macros/s/AKfycbzH2xIGFuHS1rp1OycduNie2VNAJHbct9ETErDUFg0qy3uvC_ectm7KvYX5b6ryPYq3/exec";
const INFLUX_URL = "https://us-east-1-1.aws.cloud2.influxdata.com/api/v2/query?org=gild.lb%40gmail.com";
const INFLUX_TOKEN = "umZl55LfDLjRHM0brnmjjtEWKGuAPOryHv-gvVM4CH2V7CjVqefK85216gMcky8ETOhnsmRZv4lhboMfB2UlBA==";

const VILLES_BRETONNES = [
  { nom: "Lanvallay", lat: 48.4555, lon: -2.0375 },
  { nom: "Rennes", lat: 48.1173, lon: -1.6778 },
  { nom: "Dinan", lat: 48.4539, lon: -2.0500 },
  { nom: "Saint-Malo", lat: 48.6493, lon: -2.0257 },
  { nom: "Brest", lat: 48.3904, lon: -4.4861 },
  { nom: "Quimper", lat: 47.9960, lon: -4.1024 },
  { nom: "Vannes", lat: 47.6582, lon: -2.7608 },
  { nom: "Lorient", lat: 47.7482, lon: -3.3702 }
];

const SAINTS = {
  "12-18":"Gatien","12-19":"Urbain","12-20":"Théophile","12-21":"Pierre Canisius","12-22":"Françoise-Xavière",
  "12-23":"Armand","12-24":"Adèle","12-25":"Noël","12-26":"Étienne","12-27":"Jean","12-28":"Innocents",
  "12-29":"David","12-30":"Roger","12-31":"Sylvestre","01-01":"Marie (Jour de l'An)","01-02":"Basile"
};

const MOTS_DOUX = [
  "Passez une bonne journée mes poulettes !",
  "Belle journée mes beautés !",
  "On se retrouve très vite mes petits chatons !",
  "Je vous aime fort !",
  "À ce soir mes championnes !",
  "Amusez-vous bien et brillez aujourd'hui !",
  "Plein de bisous pour la journée mes merveilles !",
  "Soyez fières de vous aujourd'hui, à tout à l'heure !",
  "Bonne journée mes étoiles, je pense à vous !"
];

const EVENEMENTS = [
  { label: "Jour de l'An", m: 1, d: 1 },
  { label: "l'anniversaire de tata Mathilde", m: 4, d: 15 },
  { label: "la fête du Travail", m: 5, d: 1 },
  { label: "la Victoire 1945", m: 5, d: 8 },
  { label: "la fête Nationale / l'anniversaire de Mima", m: 7, d: 14 },
  { label: "l'anniversaire de maman", m: 7, d: 23 },
  { label: "l'Assomption", m: 8, d: 15 },
  { label: "l'anniversaire de tata Hélène", m: 8, d: 16 },
  { label: "l'anniversaire de grand-père", m: 9, d: 5 },
  { label: "l'anniversaire de grand-mère", m: 9, d: 6 },
  { label: "l'anniversaire d'Elvire", m: 9, d: 16 },
  { label: "l'anniversaire d'Hortense", m: 10, d: 7 },
  { label: "l'anniversaire de papa", m: 10, d: 8 },
  { label: "la Toussaint", m: 11, d: 1 },
  { label: "l'Armistice", m: 11, d: 11 },
  { label: "Noël", m: 12, d: 25 }
];

function getEasterDate(year) {
  const f = Math.floor;
  const G = year % 19, C = f(year / 100), H = (C - f(C / 4) - f((8 * C + 13) / 25) + 19 * G + 15) % 30;
  const I = H - f(H / 28) * (1 - f(29 / (H + 1)) * f((21 - G) / 11));
  const J = (year + f(year / 4) + I + 2 - C + f(C / 4)) % 7;
  const L = I - J, month = 3 + f((L + 40) / 44), day = L + 28 - 31 * f(month / 4);
  return new Date(year, month - 1, day);
}

function nextEvent(now = new Date()) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const list = [...EVENEMENTS];
  const paques = getEasterDate(now.getFullYear());
  list.push({ label: "Pâques", m: paques.getMonth() + 1, d: paques.getDate() });
  const paquesNext = getEasterDate(now.getFullYear() + 1);
  let best = null;
  list.forEach(ev => {
    let dt = new Date(now.getFullYear(), ev.m - 1, ev.d);
    if (dt < today) dt = ev.label === "Pâques" ? paquesNext : new Date(now.getFullYear() + 1, ev.m - 1, ev.d);
    const diff = Math.round((dt - today) / 86400000);
    if (!best || diff < best.days) best = { label: ev.label, days: diff, date: dt };
  });
  return best;
}

function getSaint(date = new Date()) {
  const k = `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return SAINTS[k] || "les amis";
}

function randomMotDoux() {
  return MOTS_DOUX[Math.floor(Math.random() * MOTS_DOUX.length)];
}

function moonInfo(date = new Date()) {
  const synodic = 29.53058867;
  const knownFull = new Date(Date.UTC(2024, 0, 25, 17, 54));
  const diffDays = (date - knownFull) / 86400000;
  const cycle = ((diffDays % synodic) + synodic) % synodic;
  const daysToFull = cycle < 0.5 ? 0 : Math.ceil(synodic - cycle);
  let phase = "Gibbeuse";
  if (cycle < 1.5) phase = "Pleine lune";
  else if (cycle < 7.4) phase = "Gibbeuse décroissante";
  else if (cycle < 14.8) phase = "Dernier quartier / Nouvelle lune";
  else if (cycle < 22.1) phase = "Premier quartier";
  else phase = "Gibbeuse croissante";
  return { phase, daysToFull };
}

function conseilTenue(ressenti) {
  if (ressenti < 7) return "il faut prévoir de s'habiller très chaudement (manteau, bonnet, écharpe).";
  if (ressenti < 14) return "il faut prévoir de s'habiller chaudement (blouson ou gros pull).";
  if (ressenti < 20) return "un vêtement léger avec une veste suffira.";
  return "il faut s'habiller très peu / léger.";
}

function conseilVentilation(co2, tInt, tExt, hInt, hExt) {
  if (co2 >= 1000) return "Aérer maintenant (CO2 élevé).";
  if (hInt && hExt && hInt > 60 && hExt < hInt - 5) return "Bonne fenêtre pour ventiler (air ext. plus sec).";
  if (tInt && tExt && Math.abs(tInt - tExt) < 4) return "Ventilation confortable sans forte perte de chaleur.";
  return "Ventilation courte (5-10 min) si besoin.";
}

function parseFluxCsv(txt) {
  const byField = {};
  let header = null;
  let idxTime = -1, idxVal = -1, idxField = -1;

  txt.split(/\r?\n/).forEach(raw => {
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
  console.log("Influx fields:", Object.keys(byField));
  return byField;
}

async function fetchInfluxAll(range = "-12h") {
  const flux = `from(bucket:"SCD41_Data") |> range(start:${range})`;
  const r = await fetch(INFLUX_URL, {
    method: "POST",
    headers: { Authorization: "Token " + INFLUX_TOKEN, "Content-Type": "application/vnd.flux" },
    body: flux
  });
  return parseFluxCsv(await r.text());
}

function pickField(data, candidates) {
  for (const k of candidates) {
    if (data[k] && data[k].length) return data[k];
  }
  const keys = Object.keys(data);
  for (const cand of candidates) {
    const found = keys.find(k => k.toLowerCase().includes(cand.toLowerCase()));
    if (found && data[found].length) return data[found];
  }
  return [];
}

function lastVal(arr) {
  return arr && arr.length ? arr[arr.length - 1].v : null;
}

async function fetchMeteo(lat = 48.4555, lon = -2.0375) {
  const u = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation&hourly=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,precipitation_probability,sunshine_duration,shortwave_radiation&forecast_days=2&timezone=Europe%2FParis`;
  return (await fetch(u)).json();
}

async function checkOverlayBanner() {
  try {
    const r = await fetch(GAS_URL, { cache: "no-store" });
    const s = await r.json();
    const el = document.getElementById("overlayMsg");
    const st = s.state || {};
    const actif = st.until && Date.now() < st.until;
    const page = location.pathname.split("/").pop() || "station.html";

    if (el) {
      if (st.mode === "message" && st.text && actif) {
        el.textContent = st.text;
        el.style.display = "flex";
      } else {
        el.style.display = "none";
      }
    }

    if (page === "index.html") return;
    if (actif && (st.mode === "briefing" || st.mode === "alerte")) {
      const cible = st.mode + ".html";
      if (page !== cible) location.href = cible;
    } else if (page !== "station.html" && (!actif || st.mode === "station")) {
      location.href = "station.html";
    }
  } catch (_) {}
}


