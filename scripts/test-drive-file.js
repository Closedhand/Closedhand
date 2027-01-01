// One Drive file, from whichever connected Google account holds it
// (lib/drive-file.js): found by its id or a link, sent, read and kept, with
// nobody asked to sign in to an account that is connected already.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const ctx = require("../lib/context");
const google = require("../lib/services/google");
const drive = require("../lib/drive-file");

const DECK = "1bQm4RtYxWvUeKp0sHdNfGa7ZcLj2oTi9", DOC = "1dGv8LkPzXnBqWm3JhRy5TcFs0UeAo6Ki", SHUT = "1zZz4RtYxWvUeKp0sHdNfGa7ZcLj2oTi9";
const HELD = {
  google: {},
  google_extra_work: { [DECK]: { name: "Spring deck.pdf", mimeType: "application/pdf", size: "2048", webViewLink: `https://drive.google.com/file/d/${DECK}/view` }, [DOC]: { name: "Price list", mimeType: "application/vnd.google-apps.document", webViewLink: `https://docs.google.com/document/d/${DOC}/edit` } },
};
let asked = [], had = [];
function connect(extra = {}) {
  ctx.activeUserId = "u-drive";
  ctx.activeUserStore = { profile: {}, connections: { google: { metadata: { email: "dia@example.com" } }, google_extra_work: { metadata: { email: "dia@orchard.example", ...extra } } } };
  asked = []; had = [];
}
google.googleApiRequest = async (method, url, body, store, key) => {
  const id = decodeURIComponent(/files\/([^?/]+)/.exec(url)[1]);
  asked.push(key);
  if (id === SHUT) throw new Error("Google API timeout");
  if (!HELD[key][id]) throw new Error(`Google API 404: File not found: ${id}.`);
  return { id, ...HELD[key][id] };
};
google.googleDownload = async (url, dest, store, key) => {
  had.push([key, url]);
  fs.writeFileSync(dest, `bytes from ${key}`);
  return { size: fs.statSync(dest).size, type: "application/pdf" };
};

test("a file is found in whichever account holds it, the one named asked first", async () => {
  connect();
  const found = await drive.find(DECK);
  assert.equal(found.key, "google_extra_work");
  assert.deepEqual(asked, ["google", "google_extra_work"]);
  asked = [];
  await drive.find(DECK, "orchard");
  assert.deepEqual(asked, ["google_extra_work"], "named, it is asked first");
  await assert.rejects(drive.find(DECK, "nobody"), /No Google account matches/);
  asked = [];
  assert.equal((await drive.find(DECK, "dia@example.com")).key, "google_extra_work", "the wrong one named still finds it");
});

test("it is downloaded with the account that holds it, a Google Doc too", async () => {
  connect();
  const deck = await drive.bytes(await drive.find(DECK));
  assert.equal(deck.buffer.toString(), "bytes from google_extra_work");
  assert.equal(deck.name, "Spring deck.pdf");
  const doc = await drive.bytes(await drive.find(DOC));
  assert.deepEqual([doc.name, doc.mimeType], ["Price list.pdf", "application/pdf"]);
  assert.ok(had.every(([key]) => key === "google_extra_work"));
  assert.match(had[1][1], /\/export\?mimeType=application%2Fpdf$/);
  const words = await drive.withFile(await drive.find(DOC), "text", async (f) => f.mime);
  assert.equal(words, "text/plain");
});

test("an id copied a letter out is read as the one that was listed", async () => {
  connect();
  const slip = DECK.slice(0, 2) + "V" + DECK.slice(2);
  await assert.rejects(drive.find(slip), /Find it again with drive_search and copy its id exactly/);
  drive.noteListed([{ id: DECK, name: "Spring deck.pdf" }, { id: DOC, name: "Price list" }]);
  assert.equal((await drive.find(slip)).id, DECK);
  assert.equal(drive.meant("x".repeat(33)), null, "one near nothing listed is not guessed at");
  drive.noteListed([{ id: DECK.slice(0, -1) + "Z" }]);
  assert.equal(drive.meant(DECK.slice(0, -1) + "Q"), null, "two as close as each other settle nothing");
  ctx.activeUserId = "u-other";
  assert.equal(drive.meant(slip), null, "what one person was shown is never another's");
});

