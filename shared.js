const GAS_URL = "https://script.google.com/macros/s/AKfycbzH2xIGFuHS1rp1OycduNie2VNAJHbct9ETErDUFg0qy3uvC_ectm7KvYX5b6ryPYq3/exec";
const INFLUX_URL = "https://us-east-1-1.aws.cloud2.influxdata.com/api/v2/query?org=gild.lb%40gmail.com";
const INFLUX_TOKEN = "umZl55LfDLjRHM0brnmjjtEWKGuAPOryHv-gvVM4CH2V7CjVqefK85216gMcky8ETOhnsmRZv4lhboMfB2UlBA==";

const SAINTS = {"12-18":"Gatien","12-19":"Urbain","12-25":"Noël","01-01":"Jour de l'An"};

function moonInfo(date = new Date()) {
  const synodic = 29.53058867;
  const knownFull = new Date(Date.UTC(2024, 0, 25, 17, 54));
  const diffDays = (date - knownFull) / 86400000;
  const cycle = ((diffDays % synodic) + synodic) % synodic;
  const daysToFull = cycle === 0 ? 0 : Math.ceil(synodic - cycle);
  let phase = "Gibbeuse";
  if (cycle < 1.5) phase = "Pleine lune";
  else if (cycle < 7.4) phase = "Gibbeuse décroissante";
  else if (cycle < 14.8) phase = "Dernier quartier / Nouvelle lune";
  else if (cycle < 22.1) phase = "Premier quartier";
  else phase = "Gibbeuse croissante";
  return { phase, daysToFull };
}

async function fetchAirSeries(range = "-2h") {
  const flux = `from(bucket:"SCD41_Data") |> range(start:${range}) |> filter(fn:(r)=>r._measurement=="air_quality")`;
  const r = await fetch(INFLUX_URL, {
    method: "POST",
    headers: { Authorization: "Token " + INFLUX_TOKEN, "Content-Type": "application/vnd.flux" },
    body: flux
  });
  const rows = [];
  (await r.text()).split(/\r?\n/).forEach(l => {
    if (!l || l.startsWith("#") || l.startsWith(",result")) return;
    const c = l.split(",");
    rows.push({ t: c[c.length - 5], v: Number(c[c.length - 3]), f: c[c.length - 2] });
  });
  return rows;
}

async function fetchMeteo36h() {
  const u = "https://api.open-meteo.com/v1/forecast?latitude=48.4555&longitude=-2.0375&hourly=temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,sunshine_duration&forecast_days=2&timezone=Europe%2FParis";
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
