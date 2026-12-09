// A deleted account's files go whole, on disk as in the database: removing only
// the files a row named left the references to the person's WhatsApp files
// behind on the computer, with which anyone could fetch them (2026-12-09).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');

test('a person\'s folder of files goes whole, and nothing beside it', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'files-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  for (const which of ['lib', 'webapp']) {
    const files = require(`../${which}/storage-driver-local`).createLocalStorage({ dir }).from('attachments');
    for (const key of ['u1/a.pdf', 'u1/whatsapp-files/wa-1.json', 'u1/pages/p1/pic.png', 'u10/b.pdf', 'u1x/c.pdf']) {
      assert.equal((await files.upload(key, Buffer.from('x'))).error, null);
    }
    assert.equal((await files.removeFolder('u1')).error, null);
    assert.deepEqual((await fs.readdir(path.join(dir, 'attachments'))).sort(), ['u10', 'u1x']);
    for (const bad of ['', '.', '..', '../logos', 'u10/../..']) {
      assert.match((await files.removeFolder(bad)).error.message, /Invalid/, JSON.stringify(bad));
    }
    assert.deepEqual((await fs.readdir(path.join(dir, 'attachments'))).sort(), ['u10', 'u1x'], 'nothing else went');
    await fs.rm(path.join(dir, 'attachments'), { recursive: true, force: true });
  }
});
