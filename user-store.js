// ============================================================
// user-store.js — Per-user data layer with Supabase backend
// 
// Drop-in replacement for the global store object.
// Load at start of message, use synchronously, save at end.
//
// Usage:
//   const userStore = await UserStore.load(userId);
//   userStore.notes["key"] = "value";        // same as before
//   userStore.conversations.push(message);   // same as before
//   await userStore.save();                   // writes to Supabase
// ============================================================

const { supabase } = require("./lib/db");

// What a conversation holds, as one short string: its length and a hash of
// its whole text, so a save can tell a copy that changed from one that did
// not (UserStore.save).
function conversationSig(list) {
  const text = JSON.stringify(Array.isArray(list) ? list : []);
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return `${text.length}:${(h >>> 0).toString(36)}`;
}
const { encryptTokens, decryptTokens } = require("./crypto-tokens");
// What a note says, as a save compares it: everything but when it was last
// read, which every read changes and nothing uses. A copy writes only the
// notes it changed: writing every note it held put back one deleted in the
// same turn (the save went out just before the delete and landed after it),
// and a background pass holding a copy for minutes could do the same to any
// note removed or rewritten meanwhile.
function factSig(note) {
  if (note && typeof note === "object" && note.value !== undefined) {
    const { lastAccessed, accessCount, ...said } = note;
    return JSON.stringify(said);
  }
  return JSON.stringify(String(note));
}

class UserStore {
  constructor(userId) {
    this.userId = userId;
    this.conversations = [];
    this.facts = {};
    // Each note as last read or written (factSig), and notes deleted since
    // the last save: both kept by the save queue, in order (_saveNow).
    this._factSigs = new Map();
    this._factDeletes = new Set();
    this.schedules = [];
    this.attachments = [];
    this.location = null;
    this.pulse = {
      enabled: false,
      intervalMinutes: 20,
      quietStart: 22,
      quietEnd: 7,
      lastRun: null,
      lastNotified: null,
      recentNotifications: [],
      sentAttachments: [],
    };
    this.connections = {};  // { google: { tokens, config }, shopify: { tokens, config }, ... }
    this.sandbox = null;    // { railway_service_id, hostname, sandbox_token, status, ... }
    this.workspaceFiles = null; // { files: [...], cached_at: "..." } — cached /workspace listing
    this.profile = null;
    // True when the profile read failed (not merely "no row"): the settings
    // are unknown, which is different from having chosen nothing.
    this.settingsUnread = false;
    this.activeThreadId = null;
    this.threadList = [];
    this.userRules = [];
    this.tables = [];
    this.ragDocumentCount = 0;

    // Track what changed so we only write what's needed
    this._dirty = new Set();
  }

  // Legacy alias: callers read userStore.notes; data lives in this.facts.
  get notes() { return this.facts; }

