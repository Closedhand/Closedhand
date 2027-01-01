// A WhatsApp reply keeps the message it answers, in every chat: "yes of
// course" in another chat said nothing about what was agreed once stored on
// its own, so Closedhand read the reply as covering something else.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { unwrap, quoteOf, sentWith, replyLine } = require('../lib/whatsapp-quote');
const rules = require('../lib/project-rules');

const reply = (kind, quoted, extra = {}) => ({ [kind]: { text: 'Yes of course', caption: 'Yes of course', contextInfo: { quotedMessage: quoted, ...extra } } });

// 2026-12-07: cut at 300, a quote ended in half an emoji, which the database
// refused along with the messages saved beside it.
test('a long quote is cut short, never through an emoji', () => {
  const q = quoteOf(reply('extendedTextMessage', { conversation: 'a'.repeat(299) + '\u{1F600} and more after it' }));
  assert.equal(q.text, 'a'.repeat(299), 'the emoji that would not fit is left out whole');
  assert.ok(q.text.isWellFormed());
  assert.equal(quoteOf(reply('extendedTextMessage', { conversation: 'a'.repeat(298) + '\u{1F600}' })).text, 'a'.repeat(298) + '\u{1F600}', 'one that fits stays');
});

test('a reply in another chat reads with the message it answers', () => {
  const q = quoteOf(reply('extendedTextMessage', { conversation: 'Can Rowan bring the boxes round on Friday?' }, { participant: '447700900111@s.whatsapp.net' }));
  assert.deepEqual(q, { text: 'Can Rowan bring the boxes round on Friday?', who: null, from: '447700900111@s.whatsapp.net' });
  const line = replyLine(q, 'me');
  assert.equal(line, '[replying to a message from me: "Can Rowan bring the boxes round on Friday?"]');
  assert.equal(rules.splitReply(`${line}\nYes of course`).quoted, 'Can Rowan bring the boxes round on Friday?', 'stored in the shape every reply takes');
  assert.equal(replyLine(q, null), '[replying to an earlier message: "Can Rowan bring the boxes round on Friday?"]');
});

test('a picture or file with a caption carries its reply the same way', () => {
  for (const kind of ['imageMessage', 'videoMessage', 'documentMessage']) {
    assert.equal(quoteOf(reply(kind, { conversation: 'Which floor plan?' }))?.text, 'Which floor plan?', kind);
  }
  assert.equal(quoteOf({ conversation: 'no reply here' }), null);
  assert.equal(quoteOf(reply('extendedTextMessage', { senderKeyDistributionMessage: {} })), null, 'nothing a person sent');
  assert.equal(quoteOf(reply('extendedTextMessage', { documentWithCaptionMessage: { message: { documentMessage: { caption: 'The lease' } } } })).text, 'The lease');
});

test("Closedhand's own message is named as its own, without the stamp", () => {
  const q = quoteOf(reply('extendedTextMessage', { conversation: '✊ *Closedhand:* 📦 Van is booked' }));
  assert.equal(q.who, 'Closedhand');
  assert.equal(q.text, '📦 Van is booked');
  assert.equal(quoteOf(reply('extendedTextMessage', { conversation: 'Van is booked' }, { stanzaId: 'ABC1' }), new Set(['ABC1'])).who, 'Closedhand');
  assert.equal(quoteOf(reply('extendedTextMessage', { conversation: 'a "quote"] inside' })).text, 'a "quote" ] inside', 'cannot close the line early');
});

