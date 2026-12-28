const PROP_KEYS = {
  INFLUX_URL: "INFLUX_URL",
  INFLUX_ORG: "INFLUX_ORG",
  INFLUX_BUCKET: "INFLUX_BUCKET",
  INFLUX_TOKEN: "INFLUX_TOKEN",
  INFLUX_MEASUREMENT: "INFLUX_MEASUREMENT",
  HEATING_MODE: "HEATING_MODE"
};

function getConfig_() {
  const props = PropertiesService.getScriptProperties();
  return {
    url: (props.getProperty(PROP_KEYS.INFLUX_URL) || "https://us-east-1-1.aws.cloud2.influxdata.com").replace(/\/+$/, ""),
    org: props.getProperty(PROP_KEYS.INFLUX_ORG) || "",
    bucket: props.getProperty(PROP_KEYS.INFLUX_BUCKET) || "SCD41_Data",
    token: props.getProperty(PROP_KEYS.INFLUX_TOKEN) || "",
    measurement: props.getProperty(PROP_KEYS.INFLUX_MEASUREMENT) || "air_quality"
  };
}

function doGet(e) {
  const params = (e && e.parameter) || {};
  const action = String(params.action || "history").toLowerCase();
  try {
    switch (action) {
      case "history":     return handleHistory_(params);
      case "tv_status":   return handleTvStatus_(params);
      case "get_heating": return jsonOut_({ ok: true, heatingMode: getHeatingMode_() });
      case "set_heating": return handleSetHeating_(params);
      case "tv_power":    return handleTvPower_(params);
      case "tv_meteo":    return jsonOut_({ ok: true, queued: true });
      default:            return jsonOut_({ ok: false, error: "Action GET non supportee: " + action });
    }
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  try {
    const raw = (e && e.postData && e.postData.contents) || "{}";
    const body = JSON.parse(raw);
    if (body.action === "write_tv") {
      const val = Number(body.tv_on) ? 1 : 0;
      const tsNs = body.ts_ns ? String(body.ts_ns) : String(Date.now()) + "000000";
      writeInfluxLine_(body.measurement, `tv_on=${val}.0`, tsNs);
      return jsonOut_({ ok: true, tv_on: val });
    }
    return jsonOut_({ ok: false, error: "Action POST non supportee" });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function getHeatingMode_() {
  return PropertiesService.getScriptProperties().getProperty(PROP_KEYS.HEATING_MODE) === "1";
}

function handleSetHeating_(params) {
  const enabled = String(params.enabled || "0") === "1";
  PropertiesService.getScriptProperties().setProperty(PROP_KEYS.HEATING_MODE, enabled ? "1" : "0");
  return jsonOut_({ ok: true, heatingMode: enabled });
}

function handleTvPower_(params) {
  const turnOn = String(params.state || "").toLowerCase() === "on";
  const val = turnOn ? 1 : 0;
  writeInfluxLine_(null, `tv_on=${val}.0`, String(Date.now()) + "000000");
  return jsonOut_({ ok: true, tv_on: val, note: "Enregistre dans InfluxDB (completer avec appel SmartThings si configure)" });
}

function handleHistory_(params) {
  const cfg = getConfig_();
  if (!cfg.org || !cfg.token) throw new Error("Configurer INFLUX_ORG et INFLUX_TOKEN dans Script Properties");
  const range = sanitizeFluxRange_(params.range || "-12h");
  const flux = [
    `from(bucket: "${escapeFlux_(cfg.bucket)}")`,
    `  |> range(start: ${range})`,
    `  |> filter(fn: (r) => r._measurement == "${escapeFlux_(cfg.measurement)}" or r._measurement == "meteo_exterieure")`,
    `  |> keep(columns: ["_time", "_value", "_field"])`,
    `  |> sort(columns: ["_time"])`
  ].join("\n");
  const res = UrlFetchApp.fetch(`${cfg.url}/api/v2/query?org=${encodeURIComponent(cfg.org)}`, {
    method: "post",
    contentType: "application/vnd.flux",
    headers: { Authorization: `Token ${cfg.token}`, Accept: "application/csv" },
    payload: flux,
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  const text = res.getContentText();
  if (code < 200 || code >= 300) throw new Error(`Influx HTTP ${code}: ${text.slice(0, 300)}`);
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.TEXT);
}

function handleTvStatus_(params) {
  const cfg = getConfig_();
  if (!cfg.org || !cfg.token) throw new Error("Configurer INFLUX_ORG et INFLUX_TOKEN dans Script Properties");
  const range = sanitizeFluxRange_(params.range || "-2h");
  const flux = [
    `from(bucket: "${escapeFlux_(cfg.bucket)}")`,
    `  |> range(start: ${range})`,
    `  |> filter(fn: (r) => r._measurement == "${escapeFlux_(cfg.measurement)}" and r._field == "tv_on")`,
    `  |> last()`
  ].join("\n");
  const res = UrlFetchApp.fetch(`${cfg.url}/api/v2/query?org=${encodeURIComponent(cfg.org)}`, {
    method: "post",
    contentType: "application/vnd.flux",
    headers: { Authorization: `Token ${cfg.token}`, Accept: "application/csv" },
    payload: flux,
    muteHttpExceptions: true
  });
  const lines = res.getContentText().split(/\r?\n/).filter(l => l && !l.startsWith("#"));
  let tvOn = null, lastTime = null;
  if (lines.length >= 2) {
    const headers = lines[0].split(",");
    const cols = lines[lines.length - 1].split(",");
    const iTime = headers.indexOf("_time");
    const iVal = headers.indexOf("_value");
    lastTime = iTime >= 0 ? cols[iTime] : null;
    tvOn = iVal >= 0 ? Number(cols[iVal]) : null;
  }
  return jsonOut_({ ok: true, isOn: tvOn === 1, tv_on: tvOn, time: lastTime });
}

function writeInfluxLine_(measurement, fieldsLine, tsNs) {
  const cfg = getConfig_();
  if (!cfg.org || !cfg.token) throw new Error("Configurer INFLUX_ORG et INFLUX_TOKEN dans Script Properties");
  const meas = escapeFlux_(measurement || cfg.measurement);
  const url = `${cfg.url}/api/v2/write?org=${encodeURIComponent(cfg.org)}&bucket=${encodeURIComponent(cfg.bucket)}&precision=ns`;
  const res = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "text/plain; charset=utf-8",
    headers: { Authorization: `Token ${cfg.token}` },
    payload: `${meas} ${fieldsLine} ${tsNs}`,
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) throw new Error(`Influx write HTTP ${code}: ${res.getContentText().slice(0, 300)}`);
}

function sanitizeFluxRange_(r) {
  const s = String(r || "-12h").trim();
  return /^-\d+[smhdw]$/.test(s) ? s : "-12h";
}
function escapeFlux_(s) {
  return String(s || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}
function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}