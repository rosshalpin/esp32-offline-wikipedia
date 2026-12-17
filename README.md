# Offline Wikipedia for ESP32-S3

An ESP32 serves a ZIM archive over HTTP byte ranges. A browser-based JavaScript
reader searches the archive and decompresses Zstandard clusters using fzstd.
An optional catalog speeds up title and asset lookups. The ESP32 does not
decompress the archive.

## Download a Wikipedia ZIM

Browse the [Wikimedia ZIM archive directory](https://dumps.wikimedia.org/kiwix/zim/wikipedia/).
For Simple English Wikipedia, look for `wikipedia_en-simple_all_maxi_*.zim`.
Maxi includes images, while `nopic` omits images and needs less storage.
Choose an archive that fits your card. For FAT32 cards, individual files must
be smaller than 4 GiB. See Hardware setup for the expected filename.

## Hardware setup

1. Use an ESP32-S3 board with a microSD slot. The default SD_MMC one-bit pins
   are CLK 39, CMD 38 and D0 40. Verify your board revision and edit the sketch
   if needed. SPI mode is also configurable in the sketch.
2. Install the ESP32 Arduino core, open `firmware/firmware.ino` and select
   ESP32S3 Dev Module. Set flash and PSRAM options to match your module.
3. Copy `web` to the microSD root and place the ZIM at the root as
   `wikipedia.zim`, or edit `ARCHIVE` in the sketch to match its filename.
4. Upload the sketch using the board's serial connection. Open Serial Monitor
   at 115200 baud for startup and SD diagnostics.
5. Connect to Wi-Fi `Offline-Wikipedia` using `wikipedia123` and open
   http://192.168.4.1. Change the password in the sketch before sharing access.

The sketch opens the archive read-only. Uploading replaces the board's
application firmware.

## Desktop preview

Install Node.js and run from this directory, substituting your archive path.

    node tools/serve.mjs path/to/wikipedia.zim

Open http://127.0.0.1:8080. The web files require HTTP range requests, so do not
open index.html directly.

## Optional fast catalog

Build the catalog on a computer with sufficient RAM and free disk space.
Use a new output directory for each command.

    node tools/make-catalog.mjs path/to/wikipedia.zim catalog
    node tools/pack-catalog.mjs catalog packed-catalog
    node tools/fast-search.mjs packed-catalog search-pages

Copy `packed-catalog` to the card root as `catalog`. Merge the files in
`search-pages` into that folder, copying its `info.json` last. Keep the
existing hash and prefix files. The catalog belongs to the archive used to
build it. Rebuild it when changing archives.

To preview with the packed catalog, pass its directory as the second argument.

    node tools/serve.mjs path/to/wikipedia.zim packed-catalog

An optional sparse index can also be embedded in the card's reader. This edits
the specified reader file, leaving the archive untouched.

    node tools/make-index.mjs path/to/wikipedia.zim path/to/card/web/reader.mjs

Regenerate the index when changing archives.

## Project layout

- `firmware/` contains the ESP32 HTTP server and SD configuration.
- `web/reader.mjs` exposes the ZIM reader and handles archive lookup and decoding.
- `web/cache.mjs` provides the optional IndexedDB cache.
- `web/article-renderer.mjs` renders articles and loads media on demand.
- `web/app.mjs`, `index.html` and `styles.css` provide search, navigation and the page UI.
- `web/vendor/` contains the bundled fzstd decoder and its license.
- `tools/` contains the desktop preview and catalog/index generators.
- `tests/` contains small Node.js tests.

Run the reader tests with:

    node --test tests/*.test.mjs

The browser API exports `ZimReader` from `web/reader.mjs`. Construct it with
an HTTP URL supporting byte ranges, then call `await reader.init()`. Use
`find(namespace, url)` or `prefix(namespace, prefix)` to locate entries.
`article(entry)` returns HTML bytes and metadata, while `content(entry)`
returns bytes for any supported entry. The optional catalog is read from
`/catalog/`.

When updating an existing card, copy the complete `web` directory and upload
the current firmware. The firmware explicitly serves the files used by the UI.

## Limitations

Search is based on URL prefixes, not full-text search. XZ-compressed clusters
are unsupported. Some styles, media and external links may be unavailable.
Article scripts are disabled. Performance depends on the SD card, Wi-Fi and
browser.

## License

Project code is MIT licensed. The bundled fzstd decoder has its own MIT notice
in `web/vendor/fzstd-LICENSE.txt`. Wikipedia content and images retain their own
licenses. See the archive's attribution and license information.
