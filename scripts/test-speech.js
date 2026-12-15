const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { speechText, chunks, MAX_TEXT } = require('../lib/speech/text');
const { createSpeechService } = require('../lib/services/tts');
const { attachSpeech } = require('../lib/speech/web-playback');
const { wav, oggOpus } = require('../lib/speech/audio');
const { verified } = require('./prepare-voice');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

function fixture(overrides = {}) {
  const workers = [];
  class FakeWorker extends EventEmitter {
    constructor() { super(); this.calls = []; workers.push(this); }
    send(msg) { if (msg.type !== 'init') this.calls.push(msg); }
    ref() {} unref() {}
    kill() { this.terminated = true; return true; }
    ready() { this.emit('message', { type: 'ready' }); }
    done() { this.emit('message', { type: 'done', id: this.calls.at(-1).id, audio: Buffer.from('voice') }); }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'closedhand-voice-test-'));
  for (const file of require('../lib/speech/assets.json').files) {
    const target = path.join(dir, file.path);
    fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, 'fixture');
  }
  const service = createSpeechService({ directory: dir, spawn: () => new FakeWorker(), idleMs: 5, ...overrides });
  return { service, workers, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('speech keeps link labels, skips fenced code and rejects oversized input without truncating it', () => {
  assert.equal(speechText('**Ready.** [Boarding pass](https://example.com/ticket)\n```js\nsecretCode();\n```'), 'Ready. Boarding pass');
  assert.throws(() => speechText('```code only```'), /no text/);
  assert.throws(() => speechText('a'.repeat(MAX_TEXT + 1)), /too long/);
  const text = 'One sentence with no stops '.repeat(50).trim();
  assert.equal(chunks(text).join(' '), text);
  assert.ok(chunks(text).every(x => x.length <= 180));
  assert.equal(chunks('It costs 2.50. Version 1.2 is ready!').join(' '), 'It costs 2.50. Version 1.2 is ready!');
});

test('asset verification rejects same-length corruption', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'voice-hash-'));
  try {
    const target = path.join(dir, 'asset'); fs.writeFileSync(target, 'good');
    const entry = { bytes: 4, sha256: crypto.createHash('sha256').update('good').digest('hex') };
    assert.equal(await verified(target, entry), true);
    fs.writeFileSync(target, 'evil'); assert.equal(await verified(target, entry), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a voice warmed ahead of a reply is the one that reads it, and stays loaded while kept', async () => {
  const f = fixture();
  try {
    assert.equal(f.service.warm(60000), true);
    assert.equal(f.workers.length, 1, 'loading starts at once');
    const w = f.workers[0]; w.ready();
    const job = f.service.synthesize('Back by six.');
    assert.equal(f.workers.length, 1, 'the warm voice reads it');
    assert.equal(w.calls.length, 1);
    w.done(); await job;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(w.terminated, undefined, 'kept past the usual idle time');
  } finally { f.cleanup(); }
});

test('serialises synthesis, bounds queue and releases worker after idle', async () => {
  const f = fixture();
  try {
    const jobs = Array.from({ length: 4 }, () => f.service.synthesize('Read this.'));
    await assert.rejects(f.service.synthesize('Too many.'), /busy/);
    assert.equal(f.workers.length, 1);
    const w = f.workers[0]; w.ready();
    for (const job of jobs) { assert.equal(w.calls.length, jobs.indexOf(job) + 1); w.done(); await job; }
    await new Promise(r => setTimeout(r, 15)); assert.ok(w.terminated);
  } finally { f.cleanup(); }
});

test('cancelling active and queued work leaves the next request usable', async () => {
  const f = fixture();
  try {
    const a = new AbortController(), b = new AbortController();
    const first = f.service.synthesize('First.', { signal: a.signal });
    const second = f.service.synthesize('Second.', { signal: b.signal });
    const third = f.service.synthesize('Third.');
    const firstReject = assert.rejects(first, /stopped/), secondReject = assert.rejects(second, /stopped/);
    b.abort(); a.abort(); await Promise.all([firstReject, secondReject]);
    assert.ok(f.workers[0].terminated);
    const next = f.workers[1]; next.ready(); next.done(); assert.equal((await third).toString(), 'voice');
  } finally { f.cleanup(); }
});

test('worker failure and timeout reject promptly and allow recovery', async () => {
  const f = fixture({ timeoutMs: 20 });
  try {
    const failed = f.service.synthesize('First.'); const rejected = assert.rejects(failed, /couldn.t start/);
    f.workers[0].emit('error', new Error('test crash')); await rejected;
    await assert.rejects(f.service.synthesize('Timeout.'), /too long/);
    const recovered = f.service.synthesize('Recovered.');
    f.workers.at(-1).ready(); f.workers.at(-1).done(); await recovered;
  } finally { f.cleanup(); }
});

test('speech results go only to requesting socket; disconnect cancels work', async () => {
  const ws = new EventEmitter(); ws.OPEN = ws.readyState = 1;
  const sent = []; ws.send = data => sent.push(JSON.parse(data));
  let input, callback, signal, resolve;
  const handle = attachSpeech(ws, { streamSpeech(text, cb, opts) {
    input = text; callback = cb; signal = opts.signal;
    return new Promise(r => { resolve = r; });
  } });
  assert.equal(handle({ type: 'chat', text: 'normal' }), false);
  assert.equal(handle({ type: 'speech', id: 'one', text: 'Read this' }), true);
  assert.equal(input, 'Read this'); callback(Buffer.from('wav'));
  assert.deepEqual(sent[0], { type: 'speech_chunk', id: 'one', audio: Buffer.from('wav').toString('base64') });
  ws.emit('close'); assert.ok(signal.aborted); resolve();
  await new Promise(r => setImmediate(r)); assert.equal(sent.length, 1);
});

