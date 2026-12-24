// lib/attachments.js: saving, loading, listing and clearing attachments

const fs = require("fs");
const path = require("path");
const ctx = require("./context");
const { saveStore } = require("./storage");

const BOT_DIR = path.resolve(__dirname, "..");
// Working copies, kept with the rest of Closedhand's data (STORAGE_DIR, whose
// attachments folder holds the lasting copies). Worked out from the code's
// own folder, they were written inside the Mac app: the signed app changed,
// so each update downloaded the whole app (752 MB) instead of its difference,
// and the copies went with every update. A checkout run by hand, with no
// STORAGE_DIR, keeps them beside the code.
const ATTACHMENTS_DIR = process.env.STORAGE_DIR ? path.join(path.resolve(process.env.STORAGE_DIR), "attachment-copies") : path.join(BOT_DIR, "attachments");
// Where a file's working copy is now, whatever folder its record was saved with.
const localPath = (att) => path.join(ATTACHMENTS_DIR, path.basename(att.filePath || `${att.id}.${att.ext}`));

// Ensure attachments directory exists
if (!fs.existsSync(ATTACHMENTS_DIR)) {
  fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
}

function getUserAttachments(userId) {
  if (!ctx.store.attachments[userId]) {
    ctx.store.attachments[userId] = [];
  }
  return ctx.store.attachments[userId];
}

// Saving several images from one message happens inside a single millisecond,
// so the timestamp alone is not a unique id: without the counter the files
// overwrite each other on disk and the store holds duplicate ids.
let _attachmentCounter = 0;

function saveAttachment(userId, fileData, description) {
  const id = `att_${Date.now()}_${(_attachmentCounter = (_attachmentCounter + 1) % 1000)}`;
  const filePath = path.join(ATTACHMENTS_DIR, `${id}.${fileData.ext}`);

  fs.writeFileSync(filePath, fileData.buffer);

  const attachments = getUserAttachments(userId);
  const entry = {
    id: id,
    filePath: filePath,
    fileName: fileData.fileName,
    mediaType: fileData.mediaType,
    ext: fileData.ext,
    isImage: fileData.isImage,
    isText: fileData.isText,
    isPdf: fileData.isPdf,
    description: description || "an uploaded file",
    // Whose it is: "chat" is one Closedhand sent (made, or passed on).
    direction: fileData.direction || "in",
    lastAccessed: Date.now(),
  };
  attachments.push(entry);

  saveStore();

  // The container has no persistent disk, so the file above lives only until
  // the next deploy. Copy it to storage and record it, so it is still there
  // tomorrow and so the user can find it again. Fire and forget: the caller
  // is mid conversation and must not wait on an upload, and a failed copy
  // should not lose them the turn.
  (async () => {
    try {
      const { uploadFile, UserStore } = require("../user-store");
      const storagePath = await uploadFile(userId, id, fileData.buffer, fileData.mediaType);
      const store = await UserStore.load(userId);
      await store.saveAttachment({
        id,
        fileName: fileData.fileName,
        // As it is by now: a picture's description can follow it (describedAs).
        description: entry.description,
        mediaType: fileData.mediaType,
        storagePath,
        sizeBytes: fileData.buffer ? fileData.buffer.length : 0,
        direction: fileData.direction || "in",
      });
    } catch (e) {
      console.error(`[attachments] Could not persist ${id}: ${e.message}`);
    }
  })();

  return id;
}

// A description written after its files were saved (a picture's, written
// beside the reply, lib/engine.js): on their entries, and on their rows,
// which a copy still being saved takes from the entry.
function describedAs(userId, ids, description) {
  for (const a of getUserAttachments(userId)) if (ids.includes(a.id)) a.description = description;
  const { supabase } = require("./db");
  for (const id of ids) {
    (async () => {
      const { error } = await supabase.from("attachments").update({ description }).eq("user_id", userId).eq("attachment_id", id);
      if (error) console.error(`[attachments] ${id} not described: ${error.message}`);
    })().catch(() => {});
  }
}

// The name of an attachment Closedhand sent in the chat (a picture it made, a
// file it put together), or null for the person's own (lib/send-gate.js).
function madeName(userId, attachmentId) {
  const a = getUserAttachments(userId).find((x) => x.id === attachmentId);
  return a && a.direction === "chat" ? a.fileName || attachmentId : null;
}

// Opening a file the person sent keeps it another 90 days (lib/file-expiry.js).
function usedNow(userId, attachmentId) {
  const { supabase } = require("../user-store");
  Promise.resolve(supabase.from("attachments").update({ last_used_at: new Date().toISOString() })
    .eq("user_id", userId).eq("attachment_id", attachmentId)).catch(() => {});
}