  // ============================================================
  // LOAD — Pull all user data from Supabase in parallel
  // ============================================================
  static async load(userId) {
    const store = new UserStore(userId);

    // Fetch everything in parallel for speed
    const [notesRes, schedRes, attRes, pulseRes, connRes, profileRes, sandboxRes, bridgeRes, rulesRes, ragDocsRes] =
      await Promise.all([
        supabase
          .from("facts")
          .select("key, value, category, subject")
          .eq("user_id", userId),
        supabase
          .from("schedules")
          .select("*")
          .eq("user_id", userId)
          .eq("enabled", true),
        supabase
          .from("attachments")
          .select("*")
          .eq("user_id", userId)
          .order("created_at", { ascending: false }),
        supabase
          .from("pulse_config")
          .select("*")
          .eq("user_id", userId)
          .single(),
        supabase
          .from("connections")
          .select("service, tokens, config, metadata")
          .eq("user_id", userId),
        supabase
          .from("profiles")
          .select("*")
          .eq("id", userId)
          .single(),
        supabase
          .from("sandboxes")
          .select("*")
          .eq("user_id", userId)
          .eq("status", "active")
          .single(),
        supabase
          .from("user_bridges")
          .select("status")
          .eq("user_id", userId)
          .single(),
        supabase
          .from("user_rules")
          .select("id, rule, source, kind")
          .eq("user_id", userId)
          .eq("active", true),
        supabase
          .from("rag_documents")
          .select("id", { count: "exact", head: true })
          .eq("user_id", userId)
          .eq("status", "ready"),
      ]);

    // The conversation is the active thread.
    try {
      const { data: activeThread } = await supabase
        .from("conversation_threads")
        .select("id, messages")
        .eq("user_id", userId)
        .eq("is_active", true)
        .order("updated_at", { ascending: false })
        .limit(1)
        .single();

      if (activeThread) {
        store.conversations = activeThread.messages || [];
      store._savedCount = store.conversations.length; store._savedTailKey = store.conversations.length + ":" + (store.conversations.length ? String(store.conversations[store.conversations.length - 1].content || "").slice(0, 120) : "");
        store._savedSig = conversationSig(store.conversations);
        store.activeThreadId = activeThread.id;
      } else {
        // No active thread. Auto-resume the most recent thread if it's fresh and short.
        // A project's conversation is never the open one (lib/projects.js).
        const { data: recentThread } = await supabase.from("conversation_threads")
          .select("id, messages, updated_at")
          .eq("user_id", userId)
          .is("project_id", null)
          .order("updated_at", { ascending: false })
          .limit(1)
          .single();

        const fourHoursAgo = Date.now() - 4 * 60 * 60 * 1000;
        const canResume = recentThread
          && new Date(recentThread.updated_at).getTime() > fourHoursAgo
          && (recentThread.messages || []).length < 30;

        if (canResume) {
          // Resume recent thread
          // Resuming is not activity: the thread keeps the time of its last message.
          await supabase.from("conversation_threads")
            .update({ is_active: true })
            .eq("id", recentThread.id);
          store.conversations = recentThread.messages || [];
          store._savedCount = store.conversations.length; store._savedTailKey = store.conversations.length + ":" + (store.conversations.length ? String(store.conversations[store.conversations.length - 1].content || "").slice(0, 120) : "");
          store._savedSig = conversationSig(store.conversations);
          store.activeThreadId = recentThread.id;
        } else if (recentThread && (recentThread.messages || []).length > 2) {
          // Old/long thread not resumable. Vectorise it before starting fresh.
          try {
            const { _vectoriseThread, indexExchanges, exchangesOf } = require("./lib/conversation");
            _vectoriseThread(userId, recentThread.id, recentThread.messages).catch(() => {});
            // Its exchanges are filed as they happen; any from before that, now.
            indexExchanges(userId, recentThread.id, exchangesOf(recentThread.messages)).catch(() => {});
          } catch (_) {}
          // Fall through to create fresh thread
          const { data: newThread } = await supabase.from("conversation_threads")
            .insert({ user_id: userId, is_active: true })
            .select("id").single();
          if (newThread) store.activeThreadId = newThread.id;
        } else if (profileRes.data) {
          // Fresh thread. Never for an account that is gone: something still
          // holding a deleted account (an open tab, a background job) loaded
          // it, and a new thread was made for nobody, refused by the database
          // (2026-12-07).
          const { data: newThread } = await supabase.from("conversation_threads")
            .insert({ user_id: userId, is_active: true })
            .select("id").single();
          if (newThread) store.activeThreadId = newThread.id;
        }
      }

      // Load thread list for sidebar
      const { data: threadList } = await supabase.from("conversation_threads")
        .select("id, title, is_active, created_at, updated_at")
        .eq("user_id", userId)
        .is("project_id", null)
        .order("updated_at", { ascending: false })
        .limit(20);
      store.threadList = threadList || [];
    } catch (e) {
      // With no thread known, the next save makes one.
      console.error("[Threads] could not load the conversation:", e.message);
      store.activeThreadId = null;
      store.threadList = [];
    }

    // Notes — convert rows to object. Values may be plain strings (legacy)
    // or JSON-serialized metadata objects {value, created, lastAccessed, accessCount}.
    if (notesRes.data) {
      for (const row of notesRes.data) {
        let val = row.value;
        // Try to parse JSON metadata format
        if (typeof val === "string" && val.startsWith("{")) {
          try {
            const parsed = JSON.parse(val);
            if (parsed && typeof parsed === "object" && parsed.value !== undefined) {
              val = parsed; // Metadata object
            }
          } catch (e) {} // Not JSON, keep as plain string
        }
        // Category and subject live in columns, not in the value blob, so they
        // can be grouped and looked up in SQL. Carry them onto the in-memory
        // note so a later save writes back what was read rather than nulling
        // them, and so the prompt can say which group a note belongs to.
        if (val && typeof val === "object" && val.value !== undefined) {
          if (row.category) val.category = row.category;
          if (row.subject) val.subject = row.subject;
        }
        store.facts[row.key] = val;
        store._factSigs.set(row.key, factSig(val));
      }
    }

    // Schedules — map to same format
    if (schedRes.data) {
      store.schedules = schedRes.data.map((s) => ({
        name: s.name,
        cron: s.cron_expression,
        task: s.task,
        id: s.id,
      }));
    }

    // Attachments — map to same format.
    //
    // The row keeps what a person needs (name, description, where the bytes
    // are); everything that decides HOW to open the file has to be derived
    // back, because saveAttachment never wrote it. Without this an attachment
    // read from the database has ext, isImage, isPdf and isText all undefined,
    // so view_attachment falls past every branch to "This file type
    // (undefined) can't be viewed directly" for a plain JPEG, and any agent
    // that loads a store from Supabase is blind to a picture the user sent it
    // seconds earlier. The description survives, which is what made it look
    // like a model failure rather than a missing field.
    if (attRes.data) {
      const { IMAGE_EXTENSIONS, MIME_TYPES } = require("./lib/files");
      const { ATTACHMENTS_DIR } = require("./lib/attachments");
      const path = require("path");
      // Name first: it is what saveAttachment used, so it round-trips exactly.
      // Media type is the fallback for a name that carries no extension.
      const extFor = (fileName, mediaType) => {
        const dot = (fileName || "").lastIndexOf(".");
        if (dot > 0) return fileName.slice(dot + 1).toLowerCase();
        const base = (mediaType || "").split(";")[0].trim();
        return Object.keys(MIME_TYPES).find((k) => MIME_TYPES[k] === base) || "";
      };
      store.attachments = attRes.data.map((a) => {
        const ext = extFor(a.file_name, a.media_type);
        return {
          id: a.attachment_id,
          fileName: a.file_name,
          description: a.description,
          mediaType: a.media_type,
          storagePath: a.storage_path,
          sizeBytes: a.size_bytes,
          direction: a.direction,
          date: a.created_at,
          ext,
          isImage: IMAGE_EXTENSIONS.includes(ext),
          isPdf: ext === "pdf",
          // Same shape saveAttachment writes. The file is usually absent in
          // this process, and every reader already falls back to storage, but
          // a real path lets the local cache work and keeps fs calls off
          // undefined.
          filePath: path.join(ATTACHMENTS_DIR, `${a.attachment_id}.${ext}`),
        };
      });
    }

    // Pulse config - load from pulse_config table as fallback, profile settings override below
    if (pulseRes.data) {
      store.pulse = {
        enabled: pulseRes.data.enabled,
        intervalMinutes: pulseRes.data.interval_minutes,
        quietStart: pulseRes.data.quiet_hours_start,
        quietEnd: pulseRes.data.quiet_hours_end,
        lastRun: pulseRes.data.last_run,
        lastNotified: pulseRes.data.last_notified,
      };
    }
    // Also sync lastRun/lastNotified into store for later reference
    const pulseLastRun = pulseRes.data?.last_run || null;
    const pulseLastNotified = pulseRes.data?.last_notified || null;

    // Connections — keyed by service name
    if (connRes.data) {
      for (const conn of connRes.data) {
        store.connections[conn.service] = {
          tokens: decryptTokens(conn.tokens),
          config: conn.config,
          metadata: conn.metadata,
        };
      }
    }

    // Profile (includes location in settings)
    store.settingsUnread = !!(profileRes.error && profileRes.error.code !== "PGRST116");
    if (profileRes.data) {
      store.profile = profileRes.data;
      store.location = profileRes.data.settings?.location || null;

      // Sync pulse state from profile settings (authoritative source, set by dashboard)
      // Profile settings ALWAYS override the pulse_config table
      const ps = profileRes.data.settings?.pulse_settings || {};
      const profileLevel = ps.proactiveLevel;
      if (profileLevel) {
        store.pulse.enabled = profileLevel !== "off";
        store.pulse.proactiveLevel = profileLevel;
      }
      if (ps.quietStart != null) store.pulse.quietStart = ps.quietStart;
      if (ps.quietEnd != null) store.pulse.quietEnd = ps.quietEnd;
      if (ps.deliveryPlatforms) store.pulse.deliveryPlatforms = ps.deliveryPlatforms;
      // Preserve timing fields from pulse_config table
      if (pulseLastRun) store.pulse.lastRun = pulseLastRun;
      if (pulseLastNotified) store.pulse.lastNotified = pulseLastNotified;
    }

    // Sandbox
    if (sandboxRes.data) {
      store.sandbox = sandboxRes.data;
      store.workspaceFiles = sandboxRes.data.metadata?.workspace_files || null;
    }

    // Bridge connection status
    // Accept "connected" or "reconnecting" (WS may be briefly absent)
    // Also treat any existing row as "paired" so bridge tools are available
    const bridgeStatus = bridgeRes.data?.status;
    store.bridgeConnected = !!(bridgeStatus && bridgeStatus !== "not_paired");

    // User rules (persistent preferences). The query asks only for active ones.
    if (rulesRes.data) {
      store.userRules = rulesRes.data.map(r => ({ id: r.id, rule: r.rule, source: r.source || 'user', kind: r.kind || 'preference' }));
    }

    // Goals the person is working towards, with their plans (lib/goals.js).
    try {
      store.goals = await require("./lib/goals").activeGoals(userId, require("./lib/timezone").getUserTimezone(store));
    } catch (e) {
      store.goals = [];
      console.error("[goals] could not load:", e.message);
    }

    // The tables Closedhand keeps for them, by name (lib/table-pages.js).
    try {
      store.tables = await require("./lib/table-pages").tablesKept(supabase, userId);
    } catch (e) {
      store.tables = [];
      console.error("[tables] could not load:", e.message);
    }

    // RAG document count
    if (ragDocsRes?.count != null) {
      store.ragDocumentCount = ragDocsRes.count;
    }

    return store;
  }

