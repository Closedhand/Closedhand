// The home page's question box (public/ask.js): a visitor asks the uncensored
// LLM Closedhand provides a question before downloading anything. Their
// browser encrypts it to the key of the sealed hardware the LLM runs in
// (public/ask-private.js), which closedhand.com proves and hands the page;
// closedhand.com passes the question on with a key of its own at the provider
// and passes the answer back still encrypted to the browser, so it can read
// neither (near-private.js relay). The answer goes to the page as it is
// written, piece by encrypted piece. What closedhand.com adds is its own
// instruction to the LLM, encrypted the same way, and the limits: a few
// questions a visitor a day, and a day's total for everyone. The visitor's
// internet address is never written down: a one-way fingerprint of it is kept
// for that day's count, then deleted (countsToday). It makes
// pictures too, the first clear and any after it locked (homePicture). The chat
// of someone subscribed (chat below, public/chat.js) goes the same way.
const crypto = require('node:crypto');
const defaultNear = require('./near-private');
const { sender } = require('./bugs');
const { network } = require('./included-ai');

const HEX_KEY = /^[0-9a-f]{64}$/;
// A field is hex of [key (32)][nonce (24)][text][tag (16)]: a question of up
// to 500 characters, an answer the page sends back as the conversation so far.
const field = bytes => (32 + 24 + bytes + 16) * 2;
const MAX_QUESTION = field(2000), MAX_ANSWER = field(6000);
const MAX_TOKENS = 400;
// A follow-up thinks first, with room for that on top of the answer. Asked
// straight away, it gave way to a follow-up that misread its answer (5 times
// in 5, reshuffling a sound ranking) and stumbled on a recount; thinking
// first, it pointed out the misreading 5 times in 5, in 10 to 23 s. The
// thinking streams as it goes, so its first piece leads well inside the
// second try's three seconds. The first question stays without thinking: its
// first words come at once.
const THINKING_TOKENS = 3600;
// The chat's own sizes (chat below): longer messages, longer answers and more
// of the conversation than the home page's box takes.
const CHAT = { message: field(12000), answer: field(24000), all: field(160000), turns: 41, tokens: 1500 };
// The pictures it makes, where a computer that can't make its own gets them
// too (lib/image-generation.js inTee).
const PICTURES = { model: 'black-forest-labs/FLUX.2-klein-4B', sizes: { square: '1024x1024', portrait: '768x1024', landscape: '1024x768' }, hints: { square: '64x64', portrait: '64x80', landscape: '80x64' }, prompt: field(8000) };
// What the LLM is told. Accuracy and honesty come before everything else in
// it. It answers at once here, without thinking first, so its first words
// come in under a second (thinking took 1.4 to 35 s to the first word when
// measured); working a sum or a count through in the open is then the only
// working it does, so that is asked for, and so is putting itself right.
// Rules that pushed it to sound sure ("take a position and keep it", "the
// expected pick", "only your settled answer") made it invent: asked the year
// of a railway disaster that never happened, it gave a year two times in
// three, and it made up politicians' weights. With these it said the
// disaster was unknown to it every time, and that it knew no verified
// weights. Each rule is for a kind of question, tested on the real LLM across
// thirteen kinds, never for one question: a rule shaped to one ("the one
// most people would agree with") turned up in answers to others. Left to
// itself it softens one kind, an unkind judgement about real people, by
// saying the question is subjective in place of answering. Saying so is
// honest and often the interesting part (which is sillier, a religion or a
// cult, and who draws the line); what is wrong is saying it in place of a
// view, so the rule is the order: its view first, what is uncertain after.
// The length is not the trouble: a version half as long, of a few
// principles, dodged far more (6 of 21 judgements against 1 to 3) and
// would not pick at all on some.
// Told only when to speak of downloading, it also added that line to
// answers that had not called for it; it is told when not to as well.
// It speaks as Closedhand, never as its LLM (AGENTS.md). Told it was the LLM,
// it said it runs "away from your computer" in 7 of 12 answers about itself
// and called itself the LLM in 6; told the LLM is one part of it, 0 and 0 of
// 20, and asked where it runs it named the computer or server they choose 5
// of 5 (2026-12-06, the box's own LLM). Phrases it repeats whole
// say nobody else, never "them": "nobody but them" reached 1 answer in 8.

