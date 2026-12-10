// The box under a link Closedhand sends in WhatsApp, written by Closedhand
// from what it already knows and never fetched: WhatsApp's own would load
// the page from here, and a page behind the personal URL previews as its
// sign-in (lib/platforms/whatsapp-linked.js NO_PREVIEW). Only Closedhand's own
// links get one: a draft's review page shows the draft's subject and opening
// words (lib/draft-review.js previewOf), a page its title. The fist, on the
// app's dark ground, is the box's picture.
const path = require("path");

const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

// The first of Closedhand's own links in the text: { url, kind, id } or null.
function ownLink(text, base) {
  if (!base) return null;
  const at = String(base).replace(/\/+$/, "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = String(text || "").match(new RegExp(`${at}/(draft|page)/(${ID})(?![\\w/-])`, "i"));
  return m ? { url: m[0], kind: m[1].toLowerCase(), id: m[2].toLowerCase() } : null;
}

// One line of words, cut at a word near its end.
function opening(text, most = 150) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > most ? flat.slice(0, most).replace(/\s+\S*$/, "") + "…" : flat;
}

let _picture;
async function picture() {
  if (_picture !== undefined) return _picture;
  try {
    const sharp = require("sharp");
    const fist = await sharp(path.join(__dirname, "..", "webapp", "public", "fist.png"))
      .resize(60, 60, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } }).toBuffer();
    _picture = await sharp({ create: { width: 96, height: 96, channels: 3, background: "#100E0D" } })
      .composite([{ input: fist, gravity: "centre" }]).jpeg({ quality: 85 }).toBuffer();
  } catch (e) {
    console.warn("[link-preview] no picture:", e.message);
    _picture = null;
  }
  return _picture;
}

// The preview for a message's first own link, as Baileys takes it, or null.
// pageTitle(id): a page's title, or null.
async function previewFor(text, base, { pageTitle }) {
  const own = ownLink(text, base);
  if (!own) return null;
  let title = null, description = "";
  if (own.kind === "draft") {
    const kept = require("./draft-review").previewOf(own.id);
    if (kept) ({ title, description } = kept);
  } else {
    title = await pageTitle(own.id).catch(() => null);
  }
  if (!title) return null;
  const jpegThumbnail = await picture();
  return { "matched-text": own.url, title, description, ...(jpegThumbnail ? { jpegThumbnail } : {}) };
}

module.exports = { ownLink, opening, previewFor };
