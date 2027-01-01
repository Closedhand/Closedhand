// The reply follows the language of the latest message, not the conversation.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { messageLanguage, languageRule } = require('../lib/message-language');

test('clear cases are named, unclear ones get the plain rule', () => {
  assert.equal(messageLanguage('wots hapnin w my trane tmrw, wen shud i go'), 'English');
  assert.equal(messageLanguage('Is it raining in Fixture Town right now?'), 'English');
  assert.equal(messageLanguage('Hôm nay trời có lạnh không?'), 'Vietnamese');
  assert.equal(messageLanguage('明天会下雨吗'), 'Chinese');
  assert.equal(messageLanguage('ok'), null);
  assert.equal(messageLanguage('¿Va a llover mañana?'), null);
  assert.match(languageRule('What is on today?'), /in English\. Reply in English, whatever language earlier messages, names in it or what you find are in\./);
  assert.match(languageRule('ok'), /reply in the language their latest message is written in/);
  assert.match(languageRule('What is on today?'), /A term in another language that they haven't written themselves \(a form, a document, a tax\) is followed by its meaning in English the first time it appears in a reply; a name needs none\./);
  assert.match(languageRule('ok'), /followed by its meaning in theirs the first time/);
});

test('a name in another script does not change the language the message is written in', () => {
  // An English question naming a Japanese café was answered all in Japanese.
  assert.equal(messageLanguage('It\u2019s called this: ミナトカフェ 港駅前店\n\nDid you look that up? I just did and found some emails from them\u2026'), 'English');
  assert.equal(messageLanguage('Is 北京 nice this time of year?'), 'English');
  assert.equal(messageLanguage('Did you read Толстой at school?'), 'English');
  assert.equal(messageLanguage('Did you book 김민준 a table?'), 'English');
  assert.equal(messageLanguage('Did you book Phở Hùng for tonight?'), 'English');
  // And the other way round: an English name in a Japanese sentence.
  assert.equal(messageLanguage('この店 Blue Bottle はどう？'), 'Japanese');
  assert.equal(messageLanguage('iPhoneの新しいモデルはいつ発売されますか'), 'Japanese');
  assert.equal(messageLanguage('Какая погода завтра?'), 'Russian');
  assert.equal(messageLanguage('내일 비 와?'), 'Korean');
  assert.equal(messageLanguage('what does これは何ですか mean?'), 'English');
});

test('a word, a name or a thank you in another language never turns the conversation, either way', () => {
  const { turnedTo } = require('../lib/message-language');
  const inEnglish = ['サクラジム', '大阪', '寿司', 'ありがとう', 'ありがとうございます！', 'thanks, ありがとう', 'こんにちは', '了解', 'Book すし for 2', 'Book すしざんまい tomorrow', 'see 予約の確認について',
    'translate: 明日は行けません', 'ラーメン place', '明日 meeting', 'arigatou!', '京都 or 東京都', 'спасибо', '김치', 'gracias', 'Order ボルシチ and борщ'];
  for (const said of inEnglish) { const lang = turnedTo(said, 'English'); assert.ok(lang === null || lang === 'English', `${said}: ${lang}`); assert.match(languageRule(said, 'English'), /Reply in English/, said); }
  const inJapanese = ['Netflix', 'OK thanks', 'Let it be', 'please', 'Google Calendar', 'https://x.example/the-best-of-it', '了解です', 'PDFにして', 'はい', 'This is the one'];
  for (const said of inJapanese) { const lang = turnedTo(said, 'Japanese'); assert.ok(lang === null || lang === 'Japanese', `${said}: ${lang}`); assert.match(languageRule(said, 'Japanese'), /Reply in Japanese/, said); }
});

test('a short reply stays in the language they were just writing, or the one they usually do', async () => {
  const config = require('../lib/config'), { getConf, setConf } = config, kept = {};
  config.getConf = async k => kept[k]; config.setConf = async p => Object.assign(kept, p);
  const { heard } = require('../lib/in-their-language');
  const into = async said => { await heard(said); return /[Rr]eply in (\w+)/.exec(languageRule(said))[1]; };
  try {
    assert.equal(await into('Can you find the café Orla told me about?'), 'English');
    for (const said of ['ありがとう!', '大阪', 'ok', '👍', '2']) assert.equal(await into(said), 'English', said);
    // One message really in Japanese is answered in it, and so is the yes after it.
    assert.equal(await into('明日の大阪の天気を教えてください'), 'Japanese');
    assert.equal(await into('はい'), 'Japanese');
    assert.equal(await into('ok thanks'), 'English');
    assert.equal(await into('来週の予定も教えてください'), 'Japanese');
    for (const said of ['Netflix', 'OK thanks', 'Let it be', 'はい']) assert.equal(await into(said), 'Japanese', said);
  } finally { Object.assign(config, { getConf, setConf }); }
});

test('a whole message in another language is answered in it; a long text shown is not taken for their own', () => {
  assert.match(languageRule('明日の予定を教えてください', 'English'), /Reply in Japanese, whatever/);
  assert.match(languageRule('What do I have on tomorrow afternoon?', 'Japanese'), /Reply in English, whatever/);
  assert.match(languageRule('田中様\n\n予約の件でご連絡しました。来週の月曜日は空いていますか。\n\n山田', 'English'), /they usually write English\. If it is a text they are showing you/);
  assert.match(languageRule('ok', null), /reply in the language their latest message is written in/);
  for (const said of ['Zoomのリンクを送って', 'この店 Blue Bottle はどう？', '明日の天気を教えて', '明天的会议是几点吗']) assert.ok(messageLanguage(said), said);
});

test('the chat, the background agent and the hand-off line all carry it', () => {
  const root = path.join(__dirname, '..', 'lib');
  const engine = fs.readFileSync(path.join(root, 'engine.js'), 'utf8');
  assert.match(engine, /const languageBlock = lastUserMessage \? "\\n" \+ require\("\.\/message-language"\)\.languageRule\(lastUserMessage\) : "";/);
  assert.match(engine, /projectsBlock \+ languageBlock \+/);
  assert.match(engine, /in first person and in \$\{lang \? `\$\{lang\}, whatever language a name in it looks like` : "the language of their request"\}/);
  assert.match(fs.readFileSync(path.join(root, 'agents.js'), 'utf8'), /require\("\.\/message-language"\)\.languageRule\(/);
});
