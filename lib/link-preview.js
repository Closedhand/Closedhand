// The box under a link Closedhand sends in WhatsApp, written by Closedhand
// from what it already knows and never fetched: WhatsApp's own would load
// the page from here, and a page behind the personal URL previews as its
// sign-in (lib/platforms/whatsapp-linked.js NO_PREVIEW). Only Closedhand's own
// links get one: a draft's review page shows the draft's subject and opening
// words (lib/draft-review.js previewOf), a page its title and its first
// picture. With no picture of its own, the box has the fist, on the app's dark
// ground.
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

// A page's first picture, small, or null when it has none that shows. bytes(name)
// reads one kept beside the page (lib/page-media.js).
async function pagePicture(content, bytes) {
  const { namedParts, extOf } = require("./page-media");
  const name = namedParts(content).find((n) => /^(png|jpe?g|gif|webp)$/.test(extOf(n)));
  if (!name) return null;
  try {
    return await require("sharp")(await bytes(name)).rotate().flatten({ background: "#ffffff" })
      .resize(300, 300, { fit: "cover", position: "attention" }).jpeg({ quality: 72 }).toBuffer();
  } catch (e) {
    console.warn("[link-preview] the page's picture not used:", e.message);
    return null;
  }
}

// The preview for a message's first own link, as Baileys takes it, or null.
// page(id): { title, picture } of a page, or null; picture() is asked for only
// when there is a title to show it with.
async function previewFor(text, base, { page }) {
  const own = ownLink(text, base);
  if (!own) return null;
  let title = null, description = "", its = null;
  if (own.kind === "draft") {
    const kept = require("./draft-review").previewOf(own.id);
    if (kept) ({ title, description } = kept);
  } else {
    its = await page(own.id).catch(() => null);
    title = its?.title || null;
  }
  if (!title) return null;
  const jpegThumbnail = (its?.picture ? await its.picture() : null) || await picture();
  return { "matched-text": own.url, title, description, ...(jpegThumbnail ? { jpegThumbnail } : {}) };
}

module.exports = { ownLink, opening, pagePicture, previewFor };