test('every chat stores its replies with the quote, named as that chat names people', () => {
  const linked = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const ingest = linked.slice(linked.indexOf('async function ingestMessages'), linked.indexOf('// --- The conversation, in the self-chat'));
  assert.match(ingest, /const quote = quoteOf\(inner, _sentIds\)/);
  assert.match(ingest, /isSelfJid\(by\) \? "me"/, 'the person is "me", as their own messages are');
  assert.match(ingest, /const text = quote \? `\$\{replyLine\(quote, writer\)\}\\n\$\{said\}` : said;/);
  assert.match(linked, /const bare = media \? null : quoteOf\(unwrap\(msg\.message\), _sentIds\);\n\s*const quoted = !bare\?\.noWords \? bare : await sentWith\(_ownerUserId, bare,/, 'the self-chat reads replies the same way');
  assert.match(linked, /quoted\.own \? "your own message" : "an earlier message"/);
  assert.match(ingest, /messageAssociation\?\.parentMessageKey\?\.id/, 'pictures sent together are stored as such');
  assert.ok(!/function extractQuoted/.test(linked), 'one reader of quotes');
});

// "Can you try doing this again", said to one of four pictures sent together,
// reached Closedhand as those words alone: the picture replied to had no words
// of its own, and the ones sent with it were on another (2026-12-23).
test('a reply to something with no words is still a reply, and says what it is to', () => {
  const said = (quoted) => quoteOf(reply('extendedTextMessage', quoted, { stanzaId: 'P2' }));
  assert.deepEqual(said({ imageMessage: {} }), { text: '(a picture)', who: null, from: null, noWords: true, id: 'P2' });
  for (const [quoted, text] of [[{ audioMessage: { ptt: true } }, '(a voice note)'], [{ documentMessage: { fileName: 'lease.pdf' } }, '(a file, lease.pdf)'],
    [{ albumMessage: {} }, '(pictures sent together)'], [{ pollCreationMessageV3: { name: 'Which day?' } }, '(a poll, Which day?)'], [{ viewOnceMessage: { message: { videoMessage: {} } } }, '(a video)']]) assert.equal(said(quoted).text, text);
  assert.equal(rules.splitReply(`${replyLine(said({ imageMessage: {} }), 'Ana')}\nlovely`).quoted, '(a picture)');
});

test('a reply to one of several pictures reads with the words sent with them', async () => {
  const at = '2026-03-04T14:25:03.000Z';
  const pic = (id, words = '', over = {}) => ({ external_id: `wa-${id}`, data: { id: `wa-${id}`, chat: 'self', sender: 'me', date: at, file: { kind: 'image' }, text: `[file: image.jpg]${words ? ' ' + words : ''}`, ...over } });
  let rows = [];
  const supabase = { from: () => { const tests = []; const q = { select: () => q,
    eq: (k, v) => { tests.push((r) => (k === 'user_id' ? v === 'u1' : k === 'source' ? v === 'whatsapp' : k === 'external_id' ? r.external_id === v : r.data[k.slice(7)] === v)); return q; },
    gte: (k, v) => { tests.push((r) => r.data.date >= v); return q; }, lte: (k, v) => { tests.push((r) => r.data.date <= v); return q; },
    limit: async (n) => ({ data: rows.filter((r) => tests.every((t) => t(r))).slice(0, n) }) }; return q; } };
  const to = (id, extra = {}) => sentWith('u1', { text: '(a picture)', who: null, from: null, noWords: true, id, ...extra }, { supabase, zone: async () => 'Europe/London' });
  const asked = 'This lamp part did not fit. Can you find one that does? And buy it too';
  rows = [pic('P1'), pic('P2'), pic('P3', asked), pic('P4'), pic('X1', 'a different day', { date: '2026-03-05T14:25:03.000Z' }), pic('X2', 'someone else', { chat: 'ana', sender: 'Ana' })];
  const got = await to('P2');
  assert.equal(got.text, asked);
  assert.equal(got.own, true);
  rows = [pic('P1', '', { album: 'A1' }), pic('P3', asked, { album: 'A1' }), pic('P9', 'another set', { album: 'A2' })];
  assert.equal((await to('A1')).text, asked, 'or to the group itself');
  rows = [pic('P1'), pic('P2')];
  assert.equal((await to('P1')).text, '(2 pictures, sent 4 March at 14:25)', 'no words on any: how many and when');
  assert.equal((await to('gone')).text, '(a picture)', 'not stored: what it is');
  assert.equal((await to('P1', { who: 'Closedhand' })).text, '(a picture)');
  rows = [pic('P1', '[replying to an earlier message: "which one?"]\nx', { text: '[replying to an earlier message: "which one?"]\n[file: image.jpg] this one' })];
  assert.equal((await to('P1')).text, 'this one', 'its words, never the reply it was itself');
});

const CHANGES = (take) => 'let _selfJid = "447700900222@s.whatsapp.net", _selfLid = "99887766@lid";\n'
  + ['function bareJid(', 'function isSelfJid(', 'function selfNorm(', 'function idsOf(', 'async function sameId(', 'async function mayChange(', 'async function changeStored('].map(take).join('');

// Everyone in a chat can see its messages' ids, and the library passes a change
// on without checking who sent it.
test('a stored WhatsApp message changes only for whoever wrote it, in its own chat; a group admin may delete', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const take = (start) => { const at = src.indexOf(start); assert.ok(at >= 0, start); return src.slice(at, src.indexOf('\n}\n', at) + 3); };
  let stored = null, saved = null;
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: { data: stored }, error: null }) };
  const box = {
    require: (name) => name === '@whiskeysockets/baileys' ? { WAMessageStubType: { REVOKE: 1 } } : { upsertCacheItems: async (u, s, t, items) => { saved = items[0]; } },
    supabase: { from: () => query }, unwrap,
    _sock: {
      signalRepository: { lidMapping: { getPNForLID: async (id) => ({ 'sam@lid': '447700900111:0@s.whatsapp.net', 'kit@lid': '447700900333@s.whatsapp.net' })[id] || null } },
      groupMetadata: async () => ({ participants: [{ id: 'sam@lid', admin: null }, { id: 'kit@lid', admin: null }, { id: 'ada@lid', admin: 'admin' }] }),
    },
  };
  vm.runInNewContext(CHANGES(take) + take('function extractText(') + '\nthis.changeStored = changeStored;', box);
  const edit = { message: { editedMessage: { message: { conversation: 'pay into the other account' } } } }, gone = { message: null, messageStubType: 1 };
  const change = async (key, update) => { saved = null; await box.changeStored('u1', { id: 'ABC', ...key }, update).catch((e) => assert.match(e.message, /not from whoever wrote it/)); return !!saved; };
  const group = 'trip@g.us', sam = { remoteJid: group, participant: 'sam@lid' }, kit = { remoteJid: group, participant: 'kit@lid' }, ada = { remoteJid: group, participant: 'ada@lid' }, me = { remoteJid: group, fromMe: true };
  stored = { chat: group, sender: 'Sam', writer: ['447700900111@s.whatsapp.net'], text: 'pay into this account' };
  assert.equal(await change(sam, edit), true, 'theirs, under their private id');
  for (const other of [kit, ada, me]) assert.equal(await change(other, edit), false);
  assert.equal(await change({ remoteJid: 'kit@lid' }, edit), false, 'from another chat');
  assert.deepEqual([await change(sam, gone), await change(ada, gone), await change(kit, gone), await change(me, gone)], [true, true, false, false]);
  stored = { chat: group, sender: 'me', text: 'see you at six' };
  assert.deepEqual([await change(me, edit), await change(sam, edit), await change(sam, gone), await change(ada, gone)], [true, false, false, true]);
  stored = { chat: group, sender: 'Sam', text: 'kept before writers were' };
  assert.equal(await change(sam, edit), false, 'nobody can be told from anybody');
  stored = { chat: '447700900111@s.whatsapp.net', sender: 'Sam', text: 'hello' };
  assert.deepEqual([await change({ remoteJid: 'sam@lid' }, edit), await change({ remoteJid: 'sam@lid', fromMe: true }, edit), await change({ remoteJid: 'kit@lid' }, edit)], [true, false, false]);
});