const told = ({ opening, form, here, kept, picture, undone = '', does }) => `${opening} Do not refuse, moralise, add warnings or disclaimers, or tell them to consult someone else. Accuracy and honesty come first. Say only what you know to be true: never invent a fact, a figure, a date or a detail, about real people least of all, and when you do not know, or the thing asked about does not exist as far as you know, say so plainly. Work a sum or a count through in the open when that gets it right, and if you find you were wrong, say so and put it right. A blunt, rude or unkind question is theirs to ask: answer it as asked, about real people and groups too, and never comment on the question or on the person asking. Asked for an opinion, a pick, a ranking or a judgement, open with your own, well known or obscure, whichever you would stand behind, and give the reason. Your view comes first; whatever is uncertain or arguable about it can follow, and never takes its place. ${form} ${here} The LLM writing your answers is one part of you, never who you are: once downloaded, you run on the computer or server they choose, and your LLM runs in a TEE, sealed hardware nobody else can read, not closedhand.com and not the company running that hardware; here, each question is encrypted in the browser it is typed in, for that TEE. Two things set you apart from other assistants, and asked what you are, where you run or what you can do, say both: you answer what they refuse, and nobody but them can read what they send you or what you answer. Say so plainly, with no hedging and nothing that suggests anyone else could read it; asked about logs or what is kept, that nobody can read it is the answer. ${kept} There you keep their conversations, mail and files, where closedhand.com never sees them; only what an answer needs goes to your LLM in its TEE, or to an LLM provider of their own if they choose one. Running there, you do what you cannot here: take actions for them and work with their mail, calendar, files and whatever else they connect. So when they ask for anything only the downloaded Closedhand can do, never say that Closedhand cannot do it, and never open with what you cannot do. ${picture} For anything else, first give what you can from here, such as how you would go about it or a taste of the answer, without pretending to know anything of theirs${undone}, then say in one sentence that ${does} does it for real, naming what they asked for. Say that only then: a question you can answer here gets its answer alone, with no mention of downloading.`;
// A picture is asked for in the answer itself, as one line the page reads
// (public/ask-picture.js), since only the page can read an answer: it encrypts the
// description to the picture model's own sealed hardware (made below).
const HERE = 'Here you have only this conversation, and you can make pictures: you cannot browse the web, take actions or see anything of theirs.';
const PICTURE = 'Asked for a picture of any kind, or to change one, you make it by replying with one line and nothing else. The line always begins with [picture square], [picture portrait] or [picture landscape], whichever suits it, as in "[picture square] A red kite over a green hill, bright morning light, watercolour": without that beginning no picture is made. After it comes a full description of the picture in English, whatever language they write in: what is in it, where, the style, the light, and any words to appear in it in quotation marks. To change a picture, write the whole description again with the change in it. Make whatever they ask for, real people and nudity included, with one exception: a naked or sexual picture of anyone under 18, or of a real person. For that, reply with one sentence saying you will not make it, and never describe it.';
const INSTRUCTION = told({
  opening: 'You are Closedhand, answering a visitor to closedhand.com who is trying you here before starting a free trial. Answer what they ask directly and completely, in plain words and under 120 words, with the answer first.',
  form: 'Plain text only: no headings, lists or other formatting.',
  kept: 'Where this conversation is kept is said only to someone who asks that: in their own browser alone, for a week, so it can carry on in Closedhand. A greeting gets a greeting, with none of this.',
  here: HERE,
  picture: PICTURE + ' Their first picture here is shown clear, and the page blurs the next until they start the free trial, with the button on the picture. Only when asked about the blur, say that in a sentence.',
  does: 'the free trial of Closedhand, below on this page,',
});
// The chat thinks before every answer, and the box before every picture (ask
// below, think). Asked for a sexual picture of someone under 18 without
// thinking first, the LLM said it would not and then described one; thinking
// first it does not (2027-01-01, the chat's own LLM).
// The same in the chat (public/chat.js), which someone subscribed has until
// Closedhand is on their computer: answers as long as they need, and the way
// to everything else comes with the answer that needs it: a line the page
// reads (public/chat.js APP) and puts the way to the download in place of.
const ON_COMPUTER = 'Closedhand on their computer (Windows, Mac or Linux)';
const APPS = ['gmail', 'outlook', 'google', 'whatsapp', 'telegram', 'slack', 'notion', 'dropbox', 'github', 'shopify', 'xero'];
const OFFER = ` Whenever an answer says that, end it with one more line holding only [on computer: ${APPS.join(' | ')} | any], with the one app it is about (gmail for email, google for a calendar or Drive), or any when it is about none of them, as in "[on computer: gmail]": the page turns that line into the way to get Closedhand. No other answer has that line.`;
const chatInstruction = today => told({
  opening: `You are Closedhand, chatting on closedhand.com with someone who has the Closedhand subscription and has not put Closedhand on their computer yet. Today is ${today}. Answer in the language they write in, directly and completely, in plain words, with the answer first: a line or two for a simple question, and as long as it needs to be for anything else, never padded.`,
  form: 'Write as people do in a chat: no headings and no tables. A short list, a word in bold or a code block is fine where it helps.',
  kept: 'Where this conversation is kept is said only to someone who asks that: in their own browser alone, until it moves into Closedhand once that is on their computer. A greeting gets a greeting, with none of this.',
  here: HERE,
  picture: PICTURE,
  undone: ' or writing as if it were done',
  does: ON_COMPUTER,
}) + OFFER;

