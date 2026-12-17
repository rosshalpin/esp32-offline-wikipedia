import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile, readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

// The ESP32 only serves explicitly listed paths. Catch missing routes when
// adding browser modules so desktop preview cannot hide a firmware omission.
test('all web assets are listed in the firmware and preview server', async () => {
  const firmware = await readFile(path.join(root, 'firmware/firmware.ino'), 'utf8');
  const preview = await readFile(path.join(root, 'tools/serve.mjs'), 'utf8');
  async function checkDirectory(dir = '') {
    for (const item of await readdir(path.join(root, 'web', dir), {withFileTypes:true})) {
      const name = path.posix.join(dir, item.name);
      if (item.isDirectory()) await checkDirectory(name);
      else if (name !== 'index.html') {
        assert.ok(firmware.includes('"' + '/' + name + '"'), 'Firmware route missing: ' + name);
        assert.ok(preview.includes("'" + name + "'"), 'Preview route missing: ' + name);
      }
    }
  }
  await checkDirectory();
});