  // ============================================================
  // MARK DIRTY — Track what needs saving
  // ============================================================
  markDirty(field) {
    this._dirty.add(field);
  }

  // ============================================================
  // SAVE — Write only changed data back to Supabase
  // ============================================================
  // Saves of one store go in the order they were asked for, each reading the
  // store as it is when its turn comes. Two fired together (a flight's pin
  // recorded, then marked as sent) raced, the older landed last, and the
  // next check sent the pin and boarding pass again.
  save() {
    const run = () => this._saveNow();
    this._saving = (this._saving || Promise.resolve()).then(run, run);
    return this._saving;
  }

  async _saveNow() {
    const promises = [];
    // What needs writing is taken, and cleared, as this save starts: cleared
    // when it finished, what a save queued behind it had marked was wiped,
    // and that save wrote nothing.
    const dirty = new Set(this._dirty);
    this._dirty.clear();

    if (dirty.has("conversations")) {
      // Messages carry the time they arrived, stamped here once on the ones
      // added since the last save (older history without a stamp is left
      // alone rather than given a false one). The thread's updated_at moves
      // only when the messages did: housekeeping, condensing and other
      // rewrites of the same conversation are not activity, and one of them
      // had a thread reading "11m ago" hours after its last message.
      const convo = Array.isArray(this.conversations) ? this.conversations : [];
      const nowIso = new Date().toISOString();
      const tailKey = (list) => list.length + ":" + (list.length ? String(list[list.length - 1].content || "").slice(0, 120) : "");
      const changed = tailKey(convo) !== this._savedTailKey;
      if (changed) {
        const from = Math.max(0, Math.min(convo.length, this._savedCount || 0));
        for (let i = from; i < convo.length; i++) if (convo[i] && typeof convo[i] === "object" && !convo[i].ts) convo[i].ts = nowIso;
      }
      // A copy that is just as it was loaded or last saved is not written:
      // a background pass holds the copy it loaded for minutes, and saving
      // its facts wrote that copy over the conversation, losing what was
      // said meanwhile. Only a copy whose contents are known is skipped.
      const sig = conversationSig(convo);
      if (sig !== this._savedSig) {
        if (this.activeThreadId) {
          const patch = { messages: this.conversations };
          if (changed) patch.updated_at = nowIso;
          promises.push(
            supabase.from("conversation_threads").update(patch).eq("id", this.activeThreadId)
          );
        } else {
          // No thread could be made or found when this was loaded: one is
          // made now, so what was said is kept.
          promises.push(
            supabase.from("conversation_threads").insert({ user_id: this.userId, messages: this.conversations, is_active: true }).select("id").single()
              .then((made) => { if (made?.data?.id) this.activeThreadId = made.data.id; return made; })
          );
        }
      }
      this._savedSig = sig;
      this._savedTailKey = tailKey(convo);
      this._savedCount = convo.length;
    }

    if (dirty.has("facts") || this._factDeletes.size) {
      // Only the notes this copy changed (factSig), and the deletes asked for
      // since the last save, here in the queue: a delete sent on its own
      // raced the save before it.
      const changed = Object.entries(this.facts).filter(([key, note]) => this._factSigs.get(key) !== factSig(note));
      const gone = [...this._factDeletes].filter((key) => !Object.prototype.hasOwnProperty.call(this.facts, key));
      this._factDeletes.clear();
      for (const [key, note] of changed) this._factSigs.set(key, factSig(note));
      // Not written, it is written next time.
      const retry = (keys) => (res) => { if (res?.error) for (const key of keys) this._factSigs.delete(key); return res; };
      if (changed.length) {
        promises.push(
          supabase.from("facts").upsert(
            changed.map(([key, noteData]) => ({
              user_id: this.userId,
              key,
              value: typeof noteData === "object" && noteData !== null && noteData.value !== undefined
                ? JSON.stringify(noteData)
                : String(noteData),
              category: (noteData && typeof noteData === "object" && noteData.category) || null,
              subject: (noteData && typeof noteData === "object" && noteData.subject) || null,
              updated_at: new Date().toISOString(),
            })),
            { onConflict: "user_id,key" }
          ).then(retry(changed.map(([key]) => key)))
        );
      }
      if (gone.length) {
        promises.push(
          supabase.from("facts").delete().eq("user_id", this.userId).in("key", gone)
            .then((res) => { if (res?.error) for (const key of gone) this._factDeletes.add(key); return res; })
        );
      }
    }

    if (dirty.has("pulse")) {
      promises.push(
        supabase.from("pulse_config").upsert(
          {
            user_id: this.userId,
            enabled: this.pulse.enabled,
            interval_minutes: this.pulse.intervalMinutes,
            quiet_hours_start: this.pulse.quietStart,
            quiet_hours_end: this.pulse.quietEnd,
            last_run: this.pulse.lastRun,
            last_notified: this.pulse.lastNotified,
          },
          { onConflict: "user_id" }
        )
      );
    }

    // Only when the location actually changed in this turn, and only that
    // key: writing the whole settings copy loaded at the start of the turn
    // undid whatever the dashboard had changed meanwhile.
    if (dirty.has("location") && JSON.stringify(this.location || null) !== JSON.stringify(this.profile?.settings?.location || null)) {
      promises.push(
        require("./lib/profile-settings").updateSettings(this.userId, { location: this.location }, { store: this })
          .then(() => null, (error) => ({ error }))
      );
    }

    if (dirty.has("attachments")) {
      // For attachments, we upsert individually since they're added one at a time
      // This is handled by saveAttachment() below, so nothing to batch here
    }

    if (promises.length > 0) {
      const results = await Promise.all(promises);
      // A store loaded before its account was deleted, saved after: the
      // database refuses rows of an account that is gone (migrations/106), and
      // that is said once, as what it is, not as a failure per table.
      const { accountGone } = require("./lib/account-gone");
      const gone = results.filter((res) => accountGone(res?.error));
      if (gone.length) console.log(`[UserStore] ${this.userId} was deleted; ${gone.length} of its last changes not saved`);
      for (const res of results) {
        if (res?.error && !gone.includes(res)) {
          console.error("UserStore save error:", res.error.message);
        }
      }
    }
  }