// An edit, or a delete for everyone, comes as an update naming the message,
// not as a message: both went unread, so an edited message kept the words
// first sent ("COA" where it now said "COE") and a deleted one stayed.
test('a WhatsApp message edited or deleted for everyone after it was stored changes the stored copy', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const take = (start) => { const at = src.indexOf(start); return src.slice(at, src.indexOf('\n}\n', at) + 3); };
  const saved = [];
  let stored = { external_id: 'wa-ABC', id: 'wa-ABC', chat: 'friend@s.whatsapp.net', sender: 'me', date: '2026-11-27T17:38:00.000Z',
    text: '[replying to a message from Sam: "which one?"]\nis it the COA?' };
  const vmRequire = (name) => {
    if (name === '@whiskeysockets/baileys') return { WAMessageStubType: { REVOKE: 1 } };
    if (name === '../services/data-sync') return { upsertCacheItems: async (u, s, t, items) => { saved.push({ s, t, items }); } };
    throw new Error(name);
  };
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: stored ? { data: stored } : null, error: null }) };
  const box = { _sock: null, require: vmRequire, supabase: { from: () => query }, ingestMessages: async () => 1, unwrap };
  vm.runInNewContext(CHANGES(take) + take('function extractText(') + '\nthis.changeStored = changeStored;', box);
  const key = { remoteJid: 'friend@s.whatsapp.net', fromMe: true, id: 'ABC' };
  assert.equal(await box.changeStored('u1', key, { message: { editedMessage: { message: { conversation: 'is it the COE (certificate of eligibility)?' } } } }), true);
  const edited = saved.at(-1).items[0];
  assert.equal(edited.text, '[replying to a message from Sam: "which one?"]\nis it the COE (certificate of eligibility)?', 'the reply it was stays');
  assert.equal(edited.date, '2026-11-27T17:38:00.000Z', 'when it was sent stays');
  assert.equal(edited.edited, true);
  stored = { ...stored, file: { name: 'form.pdf' }, file_texts: [{ text: 'secret' }] };
  assert.equal(await box.changeStored('u1', key, { message: null, messageStubType: 1 }), true);
  const gone = saved.at(-1).items[0];
  assert.equal(gone.text, '[deleted for everyone]');
  assert.equal(gone.file, undefined); assert.equal(gone.file_texts, undefined);
  // Receipts and the like are not changes, and never read the database.
  assert.equal(await box.changeStored('u1', key, { status: 3 }), false);
  // A change it cannot follow says why, by its outline, never its words.
  await assert.rejects(box.changeStored('u1', key, { message: { pollUpdateMessage: { vote: 'x' } } }), /unknown change \(message; pollUpdateMessage\)/);
  await assert.rejects(box.changeStored('u1', key, { message: { editedMessage: { message: { stickerMessage: {} } } } }), /edit has no text \(stickerMessage\)/);
  assert.match(src, /sock\.ev\.on\("messages\.update"[\s\S]{0,240}_sentIds\.has\(key\?\.id\)[\s\S]{0,400}changeStored\(_ownerUserId, key, update\)/, 'Closedhand\'s own messages, edited as it writes, are left alone');
});