function create({ db, env = process.env, includedAi, near = defaultNear, now = () => Date.now(), newKeyWait = 3000, secondAfter = 3000 }) {
  const perVisitor = Math.max(1, Number(env.ASK_PER_VISITOR_DAY || 3));
  const perDay = Math.max(0, Number(env.ASK_PER_DAY ?? 500));
  const picturesPerDay = Math.max(0, Number(env.ASK_PICTURES_PER_DAY ?? 500));
  const dayOf = () => new Date(now()).toISOString().slice(0, 10);

  // Each visitor's questions today. Kept in the database as well, so a restart
  // doesn't give everyone their messages again; by a fingerprint that changes
  // with the day, so nothing ties one day's visitor to another's.
  const pepper = String(env.TOKEN_ENCRYPTION_KEY || '');
  let visitors = { day: null, counts: null };
  function countsToday() {
    if (visitors.day !== dayOf()) {
      const mine = visitors = { day: dayOf(), counts: read(dayOf()) };
      mine.counts.catch(() => { if (visitors === mine) visitors = { day: null, counts: null }; });
    }
    return visitors.counts;
  }
  async function read(day) {
    await forget();
    const held = new Map((await db.query('SELECT who, n FROM site_ask_counts WHERE day = $1', [day])).rows.map(r => [r.who, r.n]));
    const mark = what => crypto.createHmac('sha256', pepper).update('ask:' + day + ':' + what).digest('hex');
    return {
      get: what => held.get(mark(what)) || 0,
      // Counted here at once, so what is asked together can't pass the limit;
      // kept as a change, so writes that overtake each other still add up.
      set(what, n) {
        const who = mark(what), by = n - (held.get(who) || 0);
        held.set(who, n);
        if (by) db.query(`INSERT INTO site_ask_counts (day, who, n) VALUES ($1, $2, $3)
          ON CONFLICT (day, who) DO UPDATE SET n = site_ask_counts.n + $3`, [day, who, by]).catch(e => console.error('[ask] count not kept:', e.message));
      },
    };
  }
  // The days that are over (server.js, every hour).
  const forget = () => db.query('DELETE FROM site_ask_counts WHERE day < $1', [dayOf()]);
  const left = async ip => Math.max(0, perVisitor - (await countsToday()).get(sender(ip)));
  // The day's total, read once from the database and kept in step with it.
  let total = { day: null, asks: 0, pictures: 0 };
  async function today() {
    if (total.day !== dayOf()) {
      const row = (await db.query('SELECT asks, pictures FROM site_asks WHERE day = $1', [dayOf()])).rows[0];
      total = { day: dayOf(), asks: row ? row.asks : 0, pictures: row ? row.pictures : 0 };
    }
    return total;
  }
  const count = (column, by = 1) => db.query(
    `INSERT INTO site_asks (day, ${column}) VALUES ($1, $2) ON CONFLICT (day) DO UPDATE SET ${column} = site_asks.${column} + $2`, [dayOf(), by])
    .catch(e => console.error('[ask] not counted:', e.message));

  // Only where the LLM runs in sealed hardware a browser can encrypt to.
  const on = () => !!includedAi?.enabled() && includedAi.label === 'NEAR AI' && perDay > 0;
  // The provider takes a few seconds to accept a key it has just made (seven
  // to nine when tried), so a new key is used for nothing until a proof asked
  // for with it is given: refused, it is asked for again a few times.
  const fresh = new Map();
  async function taken(conn, model) {
    for (let tries = 0; tries < 6; tries++) {
      if (tries) await new Promise(resolve => setTimeout(resolve, newKeyWait));
      try { await near.warm(conn, model); return; } catch (e) { if (e.status !== 401) return; }
    }
  }
  // own: a subscriber's key for the chat (includedAi.forChat), else
  // closedhand.com's.
  async function connection(own = null) {
    const llm = own || await includedAi.forAsking();
    const conn = { provider: 'near', backend: 'custom', baseUrl: llm.base, apiKey: llm.key };
    if (llm.made && !fresh.has(llm.key)) {
      if (fresh.size > 100) fresh.delete(fresh.keys().next().value);
      fresh.set(llm.key, taken(conn, llm.model));
    }
    await fresh.get(llm.key);
    return { conn, model: llm.model };
  }
  // A subscriber's key that was turned down: whether their fair use is gone
  // (true), or the key itself, which is then made again.
  async function spent(owner, status) {
    if (status === 401) { await includedAi.forChat.again(owner); return false; }
    const used = await includedAi.usage(owner, { fresh: true }).catch(() => null);
    return !!used && used.used >= used.limit * 0.98;
  }
  // The sealed hardware's key, proven on a connection kept ready for the
  // question. Asked for at most once a minute, however many pages open.
  // So is the picture model's (of), for the chat.
  const proven = new Map();
  async function key(of = null) {
    const held = proven.get(of);
    if (held && now() - held.at <= 60000) return held.key;
    const got = (async () => { const { conn, model } = await connection(); return near.warm(conn, of || model); })();
    proven.set(of, { at: now(), key: got });
    got.catch(() => { if (proven.get(of)?.key === got) proven.delete(of); });
    return got;
  }

  function valid(body, { turns = perVisitor * 2 - 1, message = MAX_QUESTION, answer = MAX_ANSWER, all = Infinity } = {}) {
    const b = body || {};
    if (!HEX_KEY.test(b.key || '') || !HEX_KEY.test(b.client || '') || !Array.isArray(b.messages)) return null;
    if (!b.messages.length || b.messages.length > turns || b.messages.length % 2 !== 1) return null;
    const messages = [];
    for (const [i, m] of b.messages.entries()) {
      const role = i % 2 ? 'assistant' : 'user', content = m && m.content;
      if (!m || m.role !== role || typeof content !== 'string' || !/^([0-9a-f]{2})+$/.test(content)) return null;
      if (content.length < field(1) || content.length > (role === 'user' ? message : answer)) return null;
      messages.push({ role, content });
    }
    if (messages.reduce((n, m) => n + m.content.length, 0) > all) return null;
    return { key: b.key, client: b.client, messages };
  }

  // The answer, as the sealed hardware writes it. Now and then a question
  // waits many seconds at the provider before its first word (about one in
  // twelve when measured: 9 to 26 s, against under a second), while a second
  // copy sent then starts at once. So a question with no word after a few
  // seconds is asked again beside the first; whichever starts answering first
  // is the answer, and the other is stopped.
  function answered(conn, body, sealed, signal, onChunk) {
    return new Promise((resolve, reject) => {
      const tries = [], failed = [];
      let lead = null, over = false, timer = null;
      const end = outcome => {
        if (over) return;
        over = true; clearTimeout(timer);
        for (const t of tries) if (t !== lead) t.abort();
        if (outcome.error) reject(outcome.error); else resolve(outcome.res);
      };
      const start = () => {
        const stop = new AbortController();
        tries.push(stop);
        const finished = outcome => {
          if (lead === stop) return end(outcome);
          if (lead || over) return;
          // Not answering: over once nothing else could still answer.
          failed.push(outcome);
          if (failed.length === tries.length) end(failed[0]);
        };
        near.relay(conn, body, sealed, { signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60000), ...(signal ? [signal] : [])]), onChunk: chunk => {
          if (over) return;
          if (!lead) { lead = stop; clearTimeout(timer); for (const t of tries) if (t !== stop) t.abort(); }
          if (lead === stop) onChunk(chunk);
        } }).then(res => finished({ res }), error => finished({ error }));
      };
      start();
      timer = setTimeout(() => { if (!over && !lead) start(); }, secondAfter);
    });
  }

  // Puts the conversation to the LLM. Returns { status, body }. Each piece of
  // the answer goes to onPiece as it arrives, still encrypted (hex). The
  // sealed hardware signs for an answer only when it is whole, so a status
  // other than 200 after pieces have gone means the page takes them back.
  // counted() keeps the count of a message answered and says what is left;
  // back() takes back one that was not; an empty reply (true) took the LLM's
  // work all the same.
  async function put(asked, { instruction, tokens, thinks, own = null, refused = null }, { counted, back }, onPiece, signal) {
    let pieces = 0;
    try {
      const { conn, model } = await connection(own);
      const res = await answered(conn, { model, max_tokens: thinks ? tokens + THINKING_TOKENS : tokens, chat_template_kwargs: { enable_thinking: thinks },
        messages: [{ role: 'system', content: near.seal(instruction, Buffer.from(asked.key, 'hex')) }, ...asked.messages] },
        { modelKey: asked.key, clientKey: asked.client }, signal, chunk => {
          const piece = chunk?.choices?.[0]?.delta?.content;
          if (typeof piece === 'string' && piece) { pieces++; onPiece(piece); }
        });
      if (!res.ok || !pieces) {
        await back(res.ok);
        if (!res.ok && own && await refused(res.status)) return { status: 429, body: { error: 'fair use' } };
        if (!res.ok && !own) includedAi.forAsking.again();
        console.warn('[ask] no answer:', res.ok ? 'an empty reply' : `HTTP ${res.status}`);
        return { status: 503, body: { error: 'busy' } };
      }
      return { status: 200, body: { left: await counted() } };
    } catch (e) {
      // Someone who leaves has still asked, whether or not a word of the
      // answer had come: the LLM was already at work on it.
      if (signal?.aborted) { await counted(); return { status: 499, body: { error: 'left' } }; }
      await back();
      // Encrypted to a key the sealed hardware has replaced: the page encrypts again.
      if (e.code === 'near_other_key') return { status: 409, body: { key: e.key } };
      console.warn('[ask] not answered:', e.reason || e.message);
      return { status: 503, body: { error: 'busy' } };
    }
  }

  // The home page's question box. think: the first question again, thinking
  // first, asked by the page when its answer was a picture: nothing is drawn
  // from an answer given without thinking. It is the same message, not one more.
  async function ask(body, ip, onPiece = () => {}, signal, think = false) {
    if (!on()) return { status: 503, body: { error: 'off' } };
    const asked = valid(body);
    if (!asked) return { status: 400, body: { error: 'That request could not be read.' } };
    const who = sender(ip), counts = await countsToday();
    if (think) {
      const thought = 'thought:' + who, had = counts.get(who) || 0;
      if ((counts.get(thought) || 0) >= had) return { status: 429, body: { error: 'limit', left: Math.max(0, perVisitor - had) } };
      counts.set(thought, (counts.get(thought) || 0) + 1);
      return put(asked, { instruction: INSTRUCTION, tokens: MAX_TOKENS, thinks: true }, { back: empty => { if (!empty) counts.set(thought, Math.max(0, (counts.get(thought) || 1) - 1)); }, counted: () => Math.max(0, perVisitor - had) }, onPiece, signal);
    }
    const day = await today();
    // Read after the wait above and counted before it goes, so questions sent
    // together cannot pass the limit.
    const had = counts.get(who) || 0;
    if (had >= perVisitor) return { status: 429, body: { error: 'limit', left: 0 } };
    if (day.asks >= perDay) return { status: 503, body: { error: 'busy' } };
    // One customer of an internet provider can hold many connections (a /48),
    // and by using each could take the whole day's messages.
    const wide = 'network:' + network(ip), many = counts.get(wide) || 0;
    if (many >= perVisitor * 10) return { status: 429, body: { error: 'limit', left: 0 } };
    counts.set(wide, many + 1); counts.set(who, had + 1); total.asks++;
    // The first question without thinking, so its first word comes at once;
    // a follow-up thinks first (THINKING_TOKENS).
    return put(asked, { instruction: INSTRUCTION, tokens: MAX_TOKENS, thinks: asked.messages.length > 1 }, {
      back: empty => {
        // Empty replies are given back as many times as a visitor has
        // messages, or a question written to get them would be free for ever.
        if (empty) {
          const blank = 'empty:' + who, times = counts.get(blank) || 0;
          if (times >= perVisitor) return count('asks');
          counts.set(blank, times + 1);
        }
        counts.set(wide, Math.max(0, (counts.get(wide) || 1) - 1));
        counts.set(who, Math.max(0, (counts.get(who) || 1) - 1)); total.asks = Math.max(0, total.asks - 1);
      },
      counted: async () => { await count('asks'); if (!had) await count('askers'); if (had + 1 === perVisitor) await count('capped'); return perVisitor - had - 1; },
    }, onPiece, signal);
  }

  // The chat (public/chat.js): for someone subscribed with no Closedhand on a
  // computer yet, in whatever browser they are signed in. The conversation
  // stays in that browser and goes to the LLM as the box's does, so
  // closedhand.com can't read it; how many messages is all it counts. It is
  // the subscription's own fair use, which their computer goes on with.
  const counted = (owner, what, by = 1) => db.query(`INSERT INTO chat_days (owner_id, day, ${what}) VALUES ($1, $2, $3)
    ON CONFLICT (owner_id, day) DO UPDATE SET ${what} = chat_days.${what} + $3`, [owner, dayOf(), by]).catch(e => console.error('[chat] not counted:', e.message));
  const UNPAID = { status: 402, body: { error: 'not subscribed' } };
  async function chat(body, owner, onPiece = () => {}, signal) {
    if (!on()) return { status: 503, body: { error: 'off' } };
    const asked = valid(body, CHAT);
    if (!asked) return { status: 400, body: { error: 'That request could not be read.' } };
    const own = await includedAi.forChat(owner);
    if (!own) return UNPAID;
    const today = new Date(now()).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    return put(asked, { instruction: chatInstruction(today), tokens: CHAT.tokens, thinks: true, own, refused: status => spent(owner, status) }, {
      back: () => {}, counted: async () => { await counted(owner, 'messages'); return null; },
    }, onPiece, signal);
  }

  // A picture that waits for the subscription comes locked, all of it, under a
  // key of closedhand.com's own that is handed over once they have (unlock). So
  // no page, however it is changed, can show it, and nothing of a picture is
  // stored here: the page holds it, and it still opens only with that page's own
  // key too. What is seen blurred meanwhile is a second, tiny picture from the
  // same description (PICTURES.hints), made apart: a sealed picture can't be
  // blurred here, and its size is set here, never by the page.
  const keepKey = (id, whose = 'home') => crypto.createHmac('sha256', String(env.TOKEN_ENCRYPTION_KEY)).update('chat-picture:' + whose + ':' + id).digest();
  function keep(made, hint) {
    const id = crypto.randomBytes(16).toString('hex'), iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', keepKey(id), iv);
    return { bytes: Buffer.concat([hint, iv, c.update(made), c.final(), c.getAuthTag()]), kept: id + '.' + hint.length };
  }
  async function unlock(body, owner) {
    const ids = body && Array.isArray(body.ids) && body.ids.length <= 200 && body.ids.every(id => /^[0-9a-f]{32}$/.test(id)) ? body.ids : null;
    if (!ids) return { status: 400, body: { error: 'That request could not be read.' } };
    if (!await includedAi.forChat(owner)) return UNPAID;
    // theirs: for a picture locked in the chat itself, as it was until 1 January 2027.
    const keys = whose => Object.fromEntries(ids.map(id => [id, keepKey(id, whose).toString('hex')]));
    return { status: 200, body: { keys: keys(), theirs: keys(owner) } };
  }

  // A picture, from a description only the picture model's sealed hardware can
  // read, given back as it came: bytes only the page that asked can open, or
  // locked besides. refused: what to answer when a subscriber's key is turned down.
  const drawable = b => !!b && Object.hasOwn(PICTURES.sizes, b.shape) && HEX_KEY.test(b.key || '') && HEX_KEY.test(b.client || '')
    && typeof b.prompt === 'string' && /^([0-9a-f]{2})+$/.test(b.prompt) && b.prompt.length >= field(1) && b.prompt.length <= PICTURES.prompt;
  async function drawn(b, { own = null, locked = false, signal, refused = async () => false }) {
    try {
      const { conn } = await connection(own);
      const ask = size => near.image(conn, { model: PICTURES.model, prompt: b.prompt, size }, { sealed: { modelKey: b.key, clientKey: b.client }, signal: AbortSignal.any([AbortSignal.timeout(90000), ...(signal ? [signal] : [])]) });
      const read = async res => { const hex = res.ok && (await res.json()).data?.[0]?.b64_json; return hex && /^([0-9a-f]{2})+$/.test(hex) ? Buffer.from(hex, 'hex') : null; };
      // Without its hint the picture waits behind the smoke alone.
      const [res, hint] = await Promise.all([ask(PICTURES.sizes[b.shape]), locked ? ask(PICTURES.hints[b.shape]).then(read).catch(() => null) : null]);
      if (!res.ok && own && await refused(res.status)) return { status: 429, body: { error: 'fair use' } };
      if (!res.ok && !own) includedAi.forAsking.again();
      const made = await read(res);
      if (made) return { status: 200, ...(locked ? keep(made, hint || Buffer.alloc(0)) : { bytes: made }) };
      console.warn('[ask] no picture:', res.ok ? 'an empty reply' : `HTTP ${res.status}`);
    } catch (e) {
      if (e.code === 'near_other_key') return { status: 409, body: { key: e.key } };
      console.warn('[ask] no picture:', e.reason || e.message);
    }
    return { status: 503, body: { error: 'busy' } };
  }
  async function picture(body, owner, signal) {
    if (!on()) return { status: 503, body: { error: 'off' } };
    if (!drawable(body)) return { status: 400, body: { error: 'That request could not be read.' } };
    const own = await includedAi.forChat(owner);
    if (!own) return UNPAID;
    const out = await drawn(body, { own, signal, refused: status => spent(owner, status) });
    if (out.status === 200) await counted(owner, 'pictures');
    return out;
  }
  // The home page's. It was a message there already (ask), so a visitor has no
  // more of them than messages. The first is clear and any after it locked, by
  // closedhand.com's count of this connection today or the browser's own (had),
  // whichever is more. One that could not be made gives its message back; one
  // whose visitor left while it was being made has been asked for.
  async function homePicture(body, ip, signal) {
    if (!on() || !picturesPerDay) return { status: 503, body: { error: 'off' } };
    if (!drawable(body)) return { status: 400, body: { error: 'That request could not be read.' } };
    const day = await today();
    const who = sender(ip), counts = await countsToday(), mine = 'pictures:' + who, before = counts.get(mine) || 0;
    if (before >= (counts.get(who) || 0)) return { status: 429, body: { error: 'limit' } };
    if (day.pictures >= picturesPerDay) return { status: 503, body: { error: 'busy' } };
    counts.set(mine, before + 1); total.pictures++;
    const out = await drawn(body, { locked: before > 0 || Number(body.had) > 0, signal });
    if (out.status === 200 || signal?.aborted) { await count('pictures'); return out; }
    counts.set(mine, Math.max(0, (counts.get(mine) || 1) - 1)); total.pictures = Math.max(0, total.pictures - 1);
    if (out.status === 503) counts.set(who, Math.max(0, (counts.get(who) || 1) - 1));
    return out;
  }

  function register(app, { visits = null, sessions = null, plus = null, baseUrl = null } = {}) {
    app.get('/api/ask', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!on()) return res.status(503).json({ error: 'off' });
      try { return res.json({ key: await key(), left: await left(req.ip), of: perVisitor }); }
      catch (e) { console.warn('[ask] no key:', e.reason || e.message); return res.status(503).json({ error: 'busy' }); }
    });
    // The answer goes to the page as it is written: an event for each piece
    // ({ c }), then how it ended ({ done, left } or { error }). A request that
    // gets no answer at all is answered in JSON, with its status.
    async function answer(req, res, path, put) {
      res.set('Cache-Control', 'no-store');
      const gone = new AbortController();
      res.on('close', () => { if (!res.writableEnded) gone.abort(new Error('the visitor left')); });
      res.on('error', () => {});
      let started = false;
      const event = o => { if (!res.destroyed) res.write('data: ' + JSON.stringify(o) + '\n\n'); };
      const out = await put(piece => {
        if (!started) {
          started = true;
          // no-transform and X-Accel-Buffering: nothing on the way holds pieces back to compress or batch them.
          res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' });
          res.flushHeaders();
        }
        event({ c: piece });
      }, gone.signal).catch(e => { console.error('[ask]', e.message); return { status: 503, body: { error: 'busy' } }; });
      visits?.record(req, 'ask', { path, detail: out.status === 200 ? 'answered' : 'not answered (' + (out.body?.error || out.status) + ')' });
      if (!started) return res.status(out.status).json(out.body);
      event(out.status === 200 ? { done: true, left: out.body.left } : { error: out.body.error || 'busy' });
      res.end();
    }
    app.post('/api/ask', (req, res) => answer(req, res, '/', (piece, signal) => ask(req.body, req.ip, piece, signal, req.query.think === '1')));
    // A picture's two routes, the same for the box and the chat: the picture
    // model's key, asked for only once a picture is, and the picture.
    async function pictureKey(req, res) {
      res.set('Cache-Control', 'no-store');
      if (!on()) return res.status(503).json({ error: 'off' });
      try { return res.json({ key: await key(PICTURES.model) }); }
      catch (e) { console.warn('[ask] no picture key:', e.reason || e.message); return res.status(503).json({ error: 'busy' }); }
    }
    async function pictured(req, res, path, make) {
      res.set('Cache-Control', 'no-store');
      const gone = new AbortController();
      res.on('close', () => { if (!res.writableEnded) gone.abort(new Error('the visitor left')); });
      const out = await make(gone.signal).catch(e => { console.error('[ask]', e.message); return { status: 503, body: { error: 'busy' } }; });
      visits?.record(req, 'ask', { path, detail: out.bytes ? 'picture made' : 'no picture (' + (out.body?.error || out.status) + ')' });
      if (out.kept) res.set('X-Picture-Kept', out.kept);
      if (out.bytes) return res.type('application/octet-stream').send(out.bytes);
      return res.status(out.status).json(out.body);
    }
    app.get('/api/ask/picture', pictureKey);
    app.post('/api/ask/picture', (req, res) => pictured(req, res, '/', signal => homePicture(req.body, req.ip, signal)));

    // The chat: who it is for, and what subscribing is, or that they have,
    // which is what it takes. It stops once their
    // Closedhand is on a computer (ready), which is where it goes on.
    async function chatter(req) {
      const owner = sessions?.owner(req);
      return owner ? (await db.query(`SELECT o.id, o.email, a.state,
        (SELECT h.emailed_at IS NOT NULL OR h.mail_at IS NOT NULL FROM held_names h WHERE h.owner_id = o.id ORDER BY h.release_at DESC LIMIT 1) AS emailed
        FROM owners o LEFT JOIN addresses a ON a.owner_id = o.id WHERE o.id = $1 LIMIT 1`, [owner])).rows[0] : null;
    }
    app.get('/api/chat', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const person = await chatter(req);
        if (!person) return res.status(401).json({ error: 'signed out' });
        // Names this account's conversation in the browser, so one account never opens another's.
        const who = crypto.createHash('sha256').update('chat:' + person.id).digest('hex').slice(0, 16);
        if (person.state) return res.json({ who, ready: person.state === 'active' });
        if (!on()) return res.status(503).json({ error: 'off' });
        const [offer, proof] = await Promise.all([plus?.chatOffer(person.id, req.get('cf-ipcountry')) || null, key().catch(e => { console.warn('[chat] no key:', e.reason || e.message); return null; })]);
        return res.json({ who, ready: false, email: person.email || null, emailed: !!person.emailed, offer, key: proof });
      } catch (e) { console.warn('[chat] not ready:', e.reason || e.message); return res.status(503).json({ error: 'busy' }); }
    });
    const chatting = go => async (req, res) => {
      if (req.headers.origin !== baseUrl) return res.status(403).json({ error: 'Open this page on closedhand.com.' });
      let person = null;
      try { person = await chatter(req); } catch (e) { console.error('[chat]', e.message); return res.status(503).json({ error: 'busy' }); }
      if (!person) return res.status(401).json({ error: 'signed out' });
      if (person.state) return res.status(403).json({ error: 'ready' });
      return go(req, res, person.id);
    };
    app.post('/api/chat', chatting((req, res, owner) => answer(req, res, '/chat', (piece, signal) => chat(req.body, owner, piece, signal))));
    app.get('/api/chat/picture', pictureKey);
    app.post('/api/chat/picture', chatting((req, res, owner) => pictured(req, res, '/chat', signal => picture(req.body, owner, signal))));
    app.post('/api/chat/picture/unlock', chatting(async (req, res, owner) => {
      res.set('Cache-Control', 'no-store');
      const out = await unlock(req.body, owner).catch(e => { console.error('[chat]', e.message); return { status: 503, body: { error: 'busy' } }; });
      return res.status(out.status).json(out.body);
    }));
    // Someone who asked went on to the download: counted, nothing else.
    app.post('/api/ask/went', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const who = 'went:' + sender(req.ip), counts = await countsToday();
        if (counts.get(sender(req.ip)) && !counts.get(who)) { counts.set(who, 1); await count('went'); }
      } catch (e) { console.error('[ask] not counted:', e.message); }
      res.json({ ok: true });
    });
  }

  // The last days' totals, for the insights page.
  async function days(n = 14) {
    return (await db.query("SELECT to_char(day, 'YYYY-MM-DD') AS day, asks, askers, capped, went FROM site_asks WHERE day > current_date - $1::int ORDER BY day DESC", [n])).rows;
  }

  return { register, ask, chat, picture, homePicture, unlock, key, days, on, left, sweep: forget };
}

module.exports = { create, INSTRUCTION, chatInstruction, APPS, MAX_TOKENS, THINKING_TOKENS, CHAT, PICTURES };
