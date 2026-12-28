#include <Arduino.h>
#include <WiFiMulti.h>
#include <WiFiClientSecure.h>
#include <WebServer.h>
#include <InfluxDbClient.h>
#include <InfluxDbCloud.h>
#include <Wire.h>
#include <SensirionI2cScd4x.h>
#include <BH1750.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <lwip/etharp.h>
#include <lwip/ip_addr.h>
#include <lwip/tcpip.h>
#include <lwip/icmp.h>
#include <lwip/inet_chksum.h>
#include <lwip/sockets.h>
#include <esp_netif.h>
#include "secrets.h"

// --- CONFIGURATION NOTIFICATIONS NTFY ---
const String ntfyTopic = NTFY_TOPIC;
unsigned long lastNotifPresence = 0;
unsigned long lastNotifCo2_1000 = 0;
unsigned long lastNotifCo2_1300 = 0;
const unsigned long cooldownCo2_1000_ms = 1800000UL; // 30 min
const unsigned long cooldownCo2_1300_ms = 600000UL;  // 10 min

// --- CONFIGURATION SURVEILLANCE RÉSEAU (ARP + PING ICMP) ---
const char MAC_FAIRPHONE[] = "F2:D9:20:AD:88:A5";
const char* MAC_AUTORISEES[] = {
  "28:E6:A9:71:3D:E8", // Base 1
  "24:B2:B9:96:8D:89", // Base 2
  "DC:21:48:C8:24:4A", // Base 3
  "54:60:09:C3:EC:52", // Chromecast Audio
  "00:95:69:C5:49:20", // Équipement fixe 5
  "CA:B8:7B:AB:DD:17"  // VDR218747 (équipement fixe en veille)
};
const int NB_MAC_AUTORISEES = sizeof(MAC_AUTORISEES) / sizeof(MAC_AUTORISEES[0]);
const unsigned long DELAI_MAINTIEN_PRESENCE_MS = 900000UL;  // 15 min
const unsigned long DELAI_NOTIF_ABSENCE_MS     = 1800000UL; // 30 min

struct AppareilReseau {
  char mac[18];
  char nom[36];
  char ip[16];
  unsigned long lastSeen;
  bool actif;
  bool ignorePermanent;
};

#define MAX_DEVICES 20
AppareilReseau listeAppareils[MAX_DEVICES];
int nbAppareils = 0;
bool scanInitialFait = false;
bool fairphoneConnecte = false;
bool mobileSurveilleConnecte = false;
bool evenementNouvelleConnexion = false;

// --- CONFIGURATION MATÉRIELLE ---
#define LED_PIN 2

// --- OBJETS ---
WiFiMulti wifiMulti;
WebServer server(80);
SensirionI2cScd4x scd4x;
BH1750 lightMeter;
InfluxDBClient client(INFLUXDB_URL, INFLUXDB_ORG, INFLUXDB_BUCKET, INFLUXDB_TOKEN, InfluxDbCloud2CACert);

// --- MINUTEURS NON BLOQUANTS ---
unsigned long lastSensorRead = 0;
const unsigned long sensorInterval = 30000UL;
unsigned long lastLuxCheck = 0;
const unsigned long luxCheckInterval = 2000UL;
unsigned long lastLedCycle = 0;
int weatherCounter = 20;

// --- HISTORIQUE CAPTEURS & PRÉSENCE ---
uint16_t co2 = 0, co2_prev30s = 0, co2_prev60s = 0, co2_prev90s = 0, co2_prev120s = 0;
float tempIntActuelle = 0.0f;
float hum = 0.0f, hum_prev30s = 0.0f, hum_prev60s = 0.0f, hum_prev90s = 0.0f, hum_prev120s = 0.0f;
float luxActuelle = 0.0f, lux_prev2s = -1.0f;
float tempExtActuelle = 15.0f, humExtActuelle = 0.0f;
unsigned long lastPresenceConfirm = 0;
unsigned long presenceHoldTime = 300000UL;
unsigned long lastPresenceDetectedTime = 0;
unsigned long lastLightOff = 0;
int presence = 0;
String raisonPresence = "Aucune";
bool notifRetourEnvoyeeSurCycle = false;