  // ============================================================
  // HELPER METHODS (match existing store usage patterns)
  // ============================================================

  // Save a single note (value may be a plain string or metadata object)
  async saveFact(key, value) {
    this.facts[key] = value;
    this._factSigs.set(key, factSig(value));
    const dbValue = typeof value === "object" && value !== null && value.value !== undefined
      ? JSON.stringify(value)
      : String(value);
    await supabase.from("facts").upsert(
      {
        user_id: this.userId,
        key,
        value: dbValue,
        category: (value && typeof value === "object" && value.category) || null,
        subject: (value && typeof value === "object" && value.subject) || null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,key" }
    );
  }

  // Delete a single note, in the save queue: sent on its own, it went out
  // after a save that still held the note and landed first, and that save
  // wrote the note back.
  async deleteFact(key) {
    delete this.facts[key];
    this._factSigs.delete(key);
    this._factDeletes.add(key);
    return this.save();
  }

  // Save a schedule
  // eventAt: when the thing the reminder is about happens, if it is about a
  // dated event, so the dashboard can show that rather than the reminder's
  // own firing time.
  // `exact`: the moment a one-off is for, to the second (runAt), and for a
  // task that is one step fixed in advance, that step (action).
  async saveSchedule(name, cronExpression, task, chatId, runOnce = null, timezone = null, platform = null, eventAt = null, kind = "reminder", exact = {}) {
    // Remove existing with same name
    await supabase.from("schedules").delete().eq("user_id", this.userId).eq("name", name);
    const { data } = await supabase
      .from("schedules")
      .insert({ user_id: this.userId, name, cron_expression: cronExpression, task, enabled: true, chat_id: chatId, run_once: runOnce, timezone, platform, event_at: eventAt, kind: kind === "task" ? "task" : "reminder", run_at: exact.runAt || null, action: exact.action || null })
      .select()
      .single();

    // Update local copy
    this.schedules = this.schedules.filter((s) => s.name !== name);
    this.schedules.push({ name, cron: cronExpression, task, id: data?.id });
    return data;
  }

  // Delete a schedule
  async deleteSchedule(name) {
    const { data } = await supabase
      .from("schedules")
      .delete()
      .eq("user_id", this.userId)
      .eq("name", name)
      .select();

    this.schedules = this.schedules.filter((s) => s.name !== name);
    return data && data.length > 0;
  }

  // Save an attachment (metadata)
  async saveAttachment(att) {
    const { error } = await supabase.from("attachments").upsert(
      {
        user_id: this.userId,
        attachment_id: att.id,
        file_name: att.fileName,
        description: att.description,
        media_type: att.mediaType,
        storage_path: att.storagePath || `${this.userId}/${att.id}`,
        size_bytes: att.sizeBytes,
        direction: att.direction || "in",
      },
      { onConflict: "user_id,attachment_id" }
    );
    if (error) throw new Error("Could not save the attachment.");
    // Update local copy
    const idx = this.attachments.findIndex((a) => a.id === att.id);
    if (idx >= 0) this.attachments[idx] = att;
    else this.attachments.unshift(att);
  }

  // Save location
  async saveLocation(location) {
    this.location = location;
    this.markDirty("location");
    await this.save();  // Save immediately since location is important
  }

  // Get connection tokens (returns null if not connected)
  getConnection(service) {
    return this.connections[service] || null;
  }

  // Check if a service is connected
  isConnected(service) {
    return !!this.connections[service]?.tokens;
  }

  // Save updated connection tokens (e.g. after OAuth refresh).
  // In-memory copy stays plaintext (bot uses it for API calls); only the
  // persisted copy is encrypted so at-rest exposure via Supabase is neutralised.
  async saveConnectionTokens(service, tokens) {
    if (this.connections[service]) {
      this.connections[service].tokens = tokens;
    }
    await supabase
      .from("connections")
      .update({ tokens: encryptTokens(tokens), updated_at: new Date().toISOString() })
      .eq("user_id", this.userId)
      .eq("service", service);
  }

  // Flag a connection that cannot recover on its own, so sync/API paths stop
  // retrying and logging it every cycle. Two things qualify: a permanently dead
  // refresh token (invalid_grant), and a grant that is missing scopes the reads
  // need, since neither changes without the user acting. A dashboard reconnect
  // writes fresh metadata (without this flag), which clears it.
  async markConnectionReconnectRequired(service, reason = "dead refresh token") {
    const conn = this.connections[service];
    if (!conn || conn.metadata?.reconnect_required) return; // already flagged
    conn.metadata = { ...(conn.metadata || {}), reconnect_required: true, reconnect_reason: reason, reconnect_told: false };
    await supabase
      .from("connections")
      .update({ metadata: conn.metadata })
      .eq("user_id", this.userId)
      .eq("service", service);
    console.log(`[connections] ${service} marked reconnect_required for ${this.userId} (${reason})`);
    // Once per failure, tell the person where they get their updates, so it
    // never dies unnoticed; with no chat app chosen yet, the next sweep
    // tells it once there is one (lib/connection-alert.js start).
    try { await require("./lib/connection-alert").tellOwnerOnce(this.userId, this, service); } catch (_) {}
  }

  // A part of a Google account Google refused for want of access, a box left
  // unticked at its sign-in: kept with the connection (missing_access), said in
  // setup and on the dashboard, and left alone by sync until a sign-in with it.
  async markConnectionMissing(service, part) {
    const conn = this.connections[service];
    const had = conn?.metadata?.missing_access || [];
    if (!conn || had.includes(part)) return;
    conn.metadata = { ...(conn.metadata || {}), missing_access: [...had, part] };
    const { error } = await supabase
      .from("connections")
      .update({ metadata: conn.metadata })
      .eq("user_id", this.userId)
      .eq("service", service);
    if (error) { console.error(`[connections] could not mark ${service} missing ${part}: ${error.message}`); return; }
    console.log(`[connections] ${service} marked missing ${part} for ${this.userId}`);
  }

  // Delete a service connection (e.g. user says "disconnect Shopify")
  async deleteConnection(service) {
    delete this.connections[service];
    await supabase.from("connections").delete()
      .eq("user_id", this.userId).eq("service", service);
  }

  // Get all users with active schedules or pulse enabled (for startup registration)
  static async getActiveUsers() {
    const results = [];

    // Get users with active schedules
    const { data: schedUsers } = await supabase
      .from("schedules")
      .select("user_id, name, cron_expression, task, chat_id, platform, run_once, timezone, kind, created_at, last_run, run_at, action")
      .eq("enabled", true);

    // Get users with pulse enabled
    const { data: pulseUsers } = await supabase
      .from("pulse_config")
      .select("user_id, enabled, interval_minutes, quiet_hours_start, quiet_hours_end, proactive_level, delivery_platforms")
      .eq("enabled", true);

    // Get chat_links for all relevant users to find their Telegram chat IDs
    const userIds = new Set();
    for (const s of schedUsers || []) userIds.add(s.user_id);
    for (const p of pulseUsers || []) userIds.add(p.user_id);

    if (userIds.size === 0) return [];

    // Every platform, not just Telegram. A schedule stores the chat it was
    // created in, and asking only for Telegram links meant a schedule made on
    // WhatsApp either fired into Telegram or, for anyone without Telegram at
    // all, was never registered and silently never ran.
    const { data: chatLinks } = await supabase
      .from("chat_links")
      .select("user_id, platform, platform_user_id")
      .in("user_id", Array.from(userIds));

    const chatIdMap = {};
    const platformOfChat = {};
    for (const link of chatLinks || []) {
      if (link.platform === "telegram") chatIdMap[link.user_id] = link.platform_user_id;
      platformOfChat[`${link.user_id}:${link.platform_user_id}`] = link.platform;
    }

    // Build per-user result
    for (const userId of userIds) {
      const chatId = chatIdMap[userId];
      const userPulse = (pulseUsers || []).find((p) => p.user_id === userId) || null;

      // Skip users with nothing to deliver to and no pulse enabled
      const ownSchedules = (schedUsers || []).filter((s) => s.user_id === userId);
      if (!chatId && !userPulse && ownSchedules.length === 0) continue;

      results.push({
        userId,
        chatId,
        schedules: ownSchedules
          .map((s) => {
            // Deliver where it was asked for. Fall back to Telegram only when
            // the schedule has no chat of its own.
            const target = s.chat_id || chatId;
            return {
              name: s.name,
              cron: s.cron_expression,
              prompt: s.task,
              enabled: true,
              timezone: s.timezone,
              _userId: userId,
              _chatId: target,
              // The chat app it was set up in, stored with the row; older rows
              // are inferred from the chat id, and a chat id that is the user's
              // own id is the web chat.
              _platform: s.platform || platformOfChat[`${userId}:${target}`] || (target === userId ? "web" : null),
              run_once: s.run_once,
              kind: s.kind || "reminder",
              // When it was made and whether it has run, which is how a
              // one-off that came due while Closedhand was off is told.
              created_at: s.created_at,
              last_run: s.last_run,
              // The exact moment a one-off is for, and the step fixed for it.
              run_at: s.run_at || null,
              action: s.action || null,
            };
          })
          .filter((s) => s._chatId),
        pulse: userPulse,
      });
    }

    return results;
  }
}

// ============================================================
// USER LOOKUP — Find user from chat platform message
// ============================================================

async function getUserByPlatform(platform, platformUserId) {
  // Single-tenant: every inbound sender is the one admin. Record this sender as
  // the delivery target for the platform (most-recent wins) so proactive/pulse
  // messages know which chat to push to, then return the admin profile.
  const { getAdminUserId } = require("./lib/admin");
  const adminId = getAdminUserId();

  await supabase.from("chat_links").upsert(
    { user_id: adminId, platform, platform_user_id: platformUserId },
    { onConflict: "user_id,platform" }
  );

  const { data: profile } = await supabase.from("profiles").select("*").eq("id", adminId).single();
  return { id: adminId, ...(profile || {}) };
}

// ============================================================
// FILE STORAGE — Upload/download from Supabase Storage
// ============================================================

async function uploadFile(userId, attachmentId, fileBuffer, mimeType) {
  const storagePath = `${userId}/${attachmentId}`;
  const { error } = await supabase.storage
    .from("attachments")
    .upload(storagePath, fileBuffer, { contentType: mimeType, upsert: true });

  if (error) console.error("Upload error:", error.message);
  return storagePath;
}

async function downloadFile(storagePath) {
  const { data, error } = await supabase.storage
    .from("attachments")
    .download(storagePath);

  if (error) {
    console.error("Download error:", error.message);
    return null;
  }
  return Buffer.from(await data.arrayBuffer());
}

// ============================================================
// AUTO-ENABLE NOTIFICATION PLATFORM
// ============================================================

async function autoEnableNotificationPlatform(userId, platform) {
  try {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("settings")
      .eq("id", userId)
      .single();

    if (error || !profile) return;

    const settings = profile.settings || {};
    const pulseSettings = settings.pulse_settings || {
      enabled: false,
      intervalMinutes: 20,
      proactiveLevel: "medium",
      quietStart: 22,
      quietEnd: 7,
      deliveryPlatforms: [],
      lastRun: null,
      lastNotified: null,
    };

    const platforms = pulseSettings.deliveryPlatforms || [];
    // First-link default only: once the user has any selection (auto or
    // manual), newly linked apps are NOT force-added — proactive messages go
    // only to apps the user chose in settings.
    if (platforms.length > 0) return;

    platforms.push(platform);
    pulseSettings.deliveryPlatforms = platforms;
    // Pulse defaults ON (medium) the moment it first becomes deliverable:
    // web-only signups have nowhere to receive it, so it stays off until the
    // first chat app is linked. The 10-min reconciler picks this up. Quiet
    // hours default 22:00-07:00. User can change or disable in settings.
    if (!pulseSettings.proactiveLevel) pulseSettings.proactiveLevel = "medium";
    settings.pulse_settings = pulseSettings;

    await require("./lib/settings-patch").patchSettings(supabase, userId, { set: { pulse_settings: pulseSettings } });
  } catch (e) {
    console.error(`[autoEnableNotificationPlatform] Error for user ${userId}, platform ${platform}:`, e.message);
  }
}

// ============================================================
// EXPORTS
// ============================================================

module.exports = {
  supabase,
  UserStore,
  getUserByPlatform,
  autoEnableNotificationPlatform,
  uploadFile,
  downloadFile,
};
