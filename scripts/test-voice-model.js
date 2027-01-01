// The bundled voice is Kokoro's full-size model. The compressed q8 file
// produced invalid audio on Intel's newest server chips (Xeon 8573C,
// 6973P-C) while the full model was correct on every machine tested.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const manifest = require("../lib/speech/assets.json");

test("the full-size model is bundled and loaded as full size", () => {
  const model = manifest.files.find((f) => f.path.startsWith("onnx/"));
  assert.deepEqual(model, { path: "onnx/model.onnx", bytes: 325532232, sha256: "8fbea51ea711f2af382e88c833d9e288c6dc82ce5e98421ea61c058ce21a34cb" });
  assert.equal(manifest.voice, "af_heart", "the same voice");
  const worker = fs.readFileSync(path.join(__dirname, "..", "lib", "speech", "worker.js"), "utf8");
  assert.match(worker, /dtype: "fp32", device: "cpu", local_files_only: true,/);
  assert.doesNotMatch(worker, /dtype: "q8"/);
});

test("a model the manifest no longer lists is removed from the voice folder, not shipped", async () => {
  const os = require("node:os");
  const { prune } = require("./prepare-voice");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-"));
  for (const f of ["onnx/model.onnx", "onnx/model_quantized.onnx", "voices/af_heart.bin", "voices/old_voice.bin"]) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), "x");
  }
  await prune(dir);
  assert.ok(fs.existsSync(path.join(dir, "onnx/model.onnx")), "a listed file stays");
  assert.ok(fs.existsSync(path.join(dir, "voices/af_heart.bin")), "a listed voice stays");
  assert.ok(!fs.existsSync(path.join(dir, "onnx/model_quantized.onnx")), "the dropped q8 model goes");
  assert.ok(!fs.existsSync(path.join(dir, "voices/old_voice.bin")), "an unlisted voice goes");
  fs.rmSync(dir, { recursive: true, force: true });
});

// The site the voice files come from gave gateway errors for minutes on end
// and stopped two releases (2026-12-23).
test("a voice download that fails is tried again until it is right, and gives up in the end", async (t) => {
  const os = require("node:os");
  const crypto = require("node:crypto");
  const { prepare } = require("./prepare-voice");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-"));
  const body = "a voice";
  const list = { repository: "example/voice", revision: "1", files: [{ path: "onnx/m.onnx", bytes: body.length, sha256: crypto.createHash("sha256").update(body).digest("hex") }] };
  const real = global.fetch;
  t.after(() => { global.fetch = real; fs.rmSync(dir, { recursive: true, force: true }); });
  let asked = 0;
  global.fetch = async () => { asked++; if (asked === 1) throw new Error("no connection"); return asked === 2 ? new Response("", { status: 504 }) : new Response(asked === 3 ? "a vo" : body); };
  await prepare(dir, list, [0, 0, 0]);
  assert.equal(asked, 4, "no connection, a gateway error and a cut-off file are each tried again");
  assert.equal(fs.readFileSync(path.join(dir, "onnx/m.onnx"), "utf8"), body);
  await prepare(dir, list, []);
  assert.equal(asked, 4, "a file already here is not fetched");
  fs.rmSync(path.join(dir, "onnx/m.onnx"));
  global.fetch = async () => { asked++; return new Response("", { status: 504 }); };
  await assert.rejects(prepare(dir, list, [0]), /HTTP 504/);
  assert.equal(asked, 6);
  assert.deepEqual(fs.readdirSync(path.join(dir, "onnx")), [], "nothing half fetched is left");
});

test("the Mac build keeps the voice files, saved before the rest of it can fail", () => {
  const yml = fs.readFileSync(path.join(__dirname, "..", ".github", "workflows", "build-desktop.yml"), "utf8").split("\n  build:\n")[1];
  const at = (s) => { const i = yml.indexOf(s); assert.ok(i > 0, s); return i; };
  assert.ok(at("actions/cache/restore@") < at("name: Fetch the voice files") && at("name: Fetch the voice files") < at("actions/cache/save@") && at("actions/cache/save@") < at("desktop/build.sh"));
  const build = fs.readFileSync(path.join(__dirname, "..", "desktop", "build.sh"), "utf8");
  for (const dir of ["voice/kokoro-v1", "listen/whisper-base"]) {
    assert.ok(yml.includes(`desktop/.cache/${dir}`) && build.includes(`"$CACHE/${dir}"`), dir);
  }
});
