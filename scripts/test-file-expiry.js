// Files kept by Closedhand are deleted on time: a file the person sent 90
// days after Closedhand last used it, a working copy (fetched from their
// mail, Drive or a chat, or too big for the web chat) a day on, since the
// original stays where it came from. Every copy goes, the copy on disk too.
// Nothing Closedhand sends is listed as a file: what it makes is a page, and
// Files left the Pages tab. All ids invented.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { deleteOldFiles } = require("../lib/file-expiry");

const DAY = 86400000, NOW = Date.parse("2026-10-26T00:00:00Z");
const ago = (days) => new Date(NOW - days * DAY).toISOString();

function fakeDb(rows, projects = []) {
  const removed = [];
  const db = {
    storage: { from: () => ({ remove: async (paths) => { removed.push(...paths); return {}; } }) },
    from: (table) => {
      if (table === "projects") return { select: async () => ({ data: projects, error: null }) };
      const f = [];
      const q = {
        select() { return q; },
        eq(k, v) { f.push((r) => r[k] === v); return q; },
        neq(k, v) { f.push((r) => r[k] !== v); return q; },
        lt(k, v) { f.push((r) => r[k] < v); return q; },
        in(k, vs) { f.push((r) => vs.includes(r[k])); return q; },
        delete() { q.deleting = true; return q; },
        then(ok, bad) {
          const hit = rows.filter((r) => f.every((t) => t(r)));
          if (q.deleting) { for (const r of hit) rows.splice(rows.indexOf(r), 1); return Promise.resolve({ error: null }).then(ok, bad); }
          return Promise.resolve({ data: hit.map((r) => ({ ...r })), error: null }).then(ok, bad);
        },
      };
      return q;
    },
  };
  return { db, removed };
}

test("a file sent goes 90 days after its last use, a working copy a day on, and every copy with it", async () => {
  const rows = [
    { user_id: "u1", attachment_id: "att_1", storage_path: "u1/att_1", direction: "in", created_at: ago(120), last_used_at: ago(91) },
    { user_id: "u1", attachment_id: "att_2", storage_path: "u1/att_2", direction: "in", created_at: ago(120), last_used_at: ago(89) },
    { user_id: "u1", attachment_id: "att_3", storage_path: "u1/att_3", direction: "working", created_at: ago(2) },
    { user_id: "u1", attachment_id: "att_4", storage_path: "u1/att_4", direction: "working", created_at: new Date(NOW - 3600000).toISOString() },
    { user_id: "u1", attachment_id: "att_out_5", storage_path: "u1/att_out_5", direction: "out", created_at: ago(6) },
    { user_id: "u1", attachment_id: "att_6", storage_path: "u1/att_6", direction: "in", created_at: ago(300), last_used_at: ago(200) },
    { user_id: "u1", attachment_id: "att_7", storage_path: "u1/att_7", direction: "chat", created_at: ago(30), last_used_at: ago(30) },
    { user_id: "u1", attachment_id: "att_8", storage_path: "u1/att_8", direction: "chat", created_at: ago(100), last_used_at: ago(95) },
  ];
  const projects = [{ context: [{ kind: "file", id: "att_6", title: "Floor plan.pdf" }, { kind: "note", id: "note_1" }] }];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-files-"));
  for (const name of ["att_1.pdf", "att_2.jpg", "att_3.pdf", "att_4.png", "att_9.pdf", "att_10.pdf"]) {
    fs.writeFileSync(path.join(dir, name), "x");
    const t = name === "att_10.pdf" ? new Date(NOW - 60000) : new Date(NOW - 2 * 3600000);
    fs.utimesSync(path.join(dir, name), t, t);
  }
  const { db, removed } = fakeDb(rows, projects);
  assert.equal(await deleteOldFiles(db, NOW, dir), 4);
  assert.deepEqual(rows.map((r) => r.attachment_id), ["att_2", "att_4", "att_6", "att_7"], "a file a project holds stays as long as the project, and one sent in the conversation as long as one the person sent");
  assert.deepEqual(removed.sort(), ["u1/att_1", "u1/att_3", "u1/att_8", "u1/att_out_5"]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ["att_10.pdf", "att_2.jpg", "att_4.png"], "the disk copies go too, and one deleted on the dashboard, but never one just arriving");
  fs.rmSync(dir, { recursive: true });
  assert.match(read("index.js"), /require\("\.\/lib\/file-expiry"\)\.start\(\);/);
  assert.doesNotMatch(read("lib/attachments.js"), /cleanupOldAttachments|ATTACHMENT_MAX_AGE_MS/, "the old cleanup, which nothing ran, is gone");
  const att = read("lib/attachments.js");
  assert.equal((att.match(/usedNow\(userId, attachmentId\);/g) || []).length, 2, "reading it or attaching it to an email counts as use");
  assert.match(read("migrations/073_attachment_last_used.sql"), /UPDATE attachments SET last_used_at = created_at WHERE last_used_at IS NULL;/);
  assert.match(read("webapp/views/dashboard.html"), /'Files you\\u2019ve sent Closedhand\. Automatically deleted from Closedhand\\u2019s records 90 days after they were last used\.'/);
});

