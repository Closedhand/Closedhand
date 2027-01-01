// A video Closedhand sends plays in the chat it lands in: WhatsApp and
// Telegram as a video, the web chat with its controls. Sent as a file, an old
// film found in an email had to be opened to be seen at all.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const video = require("../lib/playable-video");

const box = (type, ...parts) => { const body = Buffer.concat(parts), head = Buffer.alloc(8); head.writeUInt32BE(body.length + 8); head.write(type, 4, "latin1"); return Buffer.concat([head, body]); };
const u32 = (...n) => { const b = Buffer.alloc(n.length * 4); n.forEach((v, i) => b.writeInt32BE(v, i * 4)); return b; };
// An MP4's own description, with no pictures in it.
function film({ brand = "isom", codec = "avc1", turned = false, seconds = 7 } = {}) {
  const matrix = turned ? [0, 65536, 0, -65536, 0, 0, 0, 0, 0x40000000] : [65536, 0, 0, 0, 65536, 0, 0, 0, 0x40000000];
  return Buffer.concat([
    box("ftyp", Buffer.from(brand, "latin1"), u32(0), Buffer.from("isomavc1", "latin1")),
    box("mdat", Buffer.from("moov stsd avc1 in the pictures themselves")),
    box("moov", box("mvhd", u32(0, 0, 0, 600, 600 * seconds)),
      box("trak", box("tkhd", u32(0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...matrix, 1280 << 16, 720 << 16)), box("stsd", u32(0, 1), box(codec, u32(0, 0))))),
  ]);
}
const linked = () => {
  const sent = [];
  const wa = read("lib/platforms/whatsapp-linked.js");
  const source = ["shownMedia", "sendLinkedDocument"].map((f) => wa.match(new RegExp(`async function ${f}\\([^]*?\\n\\}`))[0]).join("\n");
  const send = vm.runInNewContext(`${source}\nsendLinkedDocument`, {
    Buffer, _open: true, _sock: { sendMessage: async (jid, payload) => { sent.push(payload); return { id: "sent" }; } },
    notConnected: () => new Error("not connected"), _gateSelfChat: (jid) => { if (jid !== "self") throw Error("Wrong recipient"); return jid; },
    remember: (v) => v, movedUnder: async (v) => v, require: () => ({ ...video, still: async () => "c3RpbGw=" }),
  });
  return { sent, send };
};

test("an MP4 with H.264 plays; what a chat app can't play goes as a file", () => {
  assert.equal(video.isPlayable(film()), true);
  assert.equal(video.isPlayable(film({ codec: "hvc1" })), false, "HEVC");
  assert.equal(video.isPlayable(film({ brand: "qt  " })), false, "a MOV");
  assert.equal(video.isPlayable(film().subarray(0, 90)), false, "cut short");
  for (const other of [Buffer.from("%PDF-1.7 avc1 stsd moov"), Buffer.alloc(0), null, "ftyp"]) assert.equal(video.isPlayable(other), false);
});

test("its length and shape are read, a phone's sideways film turned upright", () => {
  assert.deepEqual(video.shapeOf(film()), { seconds: 7, width: 1280, height: 720 });
  assert.deepEqual(video.shapeOf(film({ turned: true, seconds: 90 })), { seconds: 90, width: 720, height: 1280 });
  assert.deepEqual(video.shapeOf(Buffer.from("nothing")), {});
});

test("WhatsApp gets a video as a video, only in the person's own chat", async () => {
  const { sent, send } = linked(), bytes = film();
  await send("self", bytes, "dad.mp4", "application/octet-stream");
  assert.equal(sent[0].video, bytes);
  assert.equal(sent[0].document, undefined);
  assert.deepEqual([sent[0].mimetype, sent[0].caption, sent[0].seconds, sent[0].width, sent[0].height, sent[0].jpegThumbnail], ["video/mp4", undefined, 7, 1280, 720, "c3RpbGw="]);
  const mov = film({ brand: "qt  " });
  await send("self", mov, "dad.mov", "video/quicktime");
  assert.equal(sent[1].document, mov);
  await assert.rejects(send("someone-else", bytes, "dad.mp4", "video/mp4"), /Wrong recipient/);
  assert.equal(sent.length, 2);
});

test("Telegram gets a video as a video, and every app is told what it is", async () => {
  const sent = [];
  const source = read("lib/messaging.js");
  const send = vm.runInNewContext(`${source.match(/async function sendDocumentOnly\([^]*?\n\}/)[0]}\nsendDocumentOnly`, {
    PICTURE: /^image\//, require: () => video, sendTelegramDocument: async (...a) => sent.push(["document", ...a]),
    ctx: { bot: { sendVideo: async (...a) => sent.push(["video", ...a]) } },
  });
  await send("telegram", "c1", film(), "dad.mp4", "video/mp4");
  assert.equal(sent[0][0], "video");
  assert.deepEqual({ ...sent[0][3] }, { supports_streaming: true, width: 1280, height: 720, duration: 7 });
  await send("telegram", "c1", film({ codec: "hvc1" }), "dad.mp4", "video/mp4");
  assert.equal(sent[1][0], "document");
  assert.match(source, /isPlayable\(buffer\)\) mimeType = "video\/mp4";[\s\S]{0,1400}?\n  await sendShown\(/);
});

test("the web chat plays it, and a kept one can be played and sought", () => {
  const page = read("webapp/views/index.html"), server = read("webapp/server.js");
  assert.match(page, /row\.appendChild\(attVideo\(msg\.url \|\| blobUrl\(msg\.base64, msg\.mediaType\), msg\.filename\)\);/);
  assert.match(page, /addEventListener\('error', function \(\) \{ video\.remove\(\); \}\)/);
  const ranged = vm.runInNewContext(`${server.match(/function sendRanged\([^]*?\n\}/)[0]}\nsendRanged`);
  const ask = (range) => {
    const out = { status: 200, headers: {} };
    const res = { set: (k, v) => { out.headers[k] = v; return res; }, status: (s) => { out.status = s; return res; }, end: () => {}, send: (b) => { out.body = b.toString(); } };
    ranged({ get: () => range }, res, Buffer.from("0123456789"));
    return out;
  };
  assert.deepEqual([ask().status, ask().body], [200, "0123456789"]);
  assert.deepEqual([ask("bytes=2-4").status, ask("bytes=2-4").body, ask("bytes=2-4").headers["Content-Range"]], [206, "234", "bytes 2-4/10"]);
  assert.equal(ask("bytes=-3").body, "789");
  assert.equal(ask("bytes=20-").status, 416);
  assert.equal(server.match(/ {4}sendRanged\(req, res, /g).length, 2, "pages and files both");
});
