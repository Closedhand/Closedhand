// The language of the person's latest message, when it can be told for sure,
// so the reply can be told to use it. One Vietnamese question once turned the
// rest of a conversation Vietnamese: English questions after it were answered
// in Vietnamese, because the model copied the conversation instead of the
// message. Only clear cases are named; anything unclear gets the plain rule.
//
// A language counts when the message is written in it, not when it only names
// something in it or drops in a word. "It's called サクラジム 梅田店. Did you
// search that?" is an English question about a Japanese name, and naming
// Japanese for it got a whole reply in Japanese; "Book すし for 2" did too, and
// 大阪 on its own was named Chinese. So each language is read by what holds a
// sentence together: English's small words, Japanese's particles and endings,
// Chinese's grammar characters, and for the other scripts more than one word.
// A word or two of English around it is enough to leave it unnamed, and so is
// a name, a greeting or a thank you on its own. One language written so is
// named; none, or two, get the plain rule.
const SCRIPTS = [
  [/[\uac00-\ud7af]/g, "Korean"],
  [/[\u0e00-\u0e7f]/g, "Thai"],
  [/[\u0600-\u06ff]/g, "Arabic"],
  [/[\u0400-\u04ff]/g, "Russian"],
  [/[\u0590-\u05ff]/g, "Hebrew"],
  [/[\u0900-\u097f]/g, "Hindi"],
];
const KANA = /[\u3040-\u30ff]/;
const HAN = /[\u4e00-\u9fff]/g;
const JAPANESE_CHARS = /[\u3040-\u30ff\u4e00-\u9fff]/g;
const JAPANESE_GRAMMAR = /[はがをにで]|から|まで|(?:です|ます|ません|でした|ました|ください|下さい|たい|ない|いい|どう|[たてだるよね])か?[\s。、！？!?…ー〜]*(?:\n|$)/;
const JAPANESE_GREETING = /^(?:こんにちは|こんばんは|おはよう|ありがとう|どうも|すみません|ごめんなさい|お願いします|お疲れ様です|よろしく|さようなら|いただきます|はい|いいえ|ございます|ございました|お願い|します|[\s、。！？!?…ー〜])+$/;
// Characters only a Chinese sentence has; the second lot are in Japanese
// words too (目的, 完了), so it takes two of them.
const CHINESE_ONLY = /[吗呢吧么你她们这没很说嗎們這妳沒說]/;
const CHINESE_ALSO = /[的了是我他就也個]/g;
// English standing on its own among another script: "book", "translate:".
const LOWER_WORD = /(?<![\w\u3040-\u30ff\u4e00-\u9fff.@/-])[a-z]{2,}(?![\w\u3040-\u30ff\u4e00-\u9fff.@/-])/;
const FIRST_WORD = /^[A-Za-z]{2,} /;
// Letters only Vietnamese uses among the common Latin-script languages.
const VIETNAMESE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/i;
const ENGLISH_WORDS = new Set("the a an and or but is are was were be been my me i you your it its this that what when where who why how can could would should will do does did to of in on at for with from about please thanks thank hi hello yes no not just any some there here have has had our we they them u ur pls plz thx teh wat wats w tmrw tmr".split(" "));