void blinkOnce() {
  digitalWrite(LED_PIN, HIGH); delay(80); digitalWrite(LED_PIN, LOW);
}

void blinkDouble() {
  digitalWrite(LED_PIN, HIGH); delay(80); digitalWrite(LED_PIN, LOW);
  delay(120);
  digitalWrite(LED_PIN, HIGH); delay(80); digitalWrite(LED_PIN, LOW);
}

void envoyerNotification(const String& titre, const String& message, const String& priorite, bool bypassFairphone = false) {
  if (WiFi.status() != WL_CONNECTED) return;
  if (fairphoneConnecte && !bypassFairphone) return;

  WiFiClientSecure secClient;
  secClient.setInsecure(); // Remplacer par le certificat racine CA pour une validation TLS stricte

  HTTPClient http;
  String url = "https://ntfy.sh/" + ntfyTopic;
  if (http.begin(secClient, url)) {
    http.setTimeout(5000);
    http.addHeader("Title", titre);
    http.addHeader("Priority", priorite);
    int httpCode = http.POST(message);
    if (httpCode > 0) {
      Serial.printf("Notification HTTPS envoyée (code %d) : %s\n", httpCode, titre.c_str());
    }
    http.end();
  }
}

void notifierSiRetourApresAbsence(unsigned long maintenant, const String& source, const String& detail) {
  bool absenceLongue = (lastPresenceDetectedTime == 0) || ((maintenant - lastPresenceDetectedTime) >= DELAI_NOTIF_ABSENCE_MS);
  if (absenceLongue && !notifRetourEnvoyeeSurCycle) {
    envoyerNotification("Retour détecté (>30 min)", source + " — " + detail, "default", false);
    notifRetourEnvoyeeSurCycle = true;
    lastNotifPresence = maintenant;
  }
}

bool estMacAutorisee(const char* mac) {
  for (int i = 0; i < NB_MAC_AUTORISEES; i++) {
    if (strcasecmp(mac, MAC_AUTORISEES[i]) == 0) return true;
  }
  return false;
}

void formaterNomAppareil(const char* mac, const char* ip, char* outNom, size_t maxLen) {
  if (strcasecmp(mac, MAC_FAIRPHONE) == 0) {
    snprintf(outNom, maxLen, "Fairphone Gildas (%s)", ip);
    return;
  }
  if (strncasecmp(mac, "A4:83:E7", 8) == 0 || strncasecmp(mac, "F0:18:98", 8) == 0 || strncasecmp(mac, "3C:22:FB", 8) == 0) {
    snprintf(outNom, maxLen, "Apple (%s)", ip);
  } else if (strncasecmp(mac, "24:DF:6A", 8) == 0 || strncasecmp(mac, "8C:79:F5", 8) == 0 || strncasecmp(mac, "CC:07:AB", 8) == 0) {
    snprintf(outNom, maxLen, "Samsung (%s)", ip);
  } else if (strncasecmp(mac, "24:6F:28", 8) == 0 || strncasecmp(mac, "30:AE:A4", 8) == 0 || strncasecmp(mac, "EC:62:60", 8) == 0) {
    snprintf(outNom, maxLen, "ESP32 (%s)", ip);
  } else {
    char c = toupper(mac[1]);
    if (c == '2' || c == '6' || c == 'A' || c == 'E') {
      snprintf(outNom, maxLen, "Mobile MAC aléatoire (%s)", ip);
    } else {
      snprintf(outNom, maxLen, "Appareil (%s)", ip);
    }
  }
}

