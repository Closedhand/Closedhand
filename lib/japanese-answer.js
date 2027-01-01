// A plain yes or no written in Japanese, to a question that waits for one.
// Whole replies only, as in English (lib/confirmation.js): はい、送ってください is a
// yes, はい、でも件名を変えて is not an answer. 大丈夫, いいです and 結構です are left
// out: each is said for yes and for no.
const PLEASE = "(?:ください|下さい|お願いします|お願い|ね|よ)*";
const YES = new RegExp(`^(?:(?:はい|ええ|うん|オッケー|オーケー|ok|いいよ|いいですよ|もちろん|どうぞ|お願いします|お願い|よろしくお願いします|よろしく|了解です|了解しました|了解|承認します|承認|(?:それで|これで)?(?:送って|送信して|送信|実行して|実行|進めて|続けて|やって|削除して))${PLEASE})+$`);
const NO = new RegExp(`^(?:(?:いいえ|いえ|いや|だめです|だめ|ダメです|ダメ|やめて|やめます|やめる|やめ|キャンセルして|キャンセル|中止して|中止|(?:送ら|送信し|実行し|削除し|し)ないで|まだです|まだ)${PLEASE})+$`);

function japaneseAnswer(text) {
  const said = String(text || "").normalize("NFKC").toLowerCase().replace(/[\s、。,.!~ー〜…]+$/g, "").replace(/[\s、。,.!]+/g, "");
  if (!said || said.length > 30 || !/[\u3040-\u30ff\u4e00-\u9fff]/.test(said)) return null;
  return NO.test(said) ? "no" : YES.test(said) ? "yes" : null;
}

// The same to "sign in here, then tell me": done, not yet, or can't.
function japaneseSignIn(text) {
  const said = String(text || "").normalize("NFKC").trim();
  if (!/[\u3040-\u30ff\u4e00-\u9fff]/.test(said) || said.length > 40) return null;
  if (/まだ|待って|後で|あとで/.test(said)) return "wait";
  if (/(?:ログイン|サインイン|入力)?(?:でき(?:ない|ません)|しない|しません|やめ|無理)/.test(said) || japaneseAnswer(said) === "no") return "no";
  if (/(?:ログイン|サインイン)(?:しました|した|済み|完了|できました|できた)|^(?:できました|できた|完了(?:しました|です)?|終わりました|終わった|済みました|済み(?:です)?)[。!！]*$/.test(said) || japaneseAnswer(said) === "yes") return "done";
  return null;
}

module.exports = { japaneseAnswer, japaneseSignIn };