test('a connected voice reads the message out whole, and the built-in voice stands in when it can\'t', async () => {
  const ws = new EventEmitter(); ws.OPEN = ws.readyState = 1;
  const sent = []; ws.send = data => sent.push(JSON.parse(data));
  const builtIn = []; let next = { buffer: Buffer.from('mp3 sound') };
  const handle = attachSpeech(ws, { streamSpeech: async (text, cb) => { builtIn.push(text); cb(Buffer.from('wav')); } }, 'u1',
    { speak: async (text, opts) => { assert.deepEqual([opts.userId, opts.target, opts.builtIn], ['u1', 'browser', false]); return next; } });
  handle({ type: 'speech', id: 'one', text: 'Read this' });
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(sent, [{ type: 'speech_chunk', id: 'one', audio: Buffer.from('mp3 sound').toString('base64') }, { type: 'speech_end', id: 'one' }]);
  assert.deepEqual(builtIn, []);
  sent.length = 0; next = null;
  handle({ type: 'speech', id: 'two', text: 'And this' });
  await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(builtIn, ['And this']);
  assert.deepEqual(sent.map(m => m.type), ['speech_chunk', 'speech_end']);
});

test('WAV and Ogg Opus carry correct sample rate, duration, CRC and end marker', () => {
  const samples = Float32Array.from({ length: 24000 }, (_, i) => Math.sin(i * 440 * 2 * Math.PI / 24000) * 0.2);
  const wave = wav(samples); assert.equal(wave.readUInt32LE(24), 24000); assert.equal(wave.readUInt32LE(40), 48000);
  const ogg = oggOpus(samples); let offset = 0, sequence = 0, last;
  while (offset < ogg.length) {
    assert.equal(ogg.toString('ascii', offset, offset + 4), 'OggS');
    const n = ogg[offset + 26]; let payload = 0;
    for (let j = 0; j < n; j++) payload += ogg[offset + 27 + j];
    const page = Buffer.from(ogg.subarray(offset, offset + 27 + n + payload));
    assert.equal(page.readUInt32LE(18), sequence++);
    const stored = page.readUInt32LE(22); page.writeUInt32LE(0, 22);
    let crc = 0;
    for (const b of page) { crc ^= b << 24; for (let j = 0; j < 8; j++) crc = ((crc << 1) ^ ((crc & 0x80000000) ? 0x04c11db7 : 0)) >>> 0; }
    assert.equal(crc, stored);
    last = page; offset += page.length;
  }
  assert.equal(last[5], 4); assert.equal(last.readBigUInt64LE(6), 48312n);
  assert.ok(ogg.includes(Buffer.from('OpusHead')));
});

test('a voice note whose packets carry 120 ms each, as WhatsApp sends them, is read whole', () => {
  const Opus = require('opusscript');
  const { oggOpusSamples } = require('../lib/speech/audio');
  const rate = 16000, frame = 320, seconds = 3;
  const source = Float32Array.from({ length: rate * seconds }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 300 * i / rate));
  const encoder = new Opus(rate, 1, Opus.Application.AUDIO);
  const frames = [];
  try {
    encoder.encoderCTL(11002, 1000); // speech mode only, so every frame is of one kind
    for (let i = 0; i < source.length / frame; i++) {
      const pcm = Buffer.alloc(frame * 2);
      for (let j = 0; j < frame; j++) pcm.writeInt16LE(Math.round(source[i * frame + j] * 32767), j * 2);
      frames.push(encoder.encode(pcm, frame));
    }
  } finally { encoder.delete(); }
  // Six 20 ms frames in one packet (RFC 6716 code 3, frame sizes given).
  const packets = [];
  for (let i = 0; i < frames.length; i += 6) {
    const six = frames.slice(i, i + 6);
    assert.ok(six.every((f) => f[0] >> 3 === six[0][0] >> 3), 'six frames of one kind');
    const sizes = six.slice(0, -1).map((f) => f.length - 1);
    assert.ok(sizes.every((n) => n < 252));
    packets.push(Buffer.concat([Buffer.from([(six[0][0] & 0xfc) | 3, 0x80 | six.length, ...sizes]), ...six.map((f) => f.subarray(1))]));
  }
  const head = Buffer.alloc(19); head.write('OpusHead'); head[8] = 1; head[9] = 1; head.writeUInt32LE(rate, 12);
  const pages = [head, Buffer.from('OpusTags\0\0\0\0\0\0\0\0'), ...packets].map((packet, n) => {
    const lacing = [...Array(Math.floor(packet.length / 255)).fill(255), packet.length % 255];
    const out = Buffer.alloc(27 + lacing.length + packet.length);
    out.write('OggS'); out.writeUInt32LE(n, 18); out[26] = lacing.length; Buffer.from(lacing).copy(out, 27);
    packet.copy(out, 27 + lacing.length); return out;
  });
  const samples = oggOpusSamples(Buffer.concat(pages));
  assert.equal(samples.length, source.length);
  // The middle second matches the tone sent, allowing for the codec's few ms of delay.
  let best = 0;
  for (let lag = 0; lag <= 320; lag++) {
    let num = 0, a = 0, b = 0;
    for (let k = rate; k < 2 * rate; k++) { num += source[k] * samples[k + lag]; a += source[k] ** 2; b += samples[k + lag] ** 2; }
    best = Math.max(best, num / Math.sqrt(a * b));
  }
  assert.ok(best > 0.95, `the sound comes back as it went in (${best.toFixed(3)})`);
});