int trouverSlotEvictionLRU() {
  int oldestIdx = -1;
  unsigned long oldestSeen = ULONG_MAX;
  for (int i = 0; i < nbAppareils; i++) {
    if (strcasecmp(listeAppareils[i].mac, MAC_FAIRPHONE) == 0) continue;
    if (!listeAppareils[i].ignorePermanent && !listeAppareils[i].actif && listeAppareils[i].lastSeen < oldestSeen) {
      oldestSeen = listeAppareils[i].lastSeen;
      oldestIdx = i;
    }
  }
  if (oldestIdx >= 0) return oldestIdx;
  for (int i = 0; i < nbAppareils; i++) {
    if (strcasecmp(listeAppareils[i].mac, MAC_FAIRPHONE) == 0) continue;
    if (listeAppareils[i].lastSeen < oldestSeen) {
      oldestSeen = listeAppareils[i].lastSeen;
      oldestIdx = i;
    }
  }
  return oldestIdx;
}

bool pingIP(const char* ipStr, int timeoutMs = 100) {
  int sock = lwip_socket(AF_INET, SOCK_RAW, IPPROTO_ICMP);
  if (sock < 0) return false;
  struct timeval tv;
  tv.tv_sec = 0;
  tv.tv_usec = timeoutMs * 1000;
  lwip_setsockopt(sock, SOL_SOCKET, SO_RCVTIMEO, &tv, sizeof(tv));

  struct sockaddr_in to;
  memset(&to, 0, sizeof(to));
  to.sin_family = AF_INET;
  inet_aton(ipStr, &to.sin_addr);

  char packet[sizeof(struct icmp_echo_hdr) + 8];
  struct icmp_echo_hdr* iecho = (struct icmp_echo_hdr*)packet;
  ICMPH_TYPE_SET(iecho, ICMP_ECHO);
  ICMPH_CODE_SET(iecho, 0);
  iecho->chksum = 0;
  iecho->id = htons(0x1234);
  iecho->seqno = htons(1);
  memset(packet + sizeof(struct icmp_echo_hdr), 0xA5, 8);
  iecho->chksum = inet_chksum(iecho, sizeof(packet));

  lwip_sendto(sock, packet, sizeof(packet), 0, (struct sockaddr*)&to, sizeof(to));
  char rxBuf[128];
  struct sockaddr_in from;
  socklen_t fromLen = sizeof(from);
  bool repondu = false;
  int len = lwip_recvfrom(sock, rxBuf, sizeof(rxBuf), 0, (struct sockaddr*)&from, &fromLen);
  if (len >= (int)(20 + sizeof(struct icmp_echo_hdr))) {
    if (from.sin_addr.s_addr == to.sin_addr.s_addr) repondu = true;
  }
  lwip_close(sock);
  return repondu;
}