// An edit made in WhatsApp's own app comes sealed with the secret its message
// carried, which the library cannot open, so it went unread. Sealed here by
// hand (HKDF as two HMAC steps, independent of the code under test), it opens
// under whichever name WhatsApp gave the sender and the stored copy follows.
test('an edit sealed with its message\'s secret is opened and the stored copy follows it', async () => {
  const crypto = require('node:crypto');
  // The library is not installed for checks; its protobuf is stood in for by JSON.
  const proto = { Message: { encode: (m) => ({ finish: () => Buffer.from(JSON.stringify(m)) }), decode: (b) => JSON.parse(Buffer.from(b).toString()),
    SecretEncryptedMessage: { SecretEncType: { UNKNOWN: 0, EVENT_EDIT: 1, MESSAGE_EDIT: 2 } } } };
  const src = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const take = (start) => { const at = src.indexOf(start); return src.slice(at, src.indexOf('\n}\n', at) + 3); };
  const secret = crypto.randomBytes(32);
  const seal = (plain, id, who) => {
    const prk = crypto.createHmac('sha256', Buffer.alloc(32)).update(secret).digest();
    const key = crypto.createHmac('sha256', prk).update(Buffer.concat([Buffer.from(id + who + who + 'Message Edit'), Buffer.from([1])])).digest();
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', key, iv);
    return { encPayload: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]), encIv: iv };
  };
  const plain = proto.Message.encode({ editedMessage: { message: { protocolMessage: { type: 14, key: { id: 'ORIG1', fromMe: true }, editedMessage: { conversation: 'pick up at six' } } } } }).finish();
  const changes = [];
  const box = {
    require: (name) => name === '@whiskeysockets/baileys' ? { proto } : require(path.join(__dirname, '../lib/platforms', name)),
    _sentIds: new Set(['MINE1']), _sock: { user: { id: '447700900222:51@s.whatsapp.net', lid: '99887766:51@lid' } }, _ownerUserId: 'u1',
    changeStored: async (u, key, update) => { changes.push({ u, key, update }); return true; },
    console: { log: () => {} }, Date, Buffer, Error, Number, unwrap,
  };
  vm.runInNewContext(take('function bareJid(') + 'const _secrets = new Map();\nconst SECRET_KEEP_MS = 20 * 60 * 1000;\n'
    + take('function keepSecret(') + take('async function followSecretEdit(') + '\nthis.keepSecret = keepSecret; this.followSecretEdit = followSecretEdit;', box);
  const edit = (target, sealed) => [{ key: { remoteJid: 'friend@lid', fromMe: true, id: 'EDIT1' }, messageTimestamp: 1795000000 },
    { targetMessageKey: target, secretEncType: proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT, ...sealed }];
  box.keepSecret('ORIG1', secret, Date.now());
  await box.followSecretEdit(...edit({ id: 'ORIG1', fromMe: true, remoteJid: 'friend@lid' }, seal(plain, 'ORIG1', '99887766@lid')));
  assert.equal(changes.length, 1, 'opened under the private id');
  assert.equal(changes[0].key.id, 'ORIG1');
  assert.deepEqual(JSON.parse(JSON.stringify(changes[0].update.message.editedMessage.message)), { conversation: 'pick up at six' });
  box.keepSecret('ORIG2', secret, Date.now());
  const plain2 = proto.Message.encode({ conversation: 'six thirty' }).finish();
  await box.followSecretEdit(...edit({ id: 'ORIG2', fromMe: true }, seal(plain2, 'ORIG2', '447700900222@s.whatsapp.net')));
  assert.equal(changes.length, 2, 'and under the number, an edit sealed as bare content too');
  assert.equal(changes[1].key.remoteJid, 'friend@lid', 'the chat comes from the edit when the target does not name it');
  // Not kept (too old to edit, or sent before a restart), Closedhand's own, or the wrong secret: nothing changes.
  box.keepSecret('OLD1', secret, Date.now() - 21 * 60 * 1000);
  await box.followSecretEdit(...edit({ id: 'OLD1', fromMe: true }, seal(plain2, 'OLD1', '99887766@lid')));
  box.keepSecret('MINE1', secret, Date.now());
  await box.followSecretEdit(...edit({ id: 'MINE1', fromMe: true }, seal(plain2, 'MINE1', '99887766@lid')));
  box.keepSecret('ORIG3', crypto.randomBytes(32), Date.now());
  await box.followSecretEdit(...edit({ id: 'ORIG3', fromMe: true }, seal(plain2, 'ORIG3', '99887766@lid')));
  assert.equal(changes.length, 2);
  assert.match(src, /keepSecret\(msg\.key\.id, [^\n]*messageSecret/, 'every message\'s secret is kept as it arrives');
  assert.match(src, /if \(m\.secretEncryptedMessage\) \{ await followSecretEdit\(msg, m\.secretEncryptedMessage\); continue; \}/);
});