function messageLanguage(text) {
  const t = String(text || "").replace(/https?:\/\/\S+|\S+@\S+/g, " ").trim();
  const count = (re) => (t.match(re) || []).length;
  const latin = count(/[a-z]/gi);
  const written = [];
  const mixed = (own) => (LOWER_WORD.test(t) || FIRST_WORD.test(t)) && own < latin * 4;
  if (KANA.test(t)) {
    if (count(JAPANESE_CHARS) >= 5 && JAPANESE_GRAMMAR.test(t) && !JAPANESE_GREETING.test(t) && !mixed(count(JAPANESE_CHARS))) written.push("Japanese");
  } else if (count(HAN) >= 4 && (CHINESE_ONLY.test(t) || count(CHINESE_ALSO) >= 2) && !mixed(count(HAN))) {
    written.push("Chinese");
  }
  for (const [re, name] of SCRIPTS) {
    const runs = t.match(new RegExp(`${re.source}+`, "g")) || [];
    // Thai puts no spaces between its words.
    if ((runs.length >= 2 || (name === "Thai" && count(re) >= 8)) && count(re) > latin) written.push(name);
  }
  // The Latin-script words, read apart from any other script in the message.
  const words = t.toLowerCase().match(/[a-z\u00c0-\u024f\u1e00-\u1eff']+/g) || [];
  const vietnamese = words.filter((w) => VIETNAMESE.test(w)).length;
  if (vietnamese >= 2 && vietnamese / words.length >= 0.3) written.push("Vietnamese");
  else {
    // Accented words are names ("Phở Hùng") or another language ("mañana"):
    // English is read from the rest, while they stay a small share.
    const plain = words.filter((w) => !/[^a-z']/.test(w));
    const english = plain.filter((w) => ENGLISH_WORDS.has(w)).length;
    if (plain.length >= 3 && plain.length * 3 >= words.length * 2 && english >= 2 && english / plain.length >= 0.2) written.push("English");
  }
  return written.length === 1 ? written[0] : null;
}

// Whether a message of theirs is in a language they don't usually write, for
// sure: a few English words may be a title or a name ("Let it be").
function turnedTo(text, usual) {
  const lang = messageLanguage(text);
  if (!lang || !usual || lang === usual) return lang;
  return lang === "English" && (String(text).match(/[A-Za-z']+/g) || []).length < 5 ? null : lang;
}
// A long text in a language they don't write is likely pasted, not said.
const pasted = (text) => String(text).length > 160 || /\n[\s\S]*\n/.test(String(text).trim());

// A few words, which could be a name, a title or a thanks as easily as a change
// of language: not enough to go by, whatever they are in.
const few = (text) => (String(text).match(/[\p{L}\p{M}']+/gu) || []).length < 5 && (String(text).match(JAPANESE_CHARS) || []).length < 12;

// The line a reply is given: the language by name when it is clear, otherwise
// the one they usually write (lib/in-their-language.js), so a word or a name
// in another never turns the conversation.
// A term in another language they haven't written themselves comes with its
// meaning: a reply naming forms only in another language's words reads as if
// the person knew that language.
function languageRule(text, usual = require("./in-their-language").usual(text)) {
  const lang = turnedTo(text, usual);
  const into = lang && usual && lang !== usual && pasted(text)
    ? `their latest message is in ${lang}, and they usually write ${usual}. If it is a text they are showing you (an email, a page), reply in ${usual}; if they are talking to you in ${lang}, reply in ${lang}.` : null;
  const meaning = (theirs) => ` A term in another language that they haven't written themselves (a form, a document, a tax) is followed by its meaning in ${theirs} the first time it appears in a reply; a name needs none.`;
  if (into) return `LANGUAGE: ${into}${meaning("the reply's language")}`;
  if (lang) return `LANGUAGE: their latest message is in ${lang}. Reply in ${lang}, whatever language earlier messages, names in it or what you find are in.${meaning(lang)}`;
  if (usual) return `LANGUAGE: they write to you in ${usual}. Reply in ${usual}, whatever language a word or a name in their latest message, or what you find, is in${few(text) ? ": their latest message is too short to be a change of language." : "; only a whole message to you in another language is answered in that one."}${meaning(usual)}`;
  return `LANGUAGE: reply in the language their latest message is written in, whatever language earlier messages, names in it or what you find are in.${meaning("theirs")}`;
}

// The language a reply to this comes in, or null when nothing says.
function replyLanguage(text) {
  const usual = require("./in-their-language").usual(text);
  return turnedTo(text, usual) || usual;
}

module.exports = { messageLanguage, turnedTo, replyLanguage, pasted, languageRule };