void scannerReseauARP() {
  if (WiFi.status() != WL_CONNECTED) return;
  unsigned long maintenant = millis();
  IPAddress localIP = WiFi.localIP();
  IPAddress gwIP = WiFi.gatewayIP();

  for (int i = 2; i < 255; i++) {
    if (i == localIP[3] || i == gwIP[3]) continue;
    ip4_addr_t targetIp;
    IP4_ADDR(&targetIp, localIP[0], localIP[1], localIP[2], i);
    LOCK_TCPIP_CORE();
    struct netif* netif = netif_list;
    if (netif != NULL) etharp_request(netif, &targetIp);
    UNLOCK_TCPIP_CORE();
    if (i % 32 == 0) {
      server.handleClient();
      delay(5);
    }
  }
  delay(120);

  for (size_t i = 0; i < ARP_TABLE_SIZE; i++) {
    ip4_addr_t* ip_ret = nullptr;
    struct netif* netif_ret = nullptr;
    struct eth_addr* eth_ret = nullptr;
    char macStr[18] = {0};
    char ipStr[16] = {0};
    bool entreeValide = false;

    LOCK_TCPIP_CORE();
    if (etharp_get_entry(i, &ip_ret, &netif_ret, &eth_ret) == 1) {
      IPAddress ipTrouvee(ip4_addr1(ip_ret), ip4_addr2(ip_ret), ip4_addr3(ip_ret), ip4_addr4(ip_ret));
      if (ipTrouvee != gwIP && ipTrouvee != localIP) {
        snprintf(macStr, sizeof(macStr), "%02X:%02X:%02X:%02X:%02X:%02X",
                 eth_ret->addr[0], eth_ret->addr[1], eth_ret->addr[2],
                 eth_ret->addr[3], eth_ret->addr[4], eth_ret->addr[5]);
        snprintf(ipStr, sizeof(ipStr), "%d.%d.%d.%d",
                 ip4_addr1(ip_ret), ip4_addr2(ip_ret), ip4_addr3(ip_ret), ip4_addr4(ip_ret));
        entreeValide = true;
      }
    }
    UNLOCK_TCPIP_CORE();
    if (!entreeValide) continue;

    int idx = -1;
    for (int j = 0; j < nbAppareils; j++) {
      if (strcmp(listeAppareils[j].mac, macStr) == 0) {
        idx = j;
        break;
      }
    }

    if (idx == -1) {
      int targetIdx = (nbAppareils < MAX_DEVICES) ? nbAppareils++ : trouverSlotEvictionLRU();
      if (targetIdx >= 0) {
        bool estFairphone = (strcasecmp(macStr, MAC_FAIRPHONE) == 0);
        bool ignorer = (!estFairphone) && (estMacAutorisee(macStr) || !scanInitialFait);
        strncpy(listeAppareils[targetIdx].mac, macStr, sizeof(listeAppareils[targetIdx].mac));
        strncpy(listeAppareils[targetIdx].ip, ipStr, sizeof(listeAppareils[targetIdx].ip));
        formaterNomAppareil(macStr, ipStr, listeAppareils[targetIdx].nom, sizeof(listeAppareils[targetIdx].nom));
        listeAppareils[targetIdx].lastSeen = maintenant;
        listeAppareils[targetIdx].actif = true;
        listeAppareils[targetIdx].ignorePermanent = ignorer;
        if (!ignorer) {
          evenementNouvelleConnexion = true;
          envoyerNotification("Nouvelle connexion Wi-Fi", String(listeAppareils[targetIdx].nom) + "\nMAC : " + String(macStr), "high", false);
        }
      }
    } else if (strcmp(listeAppareils[idx].ip, ipStr) != 0) {
      strncpy(listeAppareils[idx].ip, ipStr, sizeof(listeAppareils[idx].ip));
      formaterNomAppareil(macStr, ipStr, listeAppareils[idx].nom, sizeof(listeAppareils[idx].nom));
    }
  }

  bool auMoinsUnMobileActif = false;
  bool fairphoneVu = false;
  for (int j = 0; j < nbAppareils; j++) {
    server.handleClient();
    if (pingIP(listeAppareils[j].ip, 100)) {
      bool etaitAbsent = !listeAppareils[j].actif;
      listeAppareils[j].lastSeen = maintenant;
      listeAppareils[j].actif = true;
      if (etaitAbsent && !listeAppareils[j].ignorePermanent) {
        evenementNouvelleConnexion = true;
        envoyerNotification("Appareil reconnecté", String(listeAppareils[j].nom) + "\nMAC : " + String(listeAppareils[j].mac), "default", false);
      }
    }
    if (listeAppareils[j].actif && (maintenant - listeAppareils[j].lastSeen > DELAI_NOTIF_ABSENCE_MS)) {
      listeAppareils[j].actif = false;
    }
    bool actifMaintenu = (!listeAppareils[j].ignorePermanent && (maintenant - listeAppareils[j].lastSeen <= DELAI_MAINTIEN_PRESENCE_MS));
    if (actifMaintenu) {
      auMoinsUnMobileActif = true;
      if (strcasecmp(listeAppareils[j].mac, MAC_FAIRPHONE) == 0) fairphoneVu = true;
    }
  }
  fairphoneConnecte = fairphoneVu;
  mobileSurveilleConnecte = auMoinsUnMobileActif;
  scanInitialFait = true;
}