// A picture held back, never seen, goes a day on, as a working copy does; one
// sent when asked for in that day is kept as any sent picture.
test("a picture held back, unseen, is deleted a day on, and one sent when asked for is kept", async () => {
  const rows = [
    { user_id: "u1", attachment_id: "att_h1", storage_path: "u1/att_h1", direction: "held", created_at: ago(2), last_used_at: ago(2) },
    { user_id: "u1", attachment_id: "att_h2", storage_path: "u1/att_h2", direction: "held", created_at: new Date(NOW - 3600000).toISOString(), last_used_at: new Date(NOW - 3600000).toISOString() },
    { user_id: "u1", attachment_id: "att_h3", storage_path: "u1/att_h3", direction: "chat", created_at: ago(2), last_used_at: ago(1) },
  ];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ch-files-"));
  const { db, removed } = fakeDb(rows, []);
  assert.equal(await deleteOldFiles(db, NOW, dir), 1);
  assert.deepEqual(rows.map((r) => r.attachment_id), ["att_h2", "att_h3"]);
  assert.deepEqual(removed, ["u1/att_h1"]);
  fs.rmSync(dir, { recursive: true });
});

test("a fetched file is a working copy, never one the person sent, and nothing sent is filed as a file", () => {
  assert.match(read("lib/services/data-access.js"), /buffer, ext, fileName: filename, direction: "working",/);
  const messaging = read("lib/messaging.js");
  assert.doesNotMatch(messaging, /recordOutgoingFile|FILE_ORIGIN_LABELS|saved on your dashboard|too large/);
  assert.match(messaging, /sendToUser\(chatId, \{ type: "file", filename, mediaType: mimeType \|\| "application\/octet-stream", size: buffer\.length, url: `\/api\/files\/\$\{encodeURIComponent\(id\)\}\/download`, id: keptAs \|\| id \}\);/, "a big file in the web chat is a link, never refused");
  assert.match(read("webapp/views/index.html"), /var url = msg\.url \|\| \('data:'/);
  assert.match(messaging, /async function sendDocument\(chatId, buffer, filename, mimeType, opts\) \{\n\s*return sendDocumentToPlatform\(/);
  const server = read("webapp/server.js");
  assert.doesNotMatch(server, /app\.get\("\/api\/files", |app\.delete\("\/api\/files", /);
  assert.match(server, /\.eq\("direction", "in"\)\n\s*\.order\("created_at", \{ ascending: false \}\)/, "Files you've sent lists what the person sent");
});

test("working copies are kept with Closedhand's data, never inside the app", () => {
  // Worked out from the code's folder, they went inside the Mac app: the
  // signed app changed, so each update downloaded the whole app instead of
  // its difference, and the copies went with every update.
  const src = read("lib/attachments.js");
  const where = (proc) => new Function("process", "path", "__dirname", src.match(/const BOT_DIR = [^\n]+\n/)[0] + src.match(/const ATTACHMENTS_DIR = [^\n]+\n/)[0] + "return ATTACHMENTS_DIR;")(proc, path, path.join(__dirname, "..", "lib"));
  const data = path.join(os.tmpdir(), "closedhand-fixture-storage");
  assert.equal(where({ env: { STORAGE_DIR: data } }), path.join(data, "attachment-copies"), "beside the lasting copies, not in their folder");
  assert.equal(where({ env: {} }), path.resolve(__dirname, "..", "attachments"), "a checkout run by hand keeps them beside the code");
  // A record saved with the old folder is read and fetched again into the new one.
  assert.match(src, /const localPath = \(att\) => path\.join\(ATTACHMENTS_DIR, path\.basename\(att\.filePath \|\| `\$\{att\.id\}\.\$\{att\.ext\}`\)\);/);
  assert.match(src, /try \{ fs\.writeFileSync\(local, buffer\); \}/);
  assert.doesNotMatch(src, /fs\.writeFileSync\(att\.filePath/);
});