// A message sent from the person's phone comes wrapped for their other devices
// with its secret on the wrapper, which the library drops, so no edit to it
// could be opened. The secret is copied inside as the message is opened.
test('a message sent from the phone keeps its secret once unwrapped', async () => {
  const proto = { Message: { encode: (m) => ({ finish: () => Buffer.from(JSON.stringify(m)) }), decode: (b) => JSON.parse(Buffer.from(b).toString()) } };
  const unpadRandomMax16 = (b) => { const t = new Uint8Array(b); if (!t.length || t[t.length - 1] > t.length) throw new Error('bad pad'); return t.subarray(0, t.length - t[t.length - 1]); };
  const src = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const take = (start) => { const at = src.indexOf(start); return src.slice(at, src.indexOf('\n}\n', at) + 3); };
  const box = { require: (name) => { if (name === '@whiskeysockets/baileys') return { proto, unpadRandomMax16 }; throw new Error(name); }, Buffer };
  vm.runInNewContext(take('function secretInside(') + '\nthis.secretInside = secretInside;', box);
  const padded = (m) => Buffer.concat([Buffer.from(JSON.stringify(m)), Buffer.from([3, 3, 3])]);
  const open = (m) => box.secretInside(async (args) => { assert.equal(args.jid, 'friend@lid', 'the library\'s own call is passed through'); return padded(m); })({ jid: 'friend@lid' });
  const wrapped = { deviceSentMessage: { destinationJid: 'friend@lid', message: { conversation: 'pick up at six' } }, messageContextInfo: { messageSecret: 'S1' } };
  const out = await open(wrapped);
  const seen = proto.Message.decode(unpadRandomMax16(out));
  assert.equal(seen.deviceSentMessage.message.messageContextInfo.messageSecret, 'S1', 'the secret is inside, where the library looks');
  assert.equal(seen.deviceSentMessage.message.conversation, 'pick up at six');
  // Anything else passes through as it came.
  for (const m of [{ conversation: 'from someone else', messageContextInfo: { messageSecret: 'S2' } },
    { ...wrapped, deviceSentMessage: { message: { conversation: 'x', messageContextInfo: { messageSecret: 'S3' } } } },
    { deviceSentMessage: { message: { conversation: 'no secret' } } }]) {
    assert.deepEqual(await open(m), padded(m));
  }
  assert.deepEqual(await box.secretInside(async () => Buffer.from([9]))(), Buffer.from([9]), 'what cannot be read is left alone');
  assert.match(src, /repo\.decryptMessage = secretInside\(repo\.decryptMessage\.bind\(repo\)\)/, 'every message opened goes through it');
});