void verifierActionLumiere() {
  float luxNow = lightMeter.readLightLevel();
  if (luxNow < 0) return;
  luxActuelle = luxNow;
  if (lux_prev2s >= 0) {
    float deltaLux = luxNow - lux_prev2s;
    bool allumageFranc = (deltaLux >= 25.0f && luxNow > lux_prev2s * 1.4f);
    bool allumageIndirectNoir = (lux_prev2s < 10.0f && deltaLux >= 5.0f);
    bool extinctionFranche = (deltaLux <= -25.0f && luxNow < lux_prev2s * 0.6f);
    unsigned long maintenant = millis();
    if (allumageFranc || allumageIndirectNoir) {
      presence = 1;
      lastPresenceConfirm = maintenant;
      presenceHoldTime = 900000UL;
      lastLightOff = 0;
      raisonPresence = allumageIndirectNoir ? "Lumière indirecte (couloir)" : "Allumage lumière salon";
      notifierSiRetourApresAbsence(maintenant, "Lumière", raisonPresence + " (" + String(luxNow, 1) + " lx)");
      lastPresenceDetectedTime = maintenant;
    } else if (extinctionFranche) {
      presenceHoldTime = 30000UL;
      lastPresenceConfirm = maintenant;
      lastLightOff = maintenant;
      raisonPresence = "Extinction lumière";
      notifierSiRetourApresAbsence(maintenant, "Lumière", "Extinction détectée");
      lastPresenceDetectedTime = maintenant;
    }
  }
  lux_prev2s = luxNow;
}

void gererLedCO2() {
  if (co2 == 0) return;
  int hausseParMin = (co2_prev60s > 0) ? ((int)co2 - (int)co2_prev60s) : 0;
  bool forteAugmentation = (hausseParMin >= 100);
  unsigned long intervalleLed = forteAugmentation ? ((co2 > 1300) ? 3000UL : 10000UL) : ((co2 > 900) ? 5000UL : 60000UL);
  unsigned long now = millis();
  if (now - lastLedCycle >= intervalleLed) {
    lastLedCycle = now;
    if (forteAugmentation) blinkDouble();
    else blinkOnce();
  }
}

void handleRootWeb() {
  unsigned long maintenant = millis();
  String html = "<!DOCTYPE html><html lang='fr'><head><meta charset='UTF-8'>";
  html += "<meta name='viewport' content='width=device-width, initial-scale=1'><meta http-equiv='refresh' content='5'>";
  html += "<title>Boîtier GilD - Direct</title>";
  html += "<style>body{font-family:sans-serif;background:#111;color:#eee;margin:16px;}";
  html += ".grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px;margin-bottom:16px;}";
  html += ".card{background:#1e1e1e;padding:12px;border-radius:8px;border-left:4px solid #31C0F6;}";
  html += ".val{font-size:1.4em;font-weight:bold;margin-top:4px;}";
  html += "table{width:100%;border-collapse:collapse;background:#1e1e1e;font-size:0.9em;}";
  html += "th,td{padding:8px;border-bottom:1px solid #333;text-align:left;}";
  html += ".btn{display:inline-block;padding:10px 16px;background:#31C0F6;color:#000;text-decoration:none;border-radius:6px;font-weight:bold;margin-bottom:16px;}</style></head><body>";
  html += "<h2>Boîtier GilD — Valeurs en direct</h2>";
  html += "<a class='btn' href='/scan'>Forcer un scan Wi-Fi (ARP + Ping)</a><div class='grid'>";
  html += "<div class='card'>CO2<div class='val'>" + String(co2) + " ppm</div></div>";
  html += "<div class='card'>Temp. Int.<div class='val'>" + String(tempIntActuelle, 1) + " °C</div></div>";
  html += "<div class='card'>Humidité Int.<div class='val'>" + String(hum, 0) + " %</div></div>";
  html += "<div class='card'>Luminosité<div class='val'>" + String(luxActuelle, 1) + " lx</div></div>";
  html += "<div class='card'>Temp. / Hum. Ext.<div class='val'>" + String(tempExtActuelle, 1) + " °C / " + String(humExtActuelle, 0) + " %</div></div>";
  html += "<div class='card'>Présence<div class='val'>" + String(presence) + " (" + raisonPresence + ")</div></div>";
  html += "<div class='card'>Fairphone Wi-Fi<div class='val'>" + String(fairphoneConnecte ? "CONNECTÉ" : "ABSENT") + "</div></div></div>";
  html += "<h3>Appareils détectés (" + String(nbAppareils) + "/" + String(MAX_DEVICES) + ")</h3>";
  html += "<table><tr><th>Nom</th><th>IP</th><th>MAC</th><th>Vu il y a</th><th>Statut</th></tr>";
  for (int i = 0; i < nbAppareils; i++) {
    unsigned long sec = (maintenant - listeAppareils[i].lastSeen) / 1000;
    String statut = listeAppareils[i].ignorePermanent ? "Fixe ignoré" : (listeAppareils[i].actif ? "Mobile surveillé" : "Parti (>30m)");
    html += "<tr><td>" + String(listeAppareils[i].nom) + "</td><td>" + String(listeAppareils[i].ip) + "</td><td>" + String(listeAppareils[i].mac) + "</td><td>" + String(sec) + " s</td><td>" + statut + "</td></tr>";
  }
  html += "</table></body></html>";
  server.send(200, "text/html", html);
}

