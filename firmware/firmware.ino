#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <FS.h>
#include <SD_MMC.h>
#include <SD.h>
#include <SPI.h>

// Diymore-style ESP32-S3-CAM, SD_MMC in 1-bit mode.
// Verify the PCB revision if the card does not mount.
constexpr bool USE_SPI = false;
constexpr int SD_CLK = 39, SD_CMD = 38, SD_D0 = 40;
constexpr int SPI_SCK = -1, SPI_MISO = -1, SPI_MOSI = -1, SPI_CS = -1;
const char *AP_NAME = "Offline-Wikipedia";
const char *AP_PASSWORD = "wikipedia123";
const char *ARCHIVE = "/wikipedia.zim";
WebServer server(80);
fs::FS *card = nullptr;

const char *mimeFor(const String &path) {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".mjs")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".json")) return "application/json";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

void serveFile(const char *path, bool archive) {
  File f = card->open(path, FILE_READ);
  if (!f || f.isDirectory()) { if (f) f.close(); server.send(404, "text/plain", "File not found"); return; }
  uint64_t size = f.size(), first = 0, last = size ? size - 1 : 0;
  bool partial = false;
  String range = server.header("Range");
  if (archive && range.length()) {
    // The browser requests explicit inclusive ranges, e.g. bytes=0-79.
    unsigned long long a, b;
    char extra;
    if (sscanf(range.c_str(), "bytes=%llu-%llu%c", &a, &b, &extra) != 2 ||
        a > b || b >= size || a > UINT32_MAX) {
      WiFiClient c = server.client();
      c.printf("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */%llu\r\nContent-Length: 0\r\nConnection: close\r\n\r\n", (unsigned long long)size);
      f.close(); return;
    }
    first = a; last = b; partial = true;
  }
  // Avoid accidentally transferring the entire archive.
  if (archive && !partial) { f.close(); server.send(400, "text/plain", "Use an HTTP Range request"); return; }
  if (!f.seek((uint32_t)first)) { f.close(); server.send(500, "text/plain", "SD seek failed"); return; }
  uint64_t length = size ? last - first + 1 : 0;
  WiFiClient c = server.client();
  // Cache only UI assets. Archive ranges and catalog files may change independently.
  bool staticAsset = !archive && String(path).startsWith("/web/");
  String etag;
  if (staticAsset) {
    etag = "\"" + String((uint32_t)size, HEX) + "-" +
      String((uint32_t)f.getLastWrite(), HEX) + "\"";
    if (server.header("If-None-Match") == etag) {
      c.printf("HTTP/1.1 304 Not Modified\r\nETag: %s\r\nCache-Control: max-age=300, must-revalidate\r\nConnection: close\r\n\r\n", etag.c_str());
      f.close(); c.stop(); return;
    }
  }
  c.printf("HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %llu\r\nConnection: close\r\n",
           partial ? "206 Partial Content" : "200 OK", archive ? "application/octet-stream" : mimeFor(path), (unsigned long long)length);
  if (partial) c.printf("Accept-Ranges: bytes\r\nContent-Range: bytes %llu-%llu/%llu\r\n",
    (unsigned long long)first, (unsigned long long)last, (unsigned long long)size);
  if (staticAsset)
    c.printf("ETag: %s\r\nCache-Control: max-age=300, must-revalidate\r\n\r\n", etag.c_str());
  else c.print("Cache-Control: no-store\r\n\r\n");
  uint8_t buf[4096];
  while (length && c.connected()) {
    size_t n = f.read(buf, length < sizeof(buf) ? (size_t)length : sizeof(buf));
    if (!n) break;
    size_t sent = 0;
    while (sent < n && c.connected()) {
      size_t w = c.write(buf + sent, n - sent);
      if (!w) break;
      sent += w;
    }
    if (sent != n) break;
    length -= n;
    yield();
  }
  f.close();
  c.stop();
}

void handleRequest() {
  String p = server.uri();
  if (p == "/archive.zim") { serveFile(ARCHIVE, true); return; }
  // Only serve known catalog filenames from the card.
  if (p.startsWith("/catalog/")) {
    String name = p.substring(9);
    auto hexDigit = [](char c) {
      return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    };
    bool valid = name == "info.json";
    if (name.length() == 8 && name[0] == 'h' && name.substring(3) == ".json")
      valid = hexDigit(name[1]) && hexDigit(name[2]);
    if (name.length() == 10 && name[0] == 'p' && name.substring(5) == ".json")
      valid = hexDigit(name[1]) && hexDigit(name[2]) && hexDigit(name[3]) && hexDigit(name[4]);
    if (valid) { serveFile(p.c_str(), false); return; }
    server.send(404, "text/plain", "Not found"); return;
  }
  if (p == "/") p = "/index.html";
  // Explicit paths keep requests confined to the bundled web files.
  if (p != "/index.html" && p != "/styles.css" && p != "/app.mjs" &&
      p != "/reader.mjs" && p != "/cache.mjs" && p != "/article-renderer.mjs" &&
      p != "/vendor/fzstd.mjs" && p != "/vendor/fzstd-LICENSE.txt") {
    server.send(404, "text/plain", "Not found"); return;
  }
  String path = "/web" + p;
  serveFile(path.c_str(), false);
}

void setup() {
  // Use UART0 explicitly so logs appear on the board's TTL USB port,
  // regardless of the Arduino USB CDC On Boot setting.
  Serial0.begin(115200);
  delay(500);
  Serial0.println("Offline Wikipedia: starting");
  Serial0.println("Mounting SD card...");
  bool ok;
  if (USE_SPI) {
    if (SPI_CS < 0 || SPI_SCK < 0 || SPI_MISO < 0 || SPI_MOSI < 0) {
      Serial0.println("Set SPI pins in firmware.ino"); return;
    }
    SPI.begin(SPI_SCK, SPI_MISO, SPI_MOSI, SPI_CS);
    ok = SD.begin(SPI_CS); card = &SD;
  } else {
    if (SD_CLK >= 0 && SD_CMD >= 0 && SD_D0 >= 0) SD_MMC.setPins(SD_CLK, SD_CMD, SD_D0);
    ok = SD_MMC.begin("/sdcard", true); card = &SD_MMC;
  }
  if (!ok) { Serial0.println("SD mount failed. Check SD wiring and pin settings."); card = nullptr; return; }
  Serial0.println("SD mounted");
  if (!card->exists(ARCHIVE) || !card->exists("/web/index.html")) {
    Serial0.println("Missing archive or /web files on SD card."); card = nullptr; return;
  }
  Serial0.println("Archive and web files found. Starting Wi-Fi...");
  WiFi.mode(WIFI_AP);
  if (!WiFi.softAP(AP_NAME, AP_PASSWORD)) {
    Serial0.println("Wi-Fi access point failed to start.");
    card = nullptr; return;
  }
  const char *headers[] = {"Range", "If-None-Match"};
  server.collectHeaders(headers, 2);
  server.onNotFound(handleRequest);
  server.begin();
  Serial0.print("Open http://"); Serial0.println(WiFi.softAPIP());
}

void loop() {
  if (card) server.handleClient();
  delay(2);
}
