// An indexing pass ends when its person's account is deleted partway. It
// used to carry on: every write failed on the missing profile, and each item
// left was still embedded first, minutes of work for no one.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.join(__dirname, "..");

function stub(rel, exports) {
  const file = require.resolve(path.join(root, rel));
  require.cache[file] = { id: file, filename: file, loaded: true, exports };
}

// A database whose profile goes once the first item is written, as when the
// account is deleted while a pass runs.
function db() {
  const state = { profile: true, writes: 0 };
  const fk = { code: "23503", message: 'insert or update on table "data_vectors" violates foreign key constraint "service_vectors_user_id_fkey"' };
  const client = {
    from(table) {
      const q = { _table: table };
      for (const m of ["select", "eq", "in", "order", "range", "limit", "delete", "update"]) q[m] = () => q;
      q.upsert = () => {
        q._write = true;
        return q;
      };
      q.single = () => q;
      q.maybeSingle = () => q;
      q.then = (res, rej) => {
        let out = { data: [], error: null };
        if (table === "profiles") out = { data: state.profile ? { id: "u" } : null, error: null };
        else if (table === "data_vectors" && q._write) {
          if (!state.profile) out = { data: null, error: fk };
          else { state.writes++; state.profile = false; out = { data: { id: "v" + state.writes }, error: null }; }
        }
        return Promise.resolve(out).then(res, rej);
      };
      return q;
    },
  };
  return { client, state };
}

test("a pass stops embedding once the account it is for is deleted", async () => {
  const { client, state } = db();
  let embedded = 0;
  stub("user-store.js", { supabase: client, UserStore: {} });
  stub("lib/local-models.js", { localEmbed: async (texts) => { embedded += texts.length; return texts.map(() => [0.1, 0.2]); } });
  stub("lib/idle.js", { touch() {} });
  stub("lib/model-jobs.js", { withSettings: (_u, fn) => fn() });
  const usi = require.resolve(path.join(root, "lib/services/usi.js"));
  delete require.cache[usi];
  const { indexItems } = require(usi);

  // 40 long items: each has a first piece and more after it.
  const long = "word ".repeat(600);
  const items = Array.from({ length: 40 }, (_, i) => ({ external_id: "m" + i, text: `Subject ${i}\n${long}` }));
  const said = [];
  const log = console.log;
  console.log = (...a) => said.push(a.join(" "));
  let out;
  try { out = await indexItems("u", "email", "email", items, { scoped: true, quiet: true }); } finally { console.log = log; }

  assert.equal(out.gone, true, "the pass says it ended because the account went");
  assert.equal(state.writes, 1, "nothing is written after the account is gone");
  // One batch of first pieces was embedded before the account went. Every
  // later batch, and every item's other pieces, would have been embedded
  // for no one.
  assert.ok(embedded <= 8, `embedded ${embedded} pieces after the account went`);
  // Said once, as what it is: the database's refusal is never logged raw.
  assert.deepEqual(said.filter((l) => /^\[USI\]/.test(l)), ["[USI] Stopped indexing email: the account was deleted"]);
});

test("tool waits find nothing to do when there is no profile", () => {
  const src = require("node:fs").readFileSync(path.join(root, "lib/tool-waits.js"), "utf8");
  assert.match(src, /from\("profiles"\)\.select\("settings"\)\.eq\("id", userId\)\.maybeSingle\(\)/);
});