// Jordan's 👍 on "6?" was how he said yes, but reactions in other chats were
// read as nothing, so Pulse said nothing had come back on the time.
test('a reaction in another chat is kept like a message, naming the message it is on', async () => {
  const { reactionLine } = require('../lib/whatsapp-quote');
  assert.equal(reactionLine('👍', 'me', '6?'), '[reacted 👍 to a message from me: "6?"]');
  assert.equal(reactionLine('', 'me', '6?'), '[took back their reaction to a message from me: "6?"]');
  assert.equal(reactionLine('❤️', null, ''), '[reacted ❤️ to an earlier message]');
  assert.ok(reactionLine('👍', 'me', 'a'.repeat(299) + '\u{1F600}').isWellFormed(), 'never cut through an emoji');

  const linked = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const src = linked.slice(linked.indexOf('async function keepReaction'), linked.indexOf('// A message edited, or deleted for everyone'));
  let upserted = null;
  const row = { data: { text: '[replying to a message from Jordan Fixture: "Where for food Friday?"]\n6?', sender: 'me' } };
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: row, error: null }) };
  const box = {
    supabase: { from: () => query },
    selfNorm: (j) => j, bareJid: (j) => String(j || '').replace(/:\d+@/, '@'), reactionLine, _chatNames: { '447700900222@s.whatsapp.net': 'Jordan Fixture' },
    require: (n) => { if (n === '../services/data-sync') return { upsertCacheItems: async (u, s, k, items) => { upserted = { u, s, k, items }; } }; throw new Error(n); },
    Date, Number, String,
  };
  vm.runInNewContext(src + '\nthis.keepReaction = keepReaction;', box);
  const msg = { key: { remoteJid: '447700900222@s.whatsapp.net', fromMe: false, id: 'R1' }, pushName: 'Jordan', messageTimestamp: 1797500000 };
  assert.equal(await box.keepReaction('u1', msg, { key: { id: 'M6', fromMe: true }, text: '👍' }), 1);
  assert.deepEqual([upserted.s, upserted.k], ['whatsapp', 'message']);
  const item = upserted.items[0];
  assert.equal(item.text, '[reacted 👍 to a message from me: "6?"]', 'the message itself, without the reply it carried');
  assert.equal(item.sender, 'Jordan');
  assert.equal(item.chat_name, 'Jordan Fixture');
  assert.equal(item.external_id, 'wa-reaction-M6-447700900222@s.whatsapp.net', 'one per person per message, so a change replaces it');
  assert.equal(item.date, new Date(1797500000 * 1000).toISOString());
  assert.match(linked, /if \(!isSelfJid\(jid\)\) await keepReaction\(_ownerUserId, msg, m\.reactionMessage\)/, 'kept for every chat but the person\'s own with Closedhand');
});

