# Supervision ESP32 Appartement (Lanvallay)

## Structure
- `esp32/secrets.h.example` : Modèle de configuration (versionné)
- `esp32/secrets.h` : Secrets locaux (NON versionné, exclu par `.gitignore`)
- `esp32/1_CO2.ino` : Firmware ESP32 (SCD41 + BH1750 + ARP/Ping + HTTPS ntfy/OWM + InfluxDB Cloud)
- `gas/Code.gs` : Proxy Google Apps Script vers InfluxDB Cloud + mode chauffage + TV
- `web/shared.js`, `web/index.html`, `web/tv.html` : Frontend GitHub Pages (Chart.js + Open-Meteo 48h)

## Mise en service rapide
1. Copier `esp32/secrets.h.example` vers `esp32/secrets.h` et remplir vos nouveaux tokens.
2. Flasher `esp32/1_CO2.ino` depuis Arduino IDE / PlatformIO.
3. Déployer `gas/Code.gs` sur Google Apps Script et renseigner les Script Properties (`INFLUX_URL`, `INFLUX_ORG`, `INFLUX_BUCKET`, `INFLUX_TOKEN`, `INFLUX_MEASUREMENT`).
4. Mettre à jour `GAS_URL` dans `web/shared.js`, puis pousser vers GitHub.