void handleForceScanWeb() {
  scannerReseauARP();
  server.sendHeader("Location", "/");
  server.send(303);
}

void lireEtEnvoyerCapteurs() {
  scannerReseauARP();
  float tempInt = 0.0f, humInt = 0.0f;
  uint16_t nouveauCo2 = 0;
  scd4x.readMeasurement(nouveauCo2, tempInt, humInt);
  if (nouveauCo2 > 0) {
    co2_prev120s = co2_prev90s; co2_prev90s = co2_prev60s; co2_prev60s = co2_prev30s; co2_prev30s = co2; co2 = nouveauCo2;
    hum_prev120s = hum_prev90s; hum_prev90s = hum_prev60s; hum_prev60s = hum_prev30s; hum_prev30s = hum; hum = humInt;
    tempIntActuelle = tempInt;
  }
  float lux = lightMeter.readLightLevel();
  if (lux >= 0) luxActuelle = lux;

  unsigned long maintenant = millis();
  int delta1min = (co2_prev60s > 0) ? ((int)co2 - (int)co2_prev60s) : 0;
  int delta2min = (co2_prev120s > 0) ? ((int)co2 - (int)co2_prev120s) : 0;
  bool monteeCo2Significative = (co2 >= 580 && delta2min >= 35 && delta1min >= 15);
  bool forteVariationHum = (hum_prev120s > 0.0f && fabsf(hum - hum_prev120s) >= 4.0f);

  if (mobileSurveilleConnecte) {
    presence = 1; lastPresenceConfirm = maintenant; presenceHoldTime = 300000UL;
    raisonPresence = "Mobile Wi-Fi"; lastPresenceDetectedTime = maintenant; notifRetourEnvoyeeSurCycle = false;
  } else if (evenementNouvelleConnexion) {
    presence = 1; lastPresenceConfirm = maintenant; presenceHoldTime = 900000UL;
    raisonPresence = "Nouvelle connexion Wi-Fi";
    notifierSiRetourApresAbsence(maintenant, "Wi-Fi", "Nouvel appareil hors liste fixe");
    lastPresenceDetectedTime = maintenant;
  } else if (monteeCo2Significative || forteVariationHum) {
    presence = 1; lastPresenceConfirm = maintenant; presenceHoldTime = 900000UL;
    raisonPresence = monteeCo2Significative ? "Montée CO2" : "Variation humidité";
    notifierSiRetourApresAbsence(maintenant, raisonPresence, "CO2 : " + String(co2) + " ppm, Hum : " + String(hum, 0) + "%");
    lastPresenceDetectedTime = maintenant;
  } else if (maintenant - lastPresenceConfirm > presenceHoldTime) {
    presence = 0; raisonPresence = "Aucune"; notifRetourEnvoyeeSurCycle = false;
  }

  if (co2 > 1300 && (maintenant - lastNotifCo2_1300 >= cooldownCo2_1300_ms || lastNotifCo2_1300 == 0)) {
    envoyerNotification("Alerte CO2 critique (>1300)", "CO2 : " + String(co2) + " ppm. Aération immédiate.", "urgent", true);
    lastNotifCo2_1300 = maintenant; lastNotifCo2_1000 = maintenant;
  } else if (co2 > 1000 && (maintenant - lastNotifCo2_1000 >= cooldownCo2_1000_ms || lastNotifCo2_1000 == 0)) {
    envoyerNotification("Alerte CO2 (>1000)", "CO2 : " + String(co2) + " ppm. Pense à aérer.", "high", false);
    lastNotifCo2_1000 = maintenant;
  }

  int nouvelleConnexionWifi = evenementNouvelleConnexion ? 1 : 0;
  evenementNouvelleConnexion = false;

  Point localData("air_quality");
  localData.addField("co2", co2);
  localData.addField("temperature", tempInt);
  localData.addField("humidity", humInt);
  localData.addField("presence", presence);
  localData.addField("wifi_actif", mobileSurveilleConnecte ? 1 : 0);
  localData.addField("nouvelle_connexion_wifi", nouvelleConnexionWifi);
  if (lux >= 0) localData.addField("luminosite_lux", lux);
  if (!client.writePoint(localData)) {
    Serial.print("Erreur InfluxDB : ");
    Serial.println(client.getLastErrorMessage());
  }

  if (weatherCounter >= 20) {
    WiFiClientSecure owmClient;
    owmClient.setInsecure();
    HTTPClient http;
    String url = String("https://api.openweathermap.org/data/2.5/weather?q=") + OWM_CITY + "&appid=" + OWM_API_KEY + "&units=metric";
    if (http.begin(owmClient, url)) {
      http.setTimeout(5000);
      int httpCode = http.GET();
      if (httpCode == 200) {
        JsonDocument doc;
        DeserializationError err = deserializeJson(doc, http.getString());
        if (!err && doc["main"]["temp"].is<float>()) {
          tempExtActuelle = doc["main"]["temp"];
          humExtActuelle = doc["main"]["humidity"];
          Point weatherExt("meteo_exterieure");
          weatherExt.addTag("source", "OpenWeatherMap");
          weatherExt.addField("temp_ext", tempExtActuelle);
          weatherExt.addField("hum_ext", humExtActuelle);
          client.writePoint(weatherExt);
          weatherCounter = 0;
        }
      }
      http.end();
    }
  }
  Serial.printf("Appart - CO2 : %d ppm (%+d) | Temp : %.2f °C | Hum : %.1f %% | Lum : %.1f lx | Présence : %d | Fairphone : %d\n",
                co2, delta1min, tempInt, humInt, lux, presence, fairphoneConnecte);
  weatherCounter++;
}

