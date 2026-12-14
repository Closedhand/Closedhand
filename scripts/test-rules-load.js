// The person's rules reach Closedhand when their data loads at the start of
// each message (user-store.js UserStore.load). The query already asks only for
// active rules; a second filter on a column it never selects dropped them all,
// so rules set on the dashboard never applied and those set in chat lasted one
// message.
const assert = require("assert");
const path = require("path");

const RULES = [
  { id: "r1", rule: "Reply in British English.", source: "user", kind: "preference" },
  { id: "r2", rule: "Never book anything before 9am.", source: "chat", kind: "preference" },
];
const asked = [];
function query(table) {
  const q = {
    _filters: [],
    then(resolve, reject) {
      const data = table === "user_rules" ? RULES : null;
      return Promise.resolve({ data, error: null, count: 0 }).then(resolve, reject);
    },
  };
  for (const m of ["select", "eq", "neq", "in", "order", "limit", "single", "maybeSingle", "gte", "lte", "is", "not", "or", "range", "filter", "match"]) {
    q[m] = (...args) => { if (table === "user_rules") asked.push([m, ...args]); return q; };
  }
  return q;
}
const fake = { from: query, rpc: () => query("rpc") };
const dbPath = require.resolve(path.join(__dirname, "..", "lib", "db"));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { supabase: fake } };

(async () => {
  const UserStore = require(path.join(__dirname, "..", "user-store.js"));
  const store = await (UserStore.UserStore || UserStore).load("u-test");
  assert.ok(asked.some(([m, k, v]) => m === "eq" && k === "active" && v === true), "asks only for active rules");
  assert.deepStrictEqual(store.userRules.map((r) => r.rule), RULES.map((r) => r.rule), "every active rule loads");
  console.log("test-rules-load: ok");
  process.exit(0);
})().catch((e) => { console.error("test-rules-load: FAILED", e.message); process.exit(1); });
