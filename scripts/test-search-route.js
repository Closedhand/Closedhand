const { test } = require('node:test');
const assert = require('node:assert/strict');
const { wantsMail } = require('../lib/search-route');
test('a source that is not mail is never answered from mail', () => {
  assert.equal(wantsMail({ source: 'whatsapp' }), false);
  assert.equal(wantsMail({ source: 'slack' }), false);
  assert.equal(wantsMail({ source: 'gmail_hi' }), true);
  assert.equal(wantsMail({ source: 'outlook' }), true);
  assert.equal(wantsMail({}), true);
  assert.equal(wantsMail({ type: 'email', source: 'whatsapp' }), true, 'an explicit type wins');
  assert.equal(wantsMail({ type: 'message' }), false);
});

// Asked for a flight on 3 December last year, the LLM searched 365 days back
// on 14 December, eleven days short, every time: the tool said "Max 365" and
// it counted the days itself. A date reaches the day it names.
test('a search from a date reaches that date, whatever its distance', () => {
  const { searchDays } = require('../lib/search-route');
  const now = Date.parse('2026-12-14T00:30:00Z');
  const days = searchDays({ since: '2025-12-01' }, now);
  assert.ok(now - days * 86400000 <= Date.parse('2025-12-01T00:00:00Z'), 'reaches the start of the day named');
  assert.ok(days > 365);
  assert.equal(searchDays({ days: 30 }, now), 30);
  assert.equal(searchDays({ since: '2025-12-01', days: 30 }, now), days, 'a date wins over days');
  assert.equal(searchDays({ since: 'last winter', days: 30 }, now), 30, 'something not a date leaves days');
  assert.equal(searchDays({ since: '2027-01-01' }, now), null, 'a date to come is no reach back');
  assert.equal(searchDays({}, now), null);
});

test('search_cache takes a date, every path of it reaches that far, and no cap is claimed', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const defs = fs.readFileSync(path.join(__dirname, '..', 'lib/tools/definitions.js'), 'utf8');
  const at = defs.indexOf('name: "search_cache"');
  const schema = defs.slice(at, defs.indexOf('activityDescription', at));
  assert.match(schema, /since: \{ type: "string"/);
  assert.doesNotMatch(schema, /Max 365/);
  const handlers = fs.readFileSync(path.join(__dirname, '..', 'lib/tools/handlers.js'), 'utf8');
  const h = handlers.slice(handlers.indexOf('case "search_cache": {'), handlers.indexOf('case "read_cached_record": {'));
  assert.match(h, /const asked = require\("\.\.\/search-route"\)\.searchDays\(toolInput\);/);
  assert.doesNotMatch(h, /toolInput\.days/, 'every path takes the reach from searchDays');
  // And each result says the dates it searched, so a miss short of the date
  // looked for reads as that, not as the wrong words.
  const access = fs.readFileSync(path.join(__dirname, '..', 'lib/services/data-access.js'), 'utf8');
  const fn = access.slice(access.indexOf('async function searchCacheFn'), access.indexOf('\nasync function', access.indexOf('async function searchCacheFn') + 10));
  assert.match(fn, /const searched = anyTime \? "all mail, from any time" : `mail from \$\{new Date\(Date\.now\(\) - days \* 86400000\)\.toISOString\(\)\.slice\(0, 10\)\} to today`;/);
  assert.equal((fn.match(/\bsearched,/g) || []).length, 2, 'in the copy\'s answer and the mailboxes\'');
  assert.match(fn, /No results found in \$\{searched\}\./);
});