async function loadAttachment(attachmentId) {
  for (const userId of Object.keys(ctx.store.attachments)) {
    const att = ctx.store.attachments[userId].find((a) => a.id === attachmentId);
    if (att) {
      usedNow(userId, attachmentId);
      try {
        // After a deploy the local copy is gone, because the container has no
        // persistent disk. Fall back to the copy in storage rather than
        // telling the user a file they sent this morning no longer exists.
        let buffer;
        const local = localPath(att);
        if (fs.existsSync(local)) {
          buffer = fs.readFileSync(local);
        } else {
          const { downloadFile } = require("../user-store");
          buffer = await downloadFile(att.storagePath || `${userId}/${att.id}`);
          if (!buffer) throw new Error("attachment no longer available");
          try { fs.writeFileSync(local, buffer); } catch (_) { /* cache only */ }
        }

        if (att.isImage) {
          return {
            _type: "image",
            base64: buffer.toString("base64"),
            mediaType: att.mediaType,
            description: att.description,
          };
        }
        // Everything else is read whole by the one reader (lib/file-reader.js);
        // view_attachment hands it over a part at a time when it is long.
        const read = await require("./file-reader").readFile(buffer, att.fileName || `file.${att.ext}`);
        if (read.kind === "audio" || read.kind === "video") {
          // What's said in it, heard again on this computer, with its times.
          const heard = await require("./video").hearMedia({ userId, buffer, name: att.fileName, video: read.kind === "video" })
            .catch((e) => ({ error: e }));
          const said = heard.error ? `[${heard.error.userFacing ? heard.error.message : "Closedhand couldn't hear this file just now."}]`
            : require("./hear-route").saidText(heard.said) || "[Nothing is said in it.]";
          return { _type: "text", textContent: `What's said, each line with its time:\n${said}`, fileName: att.fileName, description: att.description };
        }
        return { _type: "text", textContent: read.text || `[${read.note || "There is no text in this file."}]`, fileName: att.fileName, description: att.description };
      } catch (e) {
        return {
          error: `This attachment was deleted from local storage. I can only see the original description: "${att.description}". Ask the user to re-upload the file if you need to see the full content.`,
        };
      }
    }
  }
  if (await adoptStored(attachmentId)) return loadAttachment(attachmentId);
  return { error: `Attachment ${attachmentId} not found.` };
}

// A file kept for this person but not in this process's list: one added to a
// project on the dashboard is stored and recorded there, not sent through a
// chat. Taken into the list, so it reads like any other.
async function adoptStored(attachmentId) {
  const userId = ctx.activeUserId;
  if (!userId || !attachmentId) return false;
  const { supabase } = require("../user-store");
  const { data, error } = await supabase.from("attachments").select("attachment_id, file_name, description, media_type, storage_path, direction")
    .eq("user_id", userId).eq("attachment_id", attachmentId).limit(1);
  const row = !error && data && data[0];
  if (!row || getUserAttachments(userId).some((a) => a.id === row.attachment_id)) return false;
  const ext = ((/\.([a-z0-9]+)$/i.exec(row.file_name || "") || [])[1] || "bin").toLowerCase();
  getUserAttachments(userId).push({
    id: row.attachment_id, filePath: path.join(ATTACHMENTS_DIR, `${row.attachment_id}.${ext}`), storagePath: row.storage_path,
    fileName: row.file_name, mediaType: row.media_type, ext, isImage: /^image\//.test(row.media_type || ""), isPdf: row.media_type === "application/pdf",
    description: row.description || "an uploaded file", direction: row.direction || "in", lastAccessed: Date.now(),
  });
  return true;
}

// Raw bytes for an attachment, for attaching to an outgoing email. Unlike
// loadAttachment this does NOT extract/transform: it returns the original file
// so it can be re-sent as-is. Disk first, storage fallback (agents have no
// local copy), matching send_file.
async function loadAttachmentRaw(attachmentId) {
  for (const userId of Object.keys(ctx.store.attachments || {})) {
    const att = (ctx.store.attachments[userId] || []).find((a) => a.id === attachmentId);
    if (!att) continue;
    usedNow(userId, attachmentId);
    let buffer;
    if (fs.existsSync(localPath(att))) {
      buffer = fs.readFileSync(localPath(att));
    } else {
      const { downloadFile } = require("../user-store");
      buffer = await downloadFile(att.storagePath || `${userId}/${att.id}`);
    }
    if (!buffer) return null;
    return { buffer, fileName: att.fileName || attachmentId, mimeType: att.mediaType || "application/octet-stream", direction: att.direction || "in" };
  }
  if (await adoptStored(attachmentId)) return loadAttachmentRaw(attachmentId);
  return null;
}

// A picture held back, then sent when asked for: kept from then on as any
// picture Closedhand sent (90 days after last used), not deleted after a day.
async function keepAsSent(userId, attachmentId) {
  const entry = getUserAttachments(userId).find((a) => a.id === attachmentId);
  if (entry) { entry.direction = "chat"; saveStore(); }
  const { error } = await require("./db").supabase.from("attachments").update({ direction: "chat", last_used_at: new Date().toISOString() }).eq("user_id", userId).eq("attachment_id", attachmentId);
  if (error) console.error(`[attachments] ${attachmentId} not kept as sent: ${error.message}`);
}

function listAttachments(userId) {
  const attachments = getUserAttachments(userId);
  if (attachments.length === 0) return "No attachments saved.";
  return attachments
    .map((a) => `${a.id}: ${a.description || a.fileName || "a file"}`)
    .join("\n");
}

module.exports = {
  ATTACHMENTS_DIR,
  getUserAttachments,
  saveAttachment,
  loadAttachment,
  loadAttachmentRaw,
  listAttachments, madeName, keepAsSent, describedAs
};