void setup() {
  Serial.begin(115200);
  delay(500);
  Serial.println("\n--- Démarrage Boîtier GilD ---");
  pinMode(LED_PIN, OUTPUT);
  digitalWrite(LED_PIN, LOW);
  Wire.begin();
  scd4x.begin(Wire, 0x62);
  scd4x.startPeriodicMeasurement();
  if (lightMeter.begin(BH1750::CONTINUOUS_HIGH_RES_MODE)) {
    lux_prev2s = lightMeter.readLightLevel();
    luxActuelle = lux_prev2s;
  }
  WiFi.mode(WIFI_STA);
  wifiMulti.addAP(WIFI_SSID, WIFI_PASSWORD);
  while (wifiMulti.run() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  String ipLocale = WiFi.localIP().toString();
  Serial.println(" OK ! IP : " + ipLocale);
  timeSync("CET-1CEST,M3.5.0,M10.5.0/3", "pool.ntp.org", "time.nis.gov");
  scannerReseauARP();
  server.on("/", handleRootWeb);
  server.on("/scan", handleForceScanWeb);
  server.begin();
  blinkDouble();
  envoyerNotification("Boîtier GilD", "Démarrage OK - Direct : http://" + ipLocale, "default", false);
}

void loop() {
  server.handleClient();
  unsigned long now = millis();
  if (now - lastLuxCheck >= luxCheckInterval) {
    lastLuxCheck = now;
    verifierActionLumiere();
  }
  if (now - lastSensorRead >= sensorInterval) {
    lastSensorRead = now;
    lireEtEnvoyerCapteurs();
  }
  gererLedCO2();
  delay(20);
}