test("a file nobody holds says which account was not looked in; any other failure is said as it is", async () => {
  connect({ reconnect_required: true });
  await assert.rejects(drive.find(DECK.split("").reverse().join("")), /need signing in again: dia@orchard\.example/);
  connect();
  await assert.rejects(drive.find(SHUT), /timeout/);
  await assert.rejects(drive.find("not an id"), /not a Drive file id/);
});

test("a link to one of their own files is had through the connected account", async () => {
  connect();
  const { fetchFile, sharedInstead, sharedFile } = require("../lib/file-from-link");
  const none = async () => assert.fail("went to the web for it");
  for (const link of [`https://drive.google.com/uc?id=${DECK}&export=download`, `https://drive.google.com/file/d/${DECK}/view?usp=drivesdk`, `https://drive.google.com/open?id=${DECK}`]) {
    assert.equal((await fetchFile(link, { fetch: none })).name, "Spring deck.pdf", link);
    assert.ok(sharedFile(link), link);
  }
  const doc = await fetchFile(`https://docs.google.com/document/d/${DOC}/edit`, { fetch: none });
  assert.equal(doc.name, "Price list.docx", "from a link, as one that can be edited");
  assert.equal((await sharedInstead([null, `https://drive.google.com/uc?id=${DECK}&export=download`], { fetch: none })).name, "Spring deck.pdf", "so a browser met by a sign-in never asks for one");
  assert.equal(drive.fromLink(`https://drive.google.com/drive/folders/${DECK}`), null);
  assert.equal(drive.fromLink(`https://drive.google.com.example.net/file/d/${DECK}/view`), null);
  assert.equal(await drive.theirs(`https://drive.google.com/file/d/${DECK.split("").reverse().join("")}/view`), null, "someone else's is left to the link");
  await assert.rejects(fetchFile(`https://drive.google.com/file/d/${DECK}/view`, { fetch: none, maxBytes: 5 }), /Give them its link: https:\/\/drive\.google\.com/);
  ctx.activeUserStore = null;
  assert.equal(await drive.theirs(`https://drive.google.com/file/d/${DECK}/view`), null, "nothing connected");
});

test("a Google sign-in for what is connected is not asked of them, once", () => {
  const { alreadyConnected } = require("../lib/sign-in-wall");
  const at = (to) => `https://accounts.google.com/v3/signin/accountchooser?continue=${encodeURIComponent(to)}`;
  const mine = [{ email: "dia@example.com" }, { email: "dia@orchard.example", needsSignIn: true }], now = Date.now();
  const said = alreadyConnected("s1", at("https://drive.google.com/drive/folders/1"), mine, now);
  assert.match(said, /dia@example\.com are already connected/);
  assert.doesNotMatch(said, /orchard/, "one that needs signing in again is not called connected");
  assert.equal(alreadyConnected("s1", at("https://drive.google.com/drive/folders/1"), mine, now + 60000), null, "met again, the page itself is what is needed");
  assert.equal(alreadyConnected("s2", at("https://www.youtube.com/"), mine, now), null, "another Google site wants its own sign-in");
  assert.equal(alreadyConnected("s3", "https://accounts.example.net/login?continue=https://drive.google.com/", mine, now), null);
  assert.equal(alreadyConnected("s4", at("https://docs.google.com/"), [], now), null);
});

test("every tool that takes a Drive file goes through it", () => {
  const src = read("lib/tools/handlers.js");
  const part = (name) => { const at = src.indexOf(`case "${name}": {`); return src.slice(at, src.indexOf('\n    case "', at + 10)); };
  for (const n of ["drive_read", "drive_send_file"]) assert.match(part(n), /drive\.find\(toolInput\.file_id, toolInput\.account\)/, n);
  for (const n of ["drive_search", "drive_list_recent"]) assert.match(part(n), /require\("\.\.\/drive-file"\)\.noteListed\(raw\)/, n);
  assert.equal(src.split('require("../drive-file").find(toolInput.drive_file_id, toolInput.account)').length, 3, "a calendar event made and one changed");
  assert.match(part("api_request"), /method === "GET" && \(toolInput\.save_file \|\| \/\[\?&\]alt=media\\b\/\.test\(url\)\)/, "a file asked for by address comes back as a file");
  const one = src.slice(src.indexOf("async function oneDriveFile("), src.indexOf("const oneDriveEntry"));
  assert.match(one, /listMicrosoftAccounts\(ctx\.activeUserStore\)/, "OneDrive looks in every account too");
  const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
  assert.ok(INTERNAL_TOOLS.find((t) => t.name === "drive_send_file").input_schema.properties.account);
});