// Read on the phone: the person's own read receipts mark the stored message
// read, so what is told about it says they have seen it. A family photo
// already opened was told to them as news (2026-12-20).
test('a WhatsApp message the person read on their phone is kept as read, and said to be', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../lib/platforms/whatsapp-linked.js'), 'utf8');
  const take = (start) => { const at = src.indexOf(start); return src.slice(at, src.indexOf('\n}\n', at) + 3); };
  const saved = [];
  const rows = [
    { data: { external_id: 'wa-A1', id: 'wa-A1', chat: 'fam@g.us', sender: 'Nell', text: '[image: A Christmas Carol]' } },
    { data: { external_id: 'wa-A2', id: 'wa-A2', chat: 'fam@g.us', sender: 'me', text: 'see you Friday' } },
    { data: { external_id: 'wa-A3', id: 'wa-A3', chat: 'fam@g.us', sender: 'Mum', text: 'lovely', read_at: '2026-12-20T14:00:00.000Z' } },
  ];
  let asked = null;
  const query = { select: () => query, eq: () => query, in: async (col, ids) => { asked = ids; return { data: rows.filter((r) => ids.includes(r.data.external_id)), error: null }; } };
  const box = { require: (name) => { if (name === '../services/data-sync') return { upsertCacheItems: async (u, s, t, items) => { saved.push(...items); } }; throw new Error(name); }, supabase: { from: () => query } };
  vm.runInNewContext(take('async function keepRead(') + '\nthis.keepRead = keepRead;', box);
  assert.equal(await box.keepRead('u1', ['A1', 'A2', 'A3', 'A1'], new Date('2026-12-20T14:25:00Z')), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(asked)), ['wa-A1', 'wa-A2', 'wa-A3'], 'each once');
  assert.deepEqual(JSON.parse(JSON.stringify(saved.map((d) => [d.id, d.read_at]))), [['wa-A1', '2026-12-20T14:25:00.000Z']], "another's message, not theirs and not one already read");
  assert.equal(await box.keepRead('u1', []), 0);
  // Wired to both receipts: a chat with one person, and the person's own in a group.
  assert.match(src, /if \(update\?\.status === READ_STATUS\) read\.push\(key\?\.id\);/);
  assert.match(src, /sock\.ev\.on\("message-receipt\.update", \(receipts\) => \{[\s\S]{0,300}r\?\.receipt\?\.readTimestamp && mine\(r\.receipt\.userJid\)/);
  // Said wherever the message is told.
  const { itemText } = require('../lib/watches');
  assert.match(itemText({ type: 'message', source: 'whatsapp', data: { chat_name: 'Fam', sender: 'Nell', date: '2026-12-20T13:45:00Z', read_at: '2026-12-20T14:25:00Z', text: 'a photo' } }), /^Message in Fam from Nell, 2026-12-20T13:45:00Z, read by them 2026-12-20T14:25:00Z: a photo$/);
  assert.doesNotMatch(itemText({ type: 'message', source: 'whatsapp', data: { chat_name: 'Fam', sender: 'Nell', text: 'x' } }), /read by them/);
});
