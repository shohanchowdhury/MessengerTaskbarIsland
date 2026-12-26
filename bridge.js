// Injected into messenger.com. Also loadable from Node (module.exports) for readRow tests.
(function (root) {
  "use strict";

  function textOf(el) {
    return ((el && el.textContent) || "").replace(/\s+/g, " ").trim();
  }

  function viewOf(el) {
    return el && el.ownerDocument ? el.ownerDocument.defaultView : null;
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const view = viewOf(el);
    if (!view) return false;
    const style = view.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function fontWeightValue(el) {
    const view = viewOf(el);
    if (!view || !el) return 0;
    const style = view.getComputedStyle(el);
    let w = parseInt(style.fontWeight, 10);
    if (Number.isNaN(w)) w = 0;
    const variation = style.fontVariationSettings || "";
    const wghtMatch = variation.match(/(?:^|[\s,])['"]?wght['"]?\s+(\d+)/i);
    if (wghtMatch) {
      const vw = parseInt(wghtMatch[1], 10);
      if (!Number.isNaN(vw)) w = Math.max(w, vw);
    }
    return w;
  }

  function isHeavyText(el) {
    return fontWeightValue(el) >= 550;
  }

  function rowTextHeavy(link) {
    let weight = 0;
    let bold = false;
    if (!link) return { bold: false, weight: 0 };
    for (const span of link.querySelectorAll('span[dir="auto"]')) {
      const w = fontWeightValue(span);
      if (w > weight) weight = w;
      if (isHeavyText(span)) bold = true;
    }
    return { bold: bold, weight: weight };
  }

  function rowAriaUnread(row) {
    for (const part of ariaBlob(row).split("\n")) {
      if (!part || /\bmark as unread\b/i.test(part)) continue;
      if (/\bunread\b/i.test(part)) return true;
    }
    return false;
  }

  function norm(value) {
    return String(value || "").trim().toLowerCase().replace(/\/+$/, "");
  }

  function normalizeContactName(value) {
    return String(value || "").trim().toLowerCase().replace(/[!.\u2026]+$/g, "");
  }

  function contactNamesMatch(a, b) {
    const na = normalizeContactName(a);
    const nb = normalizeContactName(b);
    return na.length >= 2 && na === nb;
  }

  function parseUnreadFromTitle(title) {
    const match = String(title || "").match(/\((\d+)\+?\)/);
    return match ? parseInt(match[1], 10) : 0;
  }

  function eachDocument(doc, visit) {
    const docs = [doc];
    const frames = doc.querySelectorAll("iframe");
    for (const frame of frames) {
      try {
        if (frame.contentDocument) docs.push(frame.contentDocument);
      } catch (err) {
        // Cross-origin frame.
      }
    }
    for (const item of docs) visit(item);
  }

  function findChatList(doc) {
    let found = null;
    eachDocument(doc, (item) => {
      if (found) return;
      const grids = item.querySelectorAll('[role="grid"]');
      for (const grid of grids) {
        if (grid.querySelector('a[href*="/t/"]')) {
          found = grid;
          return;
        }
      }
    });
    return found;
  }

  function ariaBlob(row) {
    const parts = [];
    const own = row.getAttribute("aria-label");
    if (own) parts.push(own);
    row.querySelectorAll("[aria-label]").forEach((el) => {
      const value = el.getAttribute("aria-label");
      if (value) parts.push(value);
    });
    return parts.join("\n");
  }

  function badgeCount(row) {
    const spans = row.querySelectorAll("span");
    for (const span of spans) {
      if (span.childElementCount > 0) continue;
      if (span.getAttribute("dir") === "auto") continue;
      const text = textOf(span);
      if (/^\d{1,3}\+?$/.test(text)) return text;
    }
    return "";
  }

  function hasUnreadBadge(row) {
    return badgeCount(row) !== "";
  }

  function isWeakInboxPreview(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    if (!t) return true;
    if (/^[\s.·•…\-–—:]+$/.test(t)) return true;
    return false;
  }

  function stableInboxSender(previous, incoming) {
    const prev = String(previous || "").trim();
    const next = String(incoming || "").trim();
    if (!prev) return next;
    if (!next) return prev;
    const left = prev.toLowerCase();
    const right = next.toLowerCase();
    if (left === right) return next;
    if (right.startsWith(left + " ") || left.startsWith(right + " ")) return prev;
    return next;
  }

  function sentBody(preview) {
    const text = String(preview || "").trim();
    const match = text.match(/^(.*?)(sent\b.*)$/i);
    if (!match) return null;
    return { name: match[1].trim(), body: match[2].trim().toLowerCase() };
  }

  function colonNotice(preview) {
    const text = String(preview || "").trim();
    const colon = text.match(/^([^:]{1,48}):\s+(\S.*)$/);
    if (!colon) return null;
    return { name: colon[1].trim(), rest: colon[2].trim().toLowerCase() };
  }

  function samePersonLabel(a, b) {
    const left = String(a || "").trim();
    const right = String(b || "").trim();
    if (!left || !right) return false;
    return stableInboxSender(left, right) === left && stableInboxSender(right, left) === right;
  }

  function stableInboxPreview(previous, incoming) {
    const prev = String(previous || "").trim();
    const next = String(incoming || "").trim();
    if (!prev) return next;
    if (!next || isWeakInboxPreview(next)) return prev;
    if (prev.toLowerCase() === next.toLowerCase()) return prev;
    const a = sentBody(prev);
    const b = sentBody(next);
    if (a && b && a.body === b.body && ((!a.name && !b.name) || (a.name && b.name && samePersonLabel(a.name, b.name)))) return prev;
    const ac = colonNotice(prev);
    const bc = colonNotice(next);
    if (ac && bc && ac.rest === bc.rest && samePersonLabel(ac.name, bc.name)) return prev;
    return next;
  }

  function rowIdentityChanged(prev, row) {
    if (!prev) return true;
    return (prev.preview || "") !== (row.preview || "")
      || Boolean(prev.unread) !== Boolean(row.unread)
      || (prev.time || "") !== (row.time || "")
      || (prev.badge || "") !== (row.badge || "")
      || Boolean(prev.muted) !== Boolean(row.muted)
      || (prev.lastFrom || "them") !== (row.lastFrom || "them");
  }

  function sameInboxList(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (norm(a[i].thread) !== norm(b[i].thread)) return false;
      if ((a[i].sender || "") !== (b[i].sender || "")) return false;
      if ((a[i].preview || "") !== (b[i].preview || "")) return false;
      if (Boolean(a[i].unread) !== Boolean(b[i].unread)) return false;
      if ((a[i].time || "") !== (b[i].time || "")) return false;
      if ((a[i].badge || "") !== (b[i].badge || "")) return false;
      if (Boolean(a[i].muted) !== Boolean(b[i].muted)) return false;
      if ((a[i].lastFrom || "them") !== (b[i].lastFrom || "them")) return false;
    }
    return true;
  }

  // post: "now" a message changed, "settle" the first paint is still hydrating, "skip" nothing to draw.
  function settleInbox(previous, incoming, memory, signedIn) {
    const prev = Array.isArray(previous) ? previous : [];
    const mem = memory || {};
    const byThread = new Map();
    for (const row of prev) {
      const key = norm(row.thread);
      if (key) byThread.set(key, row);
    }
    const stabilized = [];
    const seen = new Set();
    for (const row of incoming || []) {
      if (!row || !row.thread) continue;
      const key = norm(row.thread);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const old = byThread.get(key);
      let next = row;
      if (old) {
        const sender = stableInboxSender(old.sender, row.sender);
        const preview = stableInboxPreview(old.preview, row.preview);
        if (sender !== row.sender || preview !== row.preview)
          next = Object.assign({}, row, { sender: sender, preview: preview });
      }
      stabilized.push(next);
      if (stabilized.length >= 16) break;
    }

    if (stabilized.length === 0) {
      if (signedIn === false) return { list: [], post: prev.length ? "now" : "skip" };
      return { list: prev, post: "skip" };
    }

    let meaningful = false;
    for (const row of stabilized) {
      if (rowIdentityChanged(byThread.get(norm(row.thread)), row)) {
        meaningful = true;
        break;
      }
    }

    const full = prev.length > 0 && stabilized.length >= prev.length;
    if (prev.length && stabilized.length < prev.length && !meaningful) {
      const key = stabilized.map((row) => norm(row.thread)).join("|");
      if (mem.shrinkKey !== key) {
        mem.shrinkKey = key;
        return { list: prev, post: "skip" };
      }
      mem.shrinkKey = "";
      return { list: stabilized, post: sameInboxList(prev, stabilized) ? "skip" : "settle" };
    }
    if (full) mem.shrinkKey = "";

    let list = stabilized;
    if (!full && prev.length && meaningful) {
      const top = [];
      const placed = new Set();
      for (const row of stabilized) {
        const key = norm(row.thread);
        if (!rowIdentityChanged(byThread.get(key), row)) continue;
        top.push(row);
        placed.add(key);
      }
      const rest = [];
      for (const row of prev) {
        const key = norm(row.thread);
        if (placed.has(key)) continue;
        const updated = stabilized.find((item) => norm(item.thread) === key);
        rest.push(updated || row);
        placed.add(key);
      }
      for (const row of stabilized) {
        const key = norm(row.thread);
        if (placed.has(key)) continue;
        rest.push(row);
        placed.add(key);
      }
      list = top.concat(rest).slice(0, 16);
    }

    if (!prev.length) return { list: list, post: "settle" };
    if (sameInboxList(prev, list)) return { list: prev, post: "skip" };
    return { list: list, post: meaningful ? "now" : "settle" };
  }

  function readRow(row) {
    const link = row.querySelector('a[href*="/e2ee/t/"], a[href*="/t/"]');
    if (!link) {
      return {
        sender: "",
        preview: "",
        thread: "",
        time: "",
        badgeCount: "",
        ariaUnread: false,
        badge: false,
        bold: false,
        markAsRead: false,
        unread: false,
        muted: false,
        lastFrom: "them",
        weight: 0,
        signals: {
          bold: false,
          weight: 0,
          markAsRead: false,
          badge: false,
          ariaUnread: false
        }
      };
    }

    const more = row.querySelector('[aria-label^="More options for "]');
    const moreName = more
      ? (more.getAttribute("aria-label") || "").replace(/^More options for /, "").trim()
      : "";
    const times = new Set(Array.from(row.querySelectorAll("abbr")).map(textOf));
    let spans = Array.from(link.querySelectorAll('span[dir="auto"]'))
      .filter((el) => !el.querySelector('span[dir="auto"]'))
      .map(textOf)
      .filter(Boolean);
    if (spans.length === 0) {
      spans = Array.from(link.querySelectorAll("span, h3, h2"))
        .filter((el) => !el.querySelector("span, h3, h2"))
        .map(textOf)
        .filter(Boolean);
    }

    const unique = [];
    for (const value of spans) {
      if (unique[unique.length - 1] !== value && !times.has(value)) unique.push(value);
    }

    let sender = unique[0] || moreName || "";
    let preview = pickInboxPreview(unique, sender);
    const resolved = resolveInboxPreview(row, link, sender, preview, unique, moreName);
    sender = resolved.sender;
    preview = resolved.preview;

    const ariaUnread = rowAriaUnread(row);
    const badge = hasUnreadBadge(row);
    const heavy = rowTextHeavy(link);
    const bold = heavy.bold;
    const weight = heavy.weight;
    const markAsRead = !!row.querySelector('[aria-label*="Mark as read" i]');
    const ownLast = /^\s*You(:|\s+sent\b)/i.test(preview);
    const reactionOnYours = /\breacted to your message\b/i.test(preview);
    const hardUnread = markAsRead || badge || ariaUnread;
    const softUnread = bold && !ownLast && !reactionOnYours;
    const unread = hardUnread || softUnread;
    const muted = rowMuted(row);
    let time = "";
    for (const value of times) {
      if (value && isTimeLike(value)) { time = value; break; }
    }
    if (!time) {
      for (const value of spans) {
        if (isTimeLike(value)) { time = value; break; }
      }
    }
    return {
      sender: sender,
      preview: preview,
      thread: link.getAttribute("href") || "",
      time: time,
      badgeCount: badgeCount(row),
      ariaUnread: ariaUnread,
      badge: badge,
      bold: bold,
      markAsRead: markAsRead,
      unread: unread,
      muted: muted,
      lastFrom: ownLast ? "me" : "them",
      weight: weight,
      signals: {
        bold: bold,
        weight: weight,
        markAsRead: markAsRead,
        badge: badge,
        ariaUnread: ariaUnread
      }
    };
  }

  function isMuteLabel(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 64) return false;
    if (/^(muted|unmute)$/i.test(t)) return true;
    if (/^notifications?\s+(are\s+)?(off|silenced|muted)$/i.test(t)) return true;
    if (/^conversation\s+muted$/i.test(t)) return true;
    return false;
  }

  function rowMuted(row) {
    if (!row || !row.querySelectorAll) return false;
    const nodes = row.querySelectorAll("[aria-label], [title], [alt], svg, img, [role='img'], span");
    for (const el of nodes) {
      const bits = [accessibleName(el)];
      if (el.getAttribute) bits.push(el.getAttribute("alt") || "");
      const title = el.querySelector && el.querySelector("title");
      if (title) bits.push(textOf(title));
      if (el.tagName === "SPAN" && el.childElementCount === 0) bits.push(textOf(el));
      if (bits.some((bit) => isMuteLabel(bit))) return true;
    }
    return false;
  }

  function isTimeLike(value) {
    const t = String(value || "").trim();
    if (!t || /^you$/i.test(t)) return false;
    if (/^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+\d{1,2}:\d{2}\s*(am|pm)?$/i.test(t)) return true;
    return /^(\d{1,2}:\d{2}\s?(AM|PM)?|\d+[smhdw]|Now|Yesterday|\d+ \w+ ago)$/i.test(t);
  }

  function splitTimeBySenderLine(value) {
    const s = String(value || "").replace(/\s+/g, " ").trim();
    const match = s.match(/^(.+?)\s+by\s+(.+?):\s*(.*)$/i);
    if (!match) return null;
    const lead = match[1].trim();
    if (!isTimeLike(lead)) return null;
    return { time: lead, sender: match[2].trim(), text: match[3].trim() };
  }

  function stripTimeBySender(value) {
    const split = splitTimeBySenderLine(value);
    if (!split) {
      return { text: String(value || "").replace(/\s+/g, " ").trim(), time: "", sender: "" };
    }
    return { text: split.text, time: split.time, sender: split.sender };
  }

  function splitColonSender(value) {
    const s = String(value || "").trim();
    if (/\b(message sent|enter message)\b/i.test(s)) return null;
    const idx = s.indexOf(":");
    if (idx <= 0) return null;
    const contact = s.slice(0, idx).trim();
    const body = s.slice(idx + 1).trim();
    if (!contact || !body || isTimeLike(body)) return null;
    if (isWeakInboxPreview(body)) return null;
    if (contact.length > 48) return null;
    return { contact: contact, body: body };
  }

  function previewFromInboxAria(link, row) {
    const labels = [];
    if (link) {
      const label = (link.getAttribute("aria-label") || "").trim();
      if (label) labels.push(label);
    }
    const rowLabel = (row.getAttribute("aria-label") || "").trim();
    if (rowLabel) labels.push(rowLabel);
    for (const label of labels) {
      let m = label.match(/^you\s+sent\s+(.+?)(?:\s+at\b|\s*$)/i);
      if (m) {
        const text = m[1].trim();
        if (!isWeakInboxPreview(text)) return { preview: "You: " + text, own: true };
      }
      m = label.match(/^(.+?)\s+sent\s+(.+?)(?:\s+at\b|\s*$)/i);
      if (m) {
        const text = m[2].trim();
        if (!isWeakInboxPreview(text)) return { preview: text, own: false, contact: m[1].trim() };
      }
      const colon = splitColonSender(label);
      if (colon) return { preview: colon.body, own: false, contact: colon.contact };
    }
    return null;
  }

  function followingInboxText(unique, start, chatName) {
    for (let i = start; i < unique.length; i++) {
      const candidate = unique[i];
      if (!candidate) continue;
      if (chatName && (candidate === chatName || contactNamesMatch(candidate, chatName))) continue;
      if (/^you$/i.test(candidate)) continue;
      if (/^\d{1,3}\+?$/.test(candidate)) continue;
      if (isMuteLabel(candidate) || isTimeLike(candidate) || isWeakInboxPreview(candidate)) continue;
      return candidate;
    }
    return "";
  }

  function pickInboxPreview(unique, chatName) {
    for (let i = 1; i < unique.length; i++) {
      const candidate = unique[i];
      if (!candidate) continue;
      if (chatName && (candidate === chatName || contactNamesMatch(candidate, chatName))) continue;
      if (/^\d{1,3}\+?$/.test(candidate)) continue;
      if (isMuteLabel(candidate) || isTimeLike(candidate) || isWeakInboxPreview(candidate)) continue;
      if (/^you$/i.test(candidate)) {
        const body = followingInboxText(unique, i + 1, chatName);
        if (!body) continue;
        return /^you:\s*/i.test(body) ? body : "You: " + body;
      }
      return candidate;
    }
    return "";
  }

  function resolveInboxPreview(row, link, senderIn, previewIn, unique, moreName) {
    let sender = senderIn;
    let preview = previewIn;
    if (preview && (/^you$/i.test(preview) || (sender && contactNamesMatch(preview, sender)))) preview = "";
    const lead = splitColonSender(sender);
    if (lead) {
      sender = lead.contact;
      if (!preview || isWeakInboxPreview(preview)) preview = lead.body;
    }
    if (!preview || isWeakInboxPreview(preview)) preview = pickInboxPreview(unique, sender);
    if (!preview || isWeakInboxPreview(preview)) {
      const aria = previewFromInboxAria(link, row);
      if (aria) {
        preview = aria.preview;
        if (aria.contact && (!sender || sender === moreName)) sender = aria.contact;
      }
    }
    if ((!preview || isWeakInboxPreview(preview)) && (hasAttachmentImage(link) || hasAttachmentImage(row))) {
      preview = IMAGE_PLACEHOLDER;
    }
    if (isWeakInboxPreview(preview)) preview = "";
    if (isRichCallShell(preview)) preview = /^\s*you\b/i.test(preview) ? "You: Call" : "Call";
    return { sender: sender || moreName || "", preview: preview };
  }

  function contactFromColon(value) {
    const split = splitColonSender(value);
    return split ? split.contact : String(value || "").trim();
  }

  function normalizeBubbleFields(sender, text, time) {
    let s = String(sender || "").trim();
    let t = String(text || "").trim();
    let tm = String(time || "").trim();
    const fromSender = splitColonSender(s);
    if (fromSender) {
      s = fromSender.contact;
      if (isTimeLike(t) || !t) {
        if (isTimeLike(t) && !tm) tm = t;
        t = fromSender.body;
      }
    } else if (isTimeLike(t) && !tm) {
      tm = t;
      t = "";
    }
    if (/^you$/i.test(tm)) tm = "";
    return { sender: s, text: t, time: tm };
  }

  function messageFromLabel(label) {
    const match = String(label || "").match(/^(You|.+?)\s+sent\s+(.+?)(?:\s+at\s+(.+))?$/i);
    if (!match) return null;
    const sender = /^you$/i.test(match[1]) ? "You" : match[1].trim();
    const text = match[2].trim();
    if (!text) return null;
    return { sender: sender, text: text, isMe: /^you$/i.test(sender), time: (match[3] || "").trim() };
  }

  function bodyFromAccessibleNames(root, article) {
    const seen = new Set();
    const labels = [];
    const add = (list) => {
      for (const label of list) {
        const key = String(label || "").trim();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        labels.push(key);
      }
    };
    add(ariaLabels(root));
    add(ariaLabels(article));
    for (const label of labels) {
      const parsed = parseSentLabel(label);
      if (parsed && parsed.body && !isTimeLike(parsed.body)) {
        return {
          text: parsed.body,
          quote: parsed.quote || "",
          sender: parsed.mine ? "You" : parsed.name,
          isMe: parsed.mine,
          time: parsed.time || ""
        };
      }
      const legacy = messageFromLabel(label);
      if (legacy && legacy.text && !isTimeLike(legacy.text)) return legacy;
    }
    return null;
  }

  function senderNear(el) {
    let node = el;
    for (let depth = 0; depth < 6 && node; depth++) {
      let sib = node.previousElementSibling;
      while (sib) {
        if (/^H[1-6]$/.test(sib.tagName)) return textOf(sib);
        const nested = sib.querySelector("h1, h2, h3, h4, h5, h6");
        if (nested) return textOf(nested);
        sib = sib.previousElementSibling;
      }
      node = node.parentElement;
    }
    return "";
  }

  function messageFromRow(row) {
    const labels = [];
    const own = row.getAttribute("aria-label");
    if (own) labels.push(own);
    row.querySelectorAll("[aria-label]").forEach((el) => {
      const value = el.getAttribute("aria-label");
      if (value) labels.push(value);
    });

    let sender = "";
    let text = "";
    let time = "";
    for (const label of labels) {
      const parsed = messageFromLabel(label);
      if (!parsed) continue;
      sender = parsed.sender;
      text = parsed.text;
      time = parsed.time;
      break;
    }

    if (!text) {
      const heading = row.querySelector("h1, h2, h3, h4, h5, h6");
      if (heading) sender = textOf(heading);
      const times = new Set(Array.from(row.querySelectorAll("abbr")).map(textOf).filter(Boolean));
      const bits = Array.from(row.querySelectorAll('[dir="auto"]')).map(textOf).filter(Boolean);
      const body = bits.filter((bit) => bit !== sender && !times.has(bit) && !isTimeLike(bit) && bit !== "Aa");
      text = body[body.length - 1] || "";
      time = Array.from(times)[0] || bits.find(isTimeLike) || "";
    }

    if (!text) return null;
    const isMe = /^you$/i.test(sender);
    return { sender: sender || (isMe ? "You" : ""), text: text, isMe: isMe, time: time };
  }

  function peelMessage(value, senderName) {
    let text = String(value || "").replace(/\s+/g, " ").trim();
    const mine = /\bmessage sent by you\b/i.test(text);
    const names = ["you"];
    if (senderName && !/^you$/i.test(senderName)) names.push(senderName);
    for (const name of names) {
      const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      text = text.replace(new RegExp("\\benter\\s+message sent by\\s+" + escaped + "\\b", "ig"), " ");
      text = text.replace(new RegExp("\\bmessage sent by\\s+" + escaped + "\\b", "ig"), " ");
    }
    text = text
      .replace(/\benter to react\b/ig, " ")
      .replace(/\bpress enter to react\b/ig, " ")
      .replace(/\bdouble tap and hold to react\b/ig, " ")
      .replace(/^\s*you sent\s+/i, "")
      .replace(/^\s*enter\s*$/i, "")
      .replace(/^\s*enter\s+/i, "")
      .replace(/\s+enter\s*$/i, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (/^(enter\s+)?message sent by\b/i.test(text)) text = "";
    const meta = stripTimeBySender(text);
    text = meta.text;
    return { text: text, mine: mine };
  }

  function isHiddenBodyEl(el) {
    if (!el) return true;
    if (el.getAttribute("aria-hidden") === "true") return true;
    return !textOf(el);
  }

  function isEmojiAlt(alt) {
    const value = String(alt || "").trim();
    if (!value) return false;
    if (/profile|photo|gif|sticker|avatar|video|voice|audio|mic|picture|image|attachment/i.test(value)) return false;
    try {
      if (/\p{Extended_Pictographic}/u.test(value)) return true;
    } catch (_) {}
    if (value.length > 64) return false;
    if (value.length >= 2 && value.length <= 40 && !/[.!?]/.test(value)) {
      if (/\b(face|heart|hands?|thumbs?|emoji|symbol|skin tone)\b/i.test(value)) return true;
    }
    return value.length <= 4 && !/^[a-z][a-z\s-]*$/i.test(value);
  }

  function isAttachmentAlt(alt) {
    const value = String(alt || "").trim();
    if (!value || /^your profile$/i.test(value)) return false;
    if (isCallLog(value) || isRichCallShell(value) || isCallAction(value)) return false;
    return /\b(photo|photos|gif|gifs|sticker|stickers|picture|pictures|image|images|attachment|attachments|video|voice|audio|open photo)\b/i.test(value);
  }

  function hasAttachmentImage(root) {
    return Array.from(root.querySelectorAll("img")).some((img) => isAttachmentAlt(img.getAttribute("alt")));
  }

  const IMAGE_PLACEHOLDER = "*image*";
  const imageSnapCache = new Map();
  let reuseImageSnaps = false;

  function isChromeButton(btn) {
    const label = (btn.getAttribute("aria-label") || "").trim();
    if (/^(react|reply|forward|more|unsend|remove|copy|pin|report)\b/i.test(label)) return true;
    return /\breacted\b/i.test(label);
  }

  function collectBodyLines(root, senderName) {
    const bodies = Array.from(root.querySelectorAll('[dir="auto"]')).filter((el) =>
      !el.closest("h1, h2, h3, h4, h5, h6") &&
      !el.querySelector('[dir="auto"]') &&
      !isHiddenBodyEl(el));
    const lines = [];
    const seen = new Set();
    bodies.forEach((el) => {
      const raw = textOf(el);
      const parsed = parseSentLabel(raw);
      let line = parsed && parsed.body ? parsed.body : peelMessage(raw, senderName).text;
      if (!line || seen.has(line) || isTimeLike(line)) return;
      seen.add(line);
      lines.push(line);
    });
    return lines;
  }

  function hasRenderableMediaImage(root) {
    return hasAttachmentImage(root);
  }

  function httpsFromSrcset(srcset) {
    let best = "";
    let bestW = 1e9;
    String(srcset || "").split(",").forEach((part) => {
      const bits = part.trim().split(/\s+/);
      const url = bits[0] || "";
      if (!url.startsWith("https://") || url.length > 8000) return;
      const width = /(\d+)w/.test(bits[1] || "") ? Number(RegExp.$1) : 1e9;
      if (width < bestW) {
        bestW = width;
        best = url;
      }
    });
    return best;
  }

  function thumbFromLoadedImage(img) {
    const width = img.naturalWidth || 0;
    const height = img.naturalHeight || 0;
    if (width < 8 || height < 8) return "";
    try {
      const maxEdge = 160;
      const scale = Math.min(1, maxEdge / Math.max(width, height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", 0.7);
      if (!url.startsWith("data:image/jpeg;base64,") || url.length > 120000) return "";
      return url;
    } catch (_) {
      return "";
    }
  }

  function elementIsPhoto(el) {
    let node = el;
    for (let depth = 0; depth < 8 && node; depth++) {
      const alt = String(node.getAttribute ? (node.getAttribute("alt") || "") : "").trim();
      const label = String(node.getAttribute ? (node.getAttribute("aria-label") || "") : "").trim();
      if (isAttachmentAlt(alt) || isAttachmentAlt(label)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function httpsOfImage(img) {
    const fromSet = httpsFromSrcset(img.getAttribute("srcset"));
    const attr = String(img.getAttribute("src") || img.getAttribute("data-src") || "").trim();
    const current = String(img.currentSrc || "").trim();
    const prop = String(img.src || "").trim();
    for (const src of [fromSet, current, attr, prop]) {
      if (!src || !src.startsWith("https://") || src.length > 8000) continue;
      if (/messenger\.com|facebook\.com/i.test(src) && !/scontent|fbcdn/i.test(src)) continue;
      return src;
    }
    return "";
  }

  function backgroundImageUrl(root) {
    for (const el of root.querySelectorAll("[style]")) {
      const style = el.getAttribute("style") || "";
      const match = style.match(/url\((['"]?)(https:\/\/[^'")]+)\1\)/i);
      if (!match || match[2].length > 8000) continue;
      const holdsPhoto = elementIsPhoto(el) || Array.from(el.querySelectorAll("img")).some((img) => {
        const alt = (img.getAttribute("alt") || "").trim();
        return isAttachmentAlt(alt);
      });
      if (holdsPhoto) return match[2];
    }
    return "";
  }

  function attachmentImageUrl(root) {
    if (!root) return "";
    const imgs = Array.from(root.querySelectorAll("img")).filter((img) => {
      const alt = (img.getAttribute("alt") || "").trim();
      if (/^your profile$/i.test(alt) || isEmojiAlt(alt)) return false;
      return elementIsPhoto(img);
    });
    for (const img of imgs) {
      const url = httpsOfImage(img);
      if (url && imageSnapCache.has(url)) return imageSnapCache.get(url);
      if (reuseImageSnaps && url) return url;
      const snap = thumbFromLoadedImage(img);
      if (snap) {
        if (url) imageSnapCache.set(url, snap);
        return snap;
      }
      if (url) return url;
    }
    return backgroundImageUrl(root);
  }

  function isReactionContextLabel(label) {
    const text = String(label || "").trim();
    if (!text) return false;
    if (/^(react|press enter to react)\b/i.test(text) && !/\breacted\b/i.test(text) && !/\d+\s+reactions?\b/i.test(text)) {
      return false;
    }
    return /\b(react|reaction|reacted)\b/i.test(text);
  }

  function isReactionChipImage(img, messageRoot, bodyText) {
    const alt = (img.getAttribute("alt") || "").trim();
    if (!isEmojiAlt(alt)) return false;
    if (!messageRoot || !messageRoot.contains(img)) return false;
    let node = img;
    for (let depth = 0; depth < 6 && node; depth++) {
      const near = (node.getAttribute("aria-label") || "").trim();
      if (isReactionContextLabel(near)) return true;
      node = node.parentElement;
    }
    return false;
  }

  function appendEmojiImages(root, text) {
    const body = collectBodyLines(root, "").join(" ");
    const emojis = [];
    root.querySelectorAll("img").forEach((img) => {
      const alt = (img.getAttribute("alt") || "").trim();
      if (!isEmojiAlt(alt) || isReactionChipImage(img, root, body)) return;
      if (text && (text === alt || text.includes(alt))) return;
      emojis.push(alt);
    });
    if (!emojis.length) return text;
    if (!text) return emojis.join(" ");
    return (text + " " + emojis.join(" ")).replace(/\s+/g, " ").trim();
  }

  function messageText(root, senderName) {
    const lines = collectBodyLines(root, senderName);
    if (lines.length) return lines[lines.length - 1];
    return "";
  }

  function richMessageText(root, senderName) {
    let text = messageText(root, senderName);
    text = appendEmojiImages(root, text);
    if (!text && hasRenderableMediaImage(root)) return IMAGE_PLACEHOLDER;
    return text;
  }

  function messageRoots(article, senderName) {
    const root = pickMessageRoot(article, senderName);
    return root ? [root] : [];
  }

  function listMessageButtons(article, senderName) {
    const candidates = [];
    article.querySelectorAll('[role="button"]').forEach((btn) => {
      if (isChromeButton(btn)) return;
      const innerButtons = Array.from(btn.querySelectorAll('[role="button"]')).filter((child) => !isChromeButton(child));
      const outerLines = collectBodyLines(btn, senderName);
      const duplicateChild = innerButtons.some((child) => {
        const childLines = collectBodyLines(child, senderName);
        return childLines.length && childLines.join("\n") === outerLines.join("\n");
      });
      if (duplicateChild) return;
      candidates.push(btn);
    });
    return candidates.filter((btn) => !candidates.some((inner) => inner !== btn && btn.contains(inner)));
  }

  function pickMessageRoot(article, senderName) {
    let best = null;
    let bestScore = -1;
    article.querySelectorAll('[role="button"]').forEach((btn) => {
      if (isChromeButton(btn) || buttonCallText(btn, senderName)) return;
      const innerButtons = Array.from(btn.querySelectorAll('[role="button"]')).filter((child) => !isChromeButton(child));
      const outerLines = collectBodyLines(btn, senderName);
      const duplicateChild = innerButtons.some((child) => {
        const childLines = collectBodyLines(child, senderName);
        return childLines.length && childLines.join("\n") === outerLines.join("\n");
      });
      if (duplicateChild) return;
      const media = hasRenderableMediaImage(btn) ? 1 : 0;
      const lines = outerLines.length ? outerLines : (media ? [IMAGE_PLACEHOLDER] : []);
      const score = lines.length * 1000 + lines.join("").length + media;
      if (score > bestScore) {
        bestScore = score;
        best = btn;
      }
    });
    if (best) return best;
    if (collectBodyLines(article, senderName).length || hasRenderableMediaImage(article)
        || ariaLabels(article).some((label) => parseSentLabel(label))) {
      return article;
    }
    return null;
  }

  function isSendingStatus(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    return /^sending(\.\.\.|…)?$/i.test(t);
  }

  function isAttachmentPlaceholder(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    return /^(you:\s*)?(you sent\s+)?an attachment\.?$/i.test(t);
  }

  function isNoiseLine(line) {
    const t = String(line || "").replace(/\s+/g, " ").trim();
    if (!t) return true;
    if (/^(to this|reply|forward)$/i.test(t)) return true;
    if (/^enter$/i.test(t)) return true;
    if (isSendingStatus(t) || /^sent$/i.test(t)) return true;
    if (isAttachmentPlaceholder(t)) return true;
    return false;
  }

  function chatIsSending(doc) {
    let sending = false;
    eachDocument(doc, (item) => {
      if (sending || !item || !item.querySelectorAll) return;
      item.querySelectorAll('[role="log"] span, [role="log"] div, [role="log"] abbr').forEach((el) => {
        if (sending) return;
        if (el.querySelector && el.querySelector("span, div")) return;
        if (isSendingStatus(textOf(el))) sending = true;
      });
    });
    return sending;
  }

  function isCallAction(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    return /^(?:you\s+)?(?:called\s+back|call\s+(?:again|back)|callback)\.?$/i.test(t);
  }

  function isRichCallShell(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    return /rich\s+(?:notification\s+)?content(?:\s+attachment)?(?:\s+attached)?/i.test(t)
      || /content\s+attachment(?:\s+attached)?/i.test(t);
  }

  function isCallLog(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 80 || isCallAction(t)) return false;
    if (/\b(voice|video|audio|missed)\s+calls?\b/i.test(t)) return true;
    if (/\bcalls?\s+(ended|declined|cancelled|canceled|missed)\b/i.test(t)) return true;
    if (/\b(started|missed|declined|cancelled|canceled)\s+(a\s+)?(voice|video|audio\s+)?calls?\b/i.test(t)) return true;
    if (/^(you\s+)?called\b/i.test(t) || /\bcalled you\b/i.test(t)) return true;
    return false;
  }

  function fixTimeAsText(split) {
    const text = split.text || "";
    const quote = split.quote || "";
    if (text && isTimeLike(text) && quote) return { text: quote, quote: "" };
    return split;
  }

  function splitQuoteAndText(lines) {
    const filtered = lines.filter((line) => !isNoiseLine(line) && !isTimeLike(line) && !isCallAction(line));
    const call = filtered.find(isCallLog);
    if (call && filtered.every((line) => isCallLog(line) || line === call))
      return { text: call, quote: "" };
    if (filtered.length >= 2) {
      const text = filtered[filtered.length - 1];
      const quote = filtered.slice(0, -1).join(" ").trim();
      if (!quote || quote === text) return fixTimeAsText({ text: text, quote: "" });
      return fixTimeAsText({ text: text, quote: quote });
    }
    const only = filtered[0] || "";
    if (isTimeLike(only)) return { text: "", quote: "" };
    return { text: only, quote: "" };
  }

  function buttonCallText(btn, senderName) {
    if (!btn) return "";
    const lines = collectBodyLines(btn, senderName).filter((line) => !isTimeLike(line) && !isNoiseLine(line) && !isCallAction(line));
    const call = lines.find(isCallLog);
    if (call) return call;
    const label = (btn.getAttribute && btn.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    return isCallLog(label) ? label : "";
  }

  function placedOnMySide(el) {
    let node = el;
    for (let depth = 0; node && depth < 10; depth++) {
      const raw = (node.getAttribute && node.getAttribute("style")) || "";
      if (/justify-content\s*:\s*flex-end|align-items\s*:\s*flex-end|align-self\s*:\s*flex-end|margin-left\s*:\s*auto/i.test(raw))
        return true;
      if (/justify-content\s*:\s*flex-start|align-items\s*:\s*flex-start|align-self\s*:\s*flex-start|margin-right\s*:\s*auto/i.test(raw))
        return false;
      try {
        const view = node.ownerDocument && node.ownerDocument.defaultView;
        const style = view && view.getComputedStyle && view.getComputedStyle(node);
        if (style) {
          const justify = style.justifyContent || "";
          const align = style.alignItems || style.alignSelf || "";
          if (justify === "flex-end" || align === "flex-end" || style.marginLeft === "auto") return true;
          if (justify === "flex-start" || align === "flex-start" || style.marginRight === "auto") return false;
        }
      } catch (err) { /* layout not available */ }
      node = node.parentElement;
    }
    return null;
  }

  function isCallStatus(value) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 40 || isCallAction(t) || isRichCallShell(t)) return false;
    if (isTimeLike(t)) return true;
    return /^(no answer|not answered|cancelled|canceled|declined|ended|missed|outgoing|incoming|busy|unavailable|ringing)$/i.test(t);
  }

  function richCardRoot(root) {
    if (!root || !root.querySelectorAll) return null;
    if (root.getAttribute && isRichCallShell(root.getAttribute("aria-label"))) return root;
    const labeled = root.querySelectorAll("[aria-label]");
    for (const el of labeled) {
      if (isRichCallShell(el.getAttribute("aria-label"))) return el;
    }
    return null;
  }

  function cardLines(card) {
    const lines = [];
    const seen = new Set();
    const add = (value) => {
      const text = String(value || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 80 || seen.has(text)) return;
      if (isRichCallShell(text) || isCallAction(text) || isNoiseLine(text)) return;
      seen.add(text);
      lines.push(text);
    };
    card.querySelectorAll("span, div, a, p, h1, h2, h3, h4, strong, img").forEach((el) => {
      if (el.tagName !== "IMG" && el.querySelector("span, div, a, p, h1, h2, h3, h4, strong")) return;
      add(textOf(el));
      if (el.getAttribute) {
        add(el.getAttribute("aria-label"));
        add(el.getAttribute("alt"));
        add(el.getAttribute("title"));
      }
    });
    return lines;
  }

  function isCardChrome(value, senderName) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    if (!t) return true;
    if (isRichCallShell(t) || isCallAction(t) || isNoiseLine(t)) return true;
    if (/^you sent\b/i.test(t) || /^you$/i.test(t) || /^enter\b/i.test(t) || /\bmessage sent by\b/i.test(t)) return true;
    if (senderName && contactNamesMatch(t, senderName)) return true;
    return false;
  }

  function formatSeconds(total) {
    const sec = Math.max(0, Math.round(Number(total) || 0));
    if (sec < 60) return sec + " sec";
    const min = Math.floor(sec / 60);
    const rem = sec % 60;
    return rem ? min + " min " + rem + " sec" : min + " min";
  }

  function lineDuration(value, allowClock) {
    const t = String(value || "").replace(/\s+/g, " ").trim();
    if (!t) return "";
    const withoutClocks = t.replace(/\b\d{1,2}:\d{2}\s*(?:am|pm)\b/ig, " ").trim();
    if (!withoutClocks) return "";
    let match = withoutClocks.match(/\b(\d+)\s*h(?:ours?|rs?)?\s+(\d+)\s*m(?:in(?:ute)?s?)?(?:\s+(\d+)\s*s(?:ec(?:onds?)?)?)?/i);
    if (match) return formatSeconds(Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0));
    match = withoutClocks.match(/\b(\d+)\s*min(?:ute)?s?(?:\s+(\d+)\s*sec(?:onds?)?)?/i);
    if (match) return formatSeconds(Number(match[1]) * 60 + Number(match[2] || 0));
    match = withoutClocks.match(/\b(\d+)\s*sec(?:onds?)?\b/i) || withoutClocks.match(/\b(\d+)\s*s\b/i);
    if (match && !/\bmin/i.test(withoutClocks)) return formatSeconds(Number(match[1]));
    match = withoutClocks.match(/\b(\d{1,2}):(\d{2}):(\d{2})\b/);
    if (match) return formatSeconds(Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]));
    match = withoutClocks.match(/\b(\d{1,2}):(\d{2})\b/);
    if (match && (allowClock || /^0:/.test(match[0]) || Number(match[1]) === 0))
      return formatSeconds(Number(match[1]) * 60 + Number(match[2]));
    if (match && allowClock) return formatSeconds(Number(match[1]) * 60 + Number(match[2]));
    return "";
  }

  function clockFrom(lines) {
    return lines.find((line) => {
      const t = String(line || "").trim();
      return t && isTimeLike(t) && !lineDuration(t, true) && /am|pm|yesterday|ago|^now$/i.test(t);
    }) || "";
  }

  function cardHasCallAction(card) {
    if (!card || !card.querySelectorAll) return false;
    return Array.from(card.querySelectorAll("[aria-label], a, span, div")).some((el) => {
      return isCallAction(textOf(el)) || isCallAction(el.getAttribute && el.getAttribute("aria-label"));
    });
  }

  function describeCall(lines, action) {
    const clean = lines.filter(Boolean);
    const blob = clean.join(" ");
    const callish = action || /\b(call|called|voice|video|audio|missed)\b/i.test(blob);
    if (!callish) return null;
    const video = /\bvideo\b/i.test(blob);
    const saysMissed = /\b(missed|no answer|not answered|declin|cancel)/i.test(blob);
    let duration = "";
    if (!saysMissed) {
      for (const line of clean) {
        duration = lineDuration(line, true);
        if (duration) break;
      }
    }
    const kind = video ? "video" : "audio";
    const named = /\b(audio|voice|video)\s+call\b/i.test(blob);
    const ended = /\bended\b/i.test(blob);
    if (!duration && !saysMissed) duration = lineDuration(blob, true);
    if (!saysMissed && ended)
      return { text: kind === "video" ? "Video call" : "Audio call", note: duration || "Ended", missed: false };
    if (!saysMissed && (duration || named))
      return { text: kind === "video" ? "Video call" : "Audio call", note: duration, missed: false };
    return { text: kind === "video" ? "Missed video call" : "Missed audio call", note: clockFrom(clean), missed: true };
  }

  function readRichCard(root, senderName) {
    const card = richCardRoot(root);
    if (!card) return null;
    const lines = [];
    cardLines(card).forEach((line) => {
      const sent = line.replace(/^you sent\s*/i, "").trim();
      const parsed = parseSentLabel(line);
      const body = parsed && parsed.body ? parsed.body : (sent && sent !== line ? sent : line);
      if (isCardChrome(body, senderName) || isCardChrome(line, senderName)) {
        if (sent && sent !== line && !isCardChrome(sent, senderName)) lines.push(sent);
        return;
      }
      lines.push(body);
    });
    return describeCall(lines, cardHasCallAction(card))
      || { text: "Call", note: "", missed: false };
  }

  function callDetailIn(article) {
    if (!article || !article.querySelectorAll) return "";
    const found = [];
    const add = (value) => {
      let text = String(value || "").replace(/\s+/g, " ").trim();
      if (!text || isRichCallShell(text) || isCallAction(text)) return;
      text = text
        .replace(/\b(?:you\s+)?called\s+back\b[.!?]?/ig, " ")
        .replace(/\bcall\s+(?:again|back)\b/ig, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!isCallLog(text) || found.includes(text)) return;
      found.push(text);
    };
    article.querySelectorAll("[dir='auto'], [aria-label], [alt], [title]").forEach((el) => {
      if (el.getAttribute) {
        add(el.getAttribute("aria-label"));
        add(el.getAttribute("alt"));
        add(el.getAttribute("title"));
      }
      add(textOf(el));
    });
    found.sort((a, b) => a.length - b.length);
    return found[0] || "";
  }

  function callNotesIn(article, senderName) {
    const notes = [];
    const seen = new Set();
    const add = (value) => {
      const text = String(value || "").replace(/\s+/g, " ").trim();
      if (!isCallLog(text) || seen.has(text)) return;
      seen.add(text);
      notes.push(text);
    };
    listMessageButtons(article, senderName).forEach((btn) => add(buttonCallText(btn, senderName)));
    collectBodyLines(article, senderName).forEach(add);
    return notes;
  }

  function quotePartFromButton(btn, senderName) {
    const lines = collectBodyLines(btn, senderName).filter((line) => !isTimeLike(line) && !isNoiseLine(line));
    let part = splitQuoteAndText(lines).text;
    if (!part && lines.length) part = lines.join(" ").trim();
    if (!part) {
      const body = lines.join(" ");
      const emojis = [];
      btn.querySelectorAll("img").forEach((img) => {
        const alt = (img.getAttribute("alt") || "").trim();
        if (!isEmojiAlt(alt) || isReactionChipImage(img, btn, body)) return;
        emojis.push(alt);
      });
      if (emojis.length) part = emojis.join(" ");
    }
    if (isCallAction(part) || isCallLog(part) || isRichCallShell(part)) return "";
    if (!part && hasAttachmentImage(btn)) part = IMAGE_PLACEHOLDER;
    if (!part) {
      const label = (btn.getAttribute("aria-label") || "").trim();
      if (label
        && !isChromeButton(btn)
        && !parseSentLabel(label)
        && !isTimeLike(label)
        && label.length <= 120
        && !/^(react|reply|forward|more|unsend|remove|copy|pin|report)\b/i.test(label)) {
        part = isAttachmentAlt(label) ? IMAGE_PLACEHOLDER : label;
      }
    }
    if (isCallAction(part) || isCallLog(part) || isRichCallShell(part)) return "";
    return part;
  }

  function isSubstantiveMessageButton(btn, senderName) {
    if (isChromeButton(btn)) return false;
    if (quotePartFromButton(btn, senderName)) return true;
    const lines = collectBodyLines(btn, senderName).filter((line) => !isTimeLike(line) && !isNoiseLine(line));
    if (lines.length) return true;
    if (hasAttachmentImage(btn)) return true;
    const body = collectBodyLines(btn, senderName).join(" ");
    const hasEmoji = Array.from(btn.querySelectorAll("img")).some((img) => {
      const alt = (img.getAttribute("alt") || "").trim();
      return isEmojiAlt(alt) && !isReactionChipImage(img, btn, body);
    });
    if (hasEmoji) return true;
    const label = (btn.getAttribute("aria-label") || "").trim();
    if (label && parseSentLabel(label)) return true;
    return false;
  }

  function siblingReplyQuote(article, senderName) {
    let buttons = listMessageButtons(article, senderName);
    buttons = buttons.filter((btn) => isSubstantiveMessageButton(btn, senderName) && !buttonCallText(btn, senderName));
    if (buttons.length < 2) return { root: null, quote: "" };
    const root = buttons[buttons.length - 1];
    const parts = [];
    for (let i = 0; i < buttons.length - 1; i++) {
      const part = quotePartFromButton(buttons[i], senderName);
      if (part) parts.push(part);
    }
    if (!parts.length) return { root: null, quote: "" };
    return { root: root, quote: parts.join(" ").trim() };
  }

  function messageSide(root, article, named, lastSender) {
    const seen = new Set();
    const labels = [];
    const pushLabel = (value) => {
      const label = String(value || "").replace(/\s+/g, " ").trim();
      if (!label || seen.has(label)) return;
      if (/\breacted\b/i.test(label) && !/\bsent\b/i.test(label)) return;
      seen.add(label);
      labels.push(label);
    };
    pushLabel(root.getAttribute("aria-label"));
    ariaLabels(root).forEach(pushLabel);
    let mine = null;
    let sender = "";
    for (const label of labels) {
      const parsed = parseSentLabel(label);
      if (parsed) {
        mine = parsed.mine;
        if (!parsed.mine && parsed.name) sender = parsed.name;
        break;
      }
      if (/^you sent\b/i.test(label) || /\bmessage sent by\s*you\b/i.test(label)) {
        mine = true;
        break;
      }
      if (/\bmessage sent by\b/i.test(label)) mine = false;
    }
    if (mine === null) {
      const parsedRoot = parseSentLabel(textOf(root));
      if (parsedRoot) mine = parsedRoot.mine;
    }
    if (mine === null) {
      root.querySelectorAll('[dir="auto"]').forEach((el) => {
        if (mine !== null) return;
        const raw = textOf(el);
        const meta = splitTimeBySenderLine(raw);
        if (meta) {
          mine = /^you$/i.test(meta.sender);
          return;
        }
        const parsed = parseSentLabel(raw);
        if (parsed) mine = parsed.mine;
        else if (peelMessage(raw, named).mine) mine = true;
      });
    }
    if (mine === null) {
      if (hasYourProfile(root)) mine = true;
      else if (hasYourProfile(article) && !named) mine = true;
      else mine = false;
    }
    if (mine || /^you$/i.test(named)) return { isMe: true, sender: "You" };
    if (!sender || /^you$/i.test(sender)) sender = incomingName(article, named, lastSender);
    return { isMe: false, sender: sender || lastSender };
  }

  function parseBubble(root, article, named, lastSender, headingBody, siblingQuote) {
    const side = messageSide(root, article, named, lastSender);
    const bodyLines = collectBodyLines(root, named).filter((line) => !isTimeLike(line) && !isNoiseLine(line));
    let split = splitQuoteAndText(bodyLines);
    split = fixTimeAsText(split);
    let text = split.text;
    let quote = split.quote;
    const incomingBody = headingBody && !/^you$/i.test(named);
    const ownHeadingBody = headingBody && (side.isMe || /^you$/i.test(named));
    if ((!text || isTimeLike(text)) && incomingBody && bodyLines.length === 0) text = headingBody;
    if ((!text || isTimeLike(text)) && ownHeadingBody && bodyLines.length === 0) text = headingBody;
    let ariaBody = null;
    if (!text || isTimeLike(text)) {
      ariaBody = bodyFromAccessibleNames(root, article);
      if (ariaBody) {
        text = ariaBody.text;
        if (!quote && ariaBody.quote) quote = ariaBody.quote;
      }
    }
    const sentParsed = bestSentLabelFromRoot(root, article);
    const reconciled = reconcileReplyParse(
      text,
      quote,
      incomingBody ? headingBody : "",
      sentParsed,
      bodyLines
    );
    text = reconciled.text;
    quote = reconciled.quote;
    if (!quote && incomingBody && headingBody && text && text !== headingBody && bodyLines.length >= 1) {
      quote = headingBody;
    }
    if (side.isMe && (!text || isTimeLike(text))) {
      if (bodyLines.length) text = bodyLines[bodyLines.length - 1];
    }
    if (isTimeLike(text)) text = "";
    const meta = stripTimeBySender(text);
    if (meta.time) text = meta.text;
    text = appendEmojiImages(root, text);
    if (!text && (hasRenderableMediaImage(root) || elementIsPhoto(root))) text = IMAGE_PLACEHOLDER;
    let time = messageTime(root, article);
    if (!time && meta.time) time = meta.time;
    if (!time && ariaBody && ariaBody.time) time = ariaBody.time;
    const sender = side.isMe ? "You" : side.sender;
    const normalized = normalizeBubbleFields(sender, text, time);
    const out = {
      sender: normalized.sender,
      text: normalized.text,
      isMe: side.isMe,
      time: normalized.time,
      reaction: messageReaction(article, root)
    };
    const attachedQuote = String(siblingQuote || "").trim();
    if (attachedQuote && attachedQuote !== out.text) {
      if (!quote || quote === out.text) quote = attachedQuote;
      else if (!quote.includes(attachedQuote)) quote = (attachedQuote + " " + quote).trim();
    }
    if (isCallLog(text)) quote = "";
    else if ((isCallAction(text) || isRichCallShell(text)) && isCallLog(quote)) {
      text = quote;
      quote = "";
      out.text = text;
    }
    if (isCallAction(out.text) || isRichCallShell(out.text)) out.text = "";
    if (quote && quote !== out.text && !isCallLog(out.text)) out.quote = quote;
    if (isCallLog(out.text)) {
      delete out.quote;
      out.call = true;
    }
    const image = attachmentImageUrl(root) || attachmentImageUrl(article);
    if (image) out.image = image;
    return out;
  }

  function tailTime(words, startAt) {
    const tail = words.slice(startAt).filter((word) => wordKey(word) !== "enter");
    for (let i = 0; i < tail.length; i++) {
      const joined = tail.slice(i).join(" ");
      if (isTimeLike(joined)) return joined;
      if (isTimeLike(tail[i])) return tail[i];
    }
    return "";
  }

  function messageTime(root, article) {
    const visible = Array.from(root.querySelectorAll("abbr, span, time")).map(textOf)
      .find((value) => {
        if (splitTimeBySenderLine(value)) return true;
        return isTimeLike(value) && !/\bmessage sent by\b/i.test(value) && !/^you$/i.test(value);
      });
    if (visible) {
      const meta = splitTimeBySenderLine(visible);
      if (meta) return meta.time;
      return visible;
    }
    for (const label of ariaLabels(article)) {
      const parsed = parseSentLabel(label);
      if (parsed && parsed.time) return parsed.time;
    }
    return "";
  }

  function compactReaction(label) {
    const text = String(label || "").replace(/\s+/g, " ").trim();
    const reacted = text.match(/\breacted(?:\s+with)?\s+(.+?)(?:\s+to\b|$)/i);
    if (reacted) {
      let value = reacted[1].trim();
      if (!value) {
        const rest = text.match(/\breacted(?:\s+with)?\s+(.+)$/i);
        if (rest) value = rest[1].replace(/\s+to\b.*$/i, "").trim();
      }
      if (value && !/^to this\.?$/i.test(value)) return value;
    }
    if (text.length <= 24) return text;
    return "";
  }

  function reactionFromLabel(label) {
    const text = String(label || "").replace(/\s+/g, " ").trim();
    if (!text || /^(react|enter message sent|press enter)\b/i.test(text)) return "";
    if (/^to this\.?$/i.test(text)) return "";
    if (/^you sent\b/i.test(text) || /\bmessage sent by\b/i.test(text)) return "";
    if (/^\d+\s+reactions?\b/i.test(text)) return "";
    const removed = text.match(/^(?:remove|change)\s+(.+?)\s+reaction\b/i);
    if (removed) return removed[1].trim();
    if (/\breacted\b/i.test(text) || /\breactions?\b/i.test(text)) {
      const compact = compactReaction(text);
      if (compact && !/^to this\.?$/i.test(compact)) return compact;
      const tail = text.match(/\breacted(?:\s+with)?\s+(.+)$/i);
      if (tail) {
        let value = tail[1]
          .replace(/\s+to\s+(?:your|this)\b.*$/i, "")
          .replace(/\s+message\b.*$/i, "")
          .trim();
        if (value && !/^to this\.?$/i.test(value)) return value;
      }
    }
    if (text.length <= 12) {
      try {
        if (/\p{Extended_Pictographic}/u.test(text)) return text;
      } catch (e) {}
    }
    return "";
  }

  function reactionSearchScopes(article) {
    const scopes = [article];
    const seen = new Set();
    seen.add(article);
    const parent = article.parentElement;
    if (parent) {
      for (const child of parent.children) {
        if (child.nodeType !== 1 || seen.has(child)) continue;
        seen.add(child);
        scopes.push(child);
      }
    }
    if (article.previousElementSibling && !seen.has(article.previousElementSibling)) {
      scopes.push(article.previousElementSibling);
    }
    if (article.nextElementSibling && !seen.has(article.nextElementSibling)) {
      scopes.push(article.nextElementSibling);
    }
    return scopes;
  }

  function reactionAltFromReactionChip(el) {
    if (!el) return "";
    const label = (el.getAttribute("aria-label") || "").trim();
    if (!/\breactions?\b/i.test(label)) return "";
    const img = el.querySelector("img");
    if (!img) return "";
    const alt = (img.getAttribute("alt") || "").trim();
    return isEmojiAlt(alt) ? alt : "";
  }

  function reactionFromScope(scope, messageRoot, bodyText) {
    if (scope && scope.getAttribute) {
      const own = reactionFromLabel(scope.getAttribute("aria-label"));
      if (own) return own;
      const ownChip = reactionAltFromReactionChip(scope);
      if (ownChip) return ownChip;
    }
    for (const el of scope.querySelectorAll("[aria-label]")) {
      if (el === scope) continue;
      const hit = reactionFromLabel(el.getAttribute("aria-label"));
      if (hit) return hit;
      const chipAlt = reactionAltFromReactionChip(el);
      if (chipAlt) return chipAlt;
    }
    for (const img of scope.querySelectorAll("img")) {
      const alt = (img.getAttribute("alt") || "").trim();
      if (!isEmojiAlt(alt)) continue;
      if (messageRoot && messageRoot.contains(img) && bodyText.includes(alt) && !isReactionChipImage(img, messageRoot, bodyText)) {
        continue;
      }
      let node = img.parentElement;
      for (let depth = 0; depth < 6 && node; depth++) {
        if (!scope.contains(node) && scope !== node) break;
        const near = (node.getAttribute("aria-label") || "").trim();
        if (isReactionContextLabel(near)) return alt;
        node = node.parentElement;
      }
    }
    return "";
  }

  function messageReaction(article, messageRoot) {
    const bodyText = messageRoot ? collectBodyLines(messageRoot, "").join(" ") : "";
    for (const scope of reactionSearchScopes(article)) {
      const hit = reactionFromScope(scope, messageRoot, bodyText);
      if (hit) return hit;
    }
    return "";
  }

  function ariaLabels(root) {
    const labels = [];
    if (!root) return labels;
    const own = root.getAttribute("aria-label");
    if (own) labels.push(own);
    root.querySelectorAll("[aria-label]").forEach((el) => {
      const value = el.getAttribute("aria-label");
      if (value) labels.push(value);
    });
    return labels;
  }

  function hasYourProfile(root) {
    return Array.from(root.querySelectorAll("img")).some((img) => /^your profile$/i.test((img.getAttribute("alt") || "").trim()));
  }

  function wordKey(word) {
    return String(word || "").replace(/[^a-z]/ig, "").toLowerCase();
  }

  function splitInReplyTo(body) {
    const text = String(body || "").replace(/\s+/g, " ").trim();
    const match = text.match(/^(.+?)\s+in\s+reply\s+to\s+(.+)$/i);
    if (!match) return { body: text, quote: "" };
    const reply = match[1].trim();
    const quote = match[2].trim();
    if (!reply || !quote) return { body: text, quote: "" };
    return { body: reply, quote: quote };
  }

  function bestSentLabelFromRoot(root, article) {
    const labels = [];
    const add = (value) => {
      const key = String(value || "").replace(/\s+/g, " ").trim();
      if (key) labels.push(key);
    };
    add(root.getAttribute("aria-label"));
    ariaLabels(root).forEach(add);
    ariaLabels(article).forEach(add);
    for (const label of labels) {
      const parsed = parseSentLabel(label);
      if (parsed && parsed.body && !isTimeLike(parsed.body)) return parsed;
    }
    return null;
  }

  function reconcileReplyParse(text, quote, headingBody, sentParsed, bodyLines) {
    let t = String(text || "").trim();
    let q = String(quote || "").trim();
    if (!sentParsed || !sentParsed.body) return { text: t, quote: q };
    const ariaBody = sentParsed.body;
    const ariaQuote = String(sentParsed.quote || "").trim();
    const heading = String(headingBody || "").trim();
    const domWrong = !t
      || (q && t === q)
      || (ariaQuote && t === ariaQuote)
      || (heading && t === heading && ariaBody !== heading)
      || (bodyLines.length >= 2 && bodyLines.every((line) => line === t));
    if (domWrong && ariaBody && !isTimeLike(ariaBody) && ariaBody !== t) {
      t = ariaBody;
      if (ariaQuote) q = ariaQuote;
      else if (!q && bodyLines.length && bodyLines.every((line) => line === heading || line === ariaQuote || line === t)) {
        const uniq = [...new Set(bodyLines)];
        if (uniq.length === 1) q = uniq[0];
      }
    }
    if (ariaQuote) {
      if (!q || (t === q && ariaBody !== ariaQuote)) {
        if (ariaBody && ariaBody !== ariaQuote) {
          t = ariaBody;
          q = ariaQuote;
        }
      }
    }
    return { text: t, quote: q };
  }

  function parseSentLabel(value) {
    const words = String(value || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    if (words.length < 5) return null;
    const keys = words.map(wordKey);
    const enterAt = keys.indexOf("enter");
    const messageAt = keys.indexOf("message");
    const sentAt = keys.indexOf("sent");
    if (enterAt < 0 || messageAt < 0 || sentAt < 0 || !(enterAt < messageAt && messageAt < sentAt)) return null;
    let byAt = -1;
    for (let i = sentAt + 1; i < keys.length - 1; i++) {
      if (keys[i] === "by") byAt = i;
    }
    if (byAt < 0) return null;
    const rawBody = words.slice(sentAt + 1, byAt).join(" ").trim();
    if (!rawBody) return null;
    const splitReply = splitInReplyTo(rawBody);
    const body = splitReply.body;
    const quote = splitReply.quote;
    const mine = keys[byAt + 1] === "you";
    let name = "You";
    let nameEnd = byAt + 1;
    if (mine) nameEnd = byAt + 2;
    else {
      const after = words.slice(byAt + 1);
      const stop = after.findIndex((word) => wordKey(word) === "enter");
      name = (stop >= 0 ? after.slice(0, stop) : after).join(" ").trim();
      nameEnd = byAt + 1 + (stop >= 0 ? stop : after.length);
    }
    const time = tailTime(words, nameEnd);
    return { body: body, quote: quote, mine: mine, name: name, time: time };
  }

  function isOutgoing(article) {
    if (hasYourProfile(article)) return true;
    const blobs = ariaLabels(article);
    blobs.push(textOf(article));
    return blobs.some((label) => {
      const text = label.replace(/\s+/g, " ").trim();
      if (/^you sent\b/i.test(text) || /\bmessage sent by\s*you\b/i.test(text)) return true;
      const parsed = parseSentLabel(text);
      return !!(parsed && parsed.mine);
    });
  }

  function incomingName(article, named, lastSender) {
    if (named && !/^you$/i.test(named)) return contactFromColon(named);
    for (const label of ariaLabels(article)) {
      const parsed = parseSentLabel(label);
      if (parsed && !parsed.mine && parsed.name) return parsed.name;
      const text = label.replace(/\s+/g, " ").trim();
      const by = text.match(/\bmessage sent by\s+(.+?)(?:\s+enter\b|[.,]|$)/i);
      if (by && !/^you$/i.test(by[1].trim())) return by[1].trim();
      const sent = text.match(/^(.+?)\s+sent\b/i);
      if (sent && !/^you$/i.test(sent[1].trim())) return sent[1].trim();
    }
    return lastSender;
  }

  function revealLog(log) {
    let node = log;
    for (let depth = 0; depth < 8 && node; depth++) {
      if (node.scrollHeight > node.clientHeight + 20) node.scrollTop = node.scrollHeight;
      node = node.parentElement;
    }
  }

  function findLogScroller(log) {
    let node = log;
    for (let depth = 0; depth < 10 && node; depth++) {
      if (node.scrollHeight > node.clientHeight + 20) return node;
      node = node.parentElement;
    }
    return log;
  }

  function walkArticlesInLog(log, push) {
    let lastSender = "";
    let pushed = 0;
    log.querySelectorAll('[role="article"]').forEach((article) => {
      const heading = article.querySelector("h1, h2, h3, h4, h5, h6");
      const headingRaw = heading ? textOf(heading) : "";
      const colon = splitColonSender(headingRaw);
      let named = colon ? colon.contact : headingRaw;
      let headingBody = colon ? colon.body : "";
      if (!colon && /^you:\s*/i.test(headingRaw)) {
        named = "You";
        headingBody = headingRaw.replace(/^you:\s*/i, "").trim();
      }
      if (named && !/^you$/i.test(named)) lastSender = named;
      let rich = readRichCard(article, named);
      if (!rich && isRichCallShell(textOf(article)))
        rich = { text: "Call", note: "", missed: false };
      if (rich) {
        const side = messageSide(article, article, named, lastSender);
        const placed = placedOnMySide(article);
        const mine = placed === null ? (side.isMe || /^you\b/i.test(rich.text)) : placed;
        push({
          sender: mine ? "You" : (side.sender || lastSender || ""),
          text: rich.text,
          note: rich.missed ? "" : (rich.note || ""),
          isMe: mine,
          time: messageTime(article, article) || (rich.missed ? rich.note : ""),
          call: true,
          callBack: rich.missed && !mine
        }, article);
        pushed += 1;
      }
      const detail = rich ? "" : callDetailIn(article);
      const described = detail ? describeCall([detail], false) : null;
      if (described) {
        const side = messageSide(article, article, named, lastSender);
        const placed = placedOnMySide(article);
        const mine = placed === null ? (side.isMe || /^you\b/i.test(detail)) : placed;
        push({
          sender: mine ? "You" : (side.sender || lastSender || ""),
          text: described.text,
          note: described.missed ? "" : (described.note || ""),
          isMe: mine,
          time: messageTime(article, article) || (described.missed ? described.note : ""),
          call: true,
          callBack: described.missed && !mine
        }, article);
        pushed += 1;
      }
      const sibling = siblingReplyQuote(article, named);
      const root = sibling.root || pickMessageRoot(article, named);
      if (!root) return;
      const bubble = parseBubble(root, article, named, lastSender, headingBody, sibling.quote);
      if (!bubble.text || bubble.text === bubble.quote) return;
      if ((described || rich) && (isCallLog(bubble.text) || isRichCallShell(bubble.text) || isCallAction(bubble.text) || isCardChrome(bubble.text, named) || contactNamesMatch(bubble.text, named) || bubble.text === IMAGE_PLACEHOLDER))
        return;
      push(bubble, article);
      pushed += 1;
    });
    log.querySelectorAll("[aria-label]").forEach((el) => {
      if (!isRichCallShell(el.getAttribute("aria-label"))) return;
      if (el.closest('[role="article"]')) return;
      const rich = readRichCard(el, lastSender);
      if (!rich) return;
      const host = el.closest('[role="row"]') || el;
      const side = messageSide(host, host, lastSender, lastSender);
      const placed = placedOnMySide(host);
      const mine = placed === null ? (side.isMe || /^you\b/i.test(rich.text)) : placed;
      push({
        sender: mine ? "You" : (side.sender || lastSender || ""),
        text: rich.text,
        note: rich.missed ? "" : (rich.note || ""),
        isMe: mine,
        time: messageTime(host, host) || (rich.missed ? rich.note : ""),
        call: true,
        callBack: rich.missed && !mine
      }, host);
      pushed += 1;
    });
    return pushed;
  }

  function harvestChatLog(log, push) {
    const scroller = findLogScroller(log);
    const saved = scroller.scrollTop;
    const step = Math.max(Math.floor(scroller.clientHeight * 0.75), 240);
    const max = Math.max(scroller.scrollHeight, step);
    let total = 0;
    scroller.scrollTop = 0;
    total += walkArticlesInLog(log, push);
    for (let y = step; y <= max + step; y += step) {
      scroller.scrollTop = y;
      total += walkArticlesInLog(log, push);
    }
    scroller.scrollTop = max;
    total += walkArticlesInLog(log, push);
    scroller.scrollTop = saved;
    total += walkArticlesInLog(log, push);
    return total > 0;
  }

  function scrapeArticles(doc, list, push, options) {
    let best = null;
    let bestCount = -1;
    eachDocument(doc, (item) => {
      item.querySelectorAll('[role="log"]').forEach((log) => {
        if (list && list.contains(log)) return;
        const count = log.querySelectorAll('[role="article"]').length;
        if (count > bestCount) {
          best = log;
          bestCount = count;
        }
      });
    });
    if (!best || bestCount < 1) return false;

    const harvest = !options || options.harvest !== false;
    if (harvest) return harvestChatLog(best, push);
    revealLog(best);
    return walkArticlesInLog(best, push) > 0;
  }

  function scrapeMessages(doc, options) {
    const previousReuse = reuseImageSnaps;
    reuseImageSnaps = !!(options && options.harvest === false);
    const list = findChatList(doc);
    const messages = [];
    const seen = new Set();
    const callArticles = new WeakMap();
    let callSerial = 0;
    function push(message, article) {
      if (!message || !message.text || messages.length >= 50) return;
      if (isSendingStatus(message.text) || /^sent$/i.test(String(message.text).trim())) return;
      if (isAttachmentPlaceholder(message.text)) return;
      if (isCallAction(message.text) || isRichCallShell(message.text)) return;
      if (message.call || isCallLog(message.text)) {
        if (article && !callArticles.has(article)) callArticles.set(article, String(++callSerial));
        const callKey = "call\u001f" + String(message.text).toLowerCase()
          + "\u001f" + (message.time || "")
          + "\u001f" + (message.note || "")
          + "\u001f" + (message.isMe ? "1" : "0")
          + "\u001f" + (article && callArticles.get(article) || "");
        if (seen.has(callKey)) return;
        seen.add(callKey);
        message.call = true;
        delete message.quote;
      }
      if (message.text === message.quote) delete message.quote;
      if (!message.text && message.quote) return;
      const key = (message.isMe ? "1" : "0") + "\u001f" + message.sender + "\u001f" + message.time + "\u001f"
        + message.text + "\u001f" + (message.quote || "") + "\u001f" + (message.image || "");
      if (seen.has(key)) return;
      seen.add(key);
      messages.push(message);
      if (options && options.nodes) options.nodes.push(article || null);
    }

    const fromArticles = scrapeArticles(doc, list, push, options);
    if (!fromArticles) {
      eachDocument(doc, (item) => {
        item.querySelectorAll('[role="row"]').forEach((row) => {
          if (list && list.contains(row)) return;
          if (row.querySelector('[role="row"]')) return;
          if (row.querySelector('a[href*="/t/"]')) return;
          if (row.querySelector('[data-lexical-editor="true"], [role="textbox"]')) return;
          push(messageFromRow(row));
        });
        item.querySelectorAll("[aria-label]").forEach((el) => {
          if (list && list.contains(el)) return;
          if (el.closest('[role="row"]')) return;
          const label = el.getAttribute("aria-label") || "";
          if (!/\bsent\b/i.test(label)) return;
          const nested = Array.from(el.querySelectorAll("[aria-label]")).some((child) => /\bsent\b/i.test(child.getAttribute("aria-label") || ""));
          if (nested) return;
          push(messageFromLabel(label));
        });
      });
    }

    if (messages.length === 0) {
      eachDocument(doc, (item) => {
        item.querySelectorAll('[role="log"]').forEach((root) => {
          if (list && (root === list || list.contains(root))) return;
          root.querySelectorAll('[dir="auto"]').forEach((el) => {
            if (list && list.contains(el)) return;
            if (el.querySelector('[dir="auto"]')) return;
            if (el.closest('[data-lexical-editor="true"], [role="textbox"], [role="combobox"]')) return;
            const text = textOf(el);
            const sender = senderNear(el);
            if (!text || text === sender || isTimeLike(text) || text === "Aa") return;
            const isMe = /^you$/i.test(sender);
            push({ sender: sender || (isMe ? "You" : ""), text: text, isMe: isMe, time: "" });
          });
        });
      });
    }

    reuseImageSnaps = previousReuse;
    const sliced = messages.slice(-50);
    if (options && options.nodes && options.nodes.length > sliced.length)
      options.nodes.splice(0, options.nodes.length - sliced.length);
    return sliced;
  }

  let accountReactions = null;
  let reactionLearnArticle = null;

  function isReactLauncherLabel(label) {
    const text = String(label || "").trim();
    if (!text || /\breacted\b/i.test(text) || /^\d+\s+reactions?\b/i.test(text)) return false;
    if (/^react with\b/i.test(text)) return false;
    if (/^react$/i.test(text)) return true;
    if (/^react to\b/i.test(text)) return true;
    if (/^(add|choose) (a )?reaction\b/i.test(text)) return true;
    return false;
  }

  function emojiChars(text) {
    const value = String(text || "").trim();
    if (!value) return "";
    try {
      const match = value.match(/\p{Extended_Pictographic}(?:\uFE0F|\uFE0E)?(?:\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F)?(?:\p{Emoji_Modifier})?)*/u);
      return match ? match[0] : "";
    } catch (err) {
      return "";
    }
  }

  function namedReactionGlyph(label) {
    const key = String(label || "").trim().toLowerCase();
    const map = {
      like: "👍",
      "thumbs up": "👍",
      "thumbs-up": "👍",
      love: "❤️",
      heart: "❤️",
      care: "🥰",
      haha: "😆",
      laugh: "😆",
      lol: "😆",
      wow: "😮",
      surprised: "😮",
      sad: "😢",
      angry: "😡"
    };
    return map[key] || "";
  }

  function shortGlyph(label) {
    if (!label || label.length > 40) return "";
    const named = namedReactionGlyph(label);
    if (named) return named;
    const emoji = emojiChars(label);
    if (!emoji) return "";
    const rest = label.replace(emoji, "").replace(/react with/ig, "").trim();
    if (rest.length > 12) return "";
    return emoji;
  }

  function glyphFromControl(el) {
    if (!el || !el.getAttribute) return "";
    const img = el.querySelector && el.querySelector("img[alt]");
    if (img) {
      const alt = (img.getAttribute("alt") || "").trim();
      const fromAlt = emojiChars(alt) || namedReactionGlyph(alt);
      if (fromAlt) return fromAlt;
    }
    const label = (el.getAttribute("aria-label") || el.getAttribute("title") || "").trim();
    if (!label) {
      const text = (el.textContent || "").trim();
      return text.length > 0 && text.length <= 8 ? emojiChars(text) : "";
    }
    if (isReactLauncherLabel(label) || /^(reply|forward|more|unsend|copy|pin|report)\b/i.test(label)) return "";
    if (/\breacted\b/i.test(label) || /^\d+\s+reactions?\b/i.test(label)) return "";
    return shortGlyph(label);
  }

  function reactionChoiceMatches(label, emoji) {
    const text = String(label || "").trim();
    const wanted = String(emoji || "").trim();
    if (!text || !wanted) return false;
    if (/reacted|remove|change/i.test(text)) return false;
    if (text === wanted || text.includes(wanted)) return true;
    const names = {
      "👍": /^(like|thumbs?\s*up)$/i,
      "❤": /^(love|heart)$/i,
      "❤️": /^(love|heart)$/i,
      "😆": /^(haha|laugh|lol)$/i,
      "😂": /^(haha|laugh|lol)$/i,
      "😮": /^(wow|surprised)$/i,
      "😢": /^sad$/i,
      "😡": /^angry$/i
    };
    const named = names[wanted];
    return !!(named && named.test(text));
  }

  function locateArticle(doc, target) {
    const nodes = [];
    const messages = scrapeMessages(doc, { harvest: false, nodes: nodes });
    const text = String((target && target.text) || "");
    const mine = !!(target && target.isMe);
    const index = target ? Number(target.index) : NaN;
    if (!text) return null;
    const matches = [];
    for (let i = 0; i < messages.length; i++) {
      if (!nodes[i]) continue;
      if (messages[i].text !== text || !!messages[i].isMe !== mine) continue;
      matches.push(i);
    }
    if (!matches.length) return null;
    if (Number.isInteger(index) && matches.indexOf(index) >= 0) return nodes[index];
    if (!Number.isInteger(index)) return nodes[matches[0]];
    let best = matches[0];
    let bestDist = Math.abs(best - index);
    for (const i of matches) {
      const dist = Math.abs(i - index);
      if (dist < bestDist) {
        best = i;
        bestDist = dist;
      }
    }
    return nodes[best];
  }

  function eventPoint(el) {
    const rect = el && el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    return {
      clientX: rect ? rect.left + rect.width / 2 : 0,
      clientY: rect ? rect.top + rect.height / 2 : 0
    };
  }

  function dispatchPointer(el, types) {
    if (!el || !el.dispatchEvent) return;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    if (!view) return;
    const point = eventPoint(el);
    const init = { bubbles: true, cancelable: true, view: view, clientX: point.clientX, clientY: point.clientY };
    for (const type of types) {
      try {
        if (type.indexOf("pointer") === 0 && view.PointerEvent)
          el.dispatchEvent(new view.PointerEvent(type, init));
        else if (view.MouseEvent)
          el.dispatchEvent(new view.MouseEvent(type, init));
      } catch (err) { /* this page has no pointer events */ }
    }
  }

  function hoverElement(el) {
    dispatchPointer(el, ["pointerover", "pointerenter", "pointermove", "mouseover", "mouseenter", "mousemove"]);
  }

  function pressControl(el) {
    if (!el) return;
    dispatchPointer(el, ["pointerover", "pointerenter", "mouseover", "mouseenter", "pointerdown", "mousedown", "pointerup", "mouseup"]);
    if (el.click) el.click();
  }

  function bubbleHit(article, text) {
    if (!article || !article.querySelectorAll) return article;
    const leaves = [];
    for (const el of article.querySelectorAll('[dir="auto"]')) {
      if (el.querySelector('[dir="auto"]')) continue;
      leaves.push(el);
    }
    const wanted = String(text || "").trim();
    if (wanted) {
      const exact = leaves.find((el) => (el.textContent || "").replace(/\s+/g, " ").trim() === wanted);
      if (exact) return exact;
    }
    return leaves.length ? leaves[leaves.length - 1] : article;
  }

  const presentedBubbles = new WeakSet();

  function presentBubble(article, text) {
    if (!article || presentedBubbles.has(article)) return;
    presentedBubbles.add(article);
    try {
      if (article.scrollIntoView) article.scrollIntoView({ block: "nearest", inline: "nearest" });
    } catch (err) { /* the page can refuse to scroll */ }
    hoverElement(bubbleHit(article, text));
  }

  function settleBubble(article) {
    if (article) presentedBubbles.delete(article);
  }

  function messageActions(article) {
    if (!article || !article.querySelectorAll) return null;
    for (const bar of article.querySelectorAll('[role="toolbar"]')) {
      if (bar.closest && bar.closest('[role="article"]') !== article) continue;
      if (accessibleName(bar) === "Message actions") return bar;
    }
    return null;
  }

  function toolbarButton(toolbar, label) {
    if (!toolbar || !toolbar.querySelectorAll) return null;
    for (const el of toolbar.querySelectorAll('[role="button"], button')) {
      if (accessibleName(el) === label) return el;
    }
    return null;
  }

  function accessibleName(el) {
    if (!el || !el.getAttribute) return "";
    const direct = (el.getAttribute("aria-label") || el.getAttribute("title") || el.getAttribute("data-tooltip-content") || "").trim();
    if (direct) return direct;
    const ids = (el.getAttribute("aria-labelledby") || "").trim().split(/\s+/);
    const doc = el.ownerDocument;
    const parts = [];
    for (const id of ids) {
      if (!id || !doc || !doc.getElementById) continue;
      const node = doc.getElementById(id);
      if (node) parts.push((node.textContent || "").trim());
    }
    return parts.join(" ").trim();
  }

  function isOtherMessageAction(el) {
    const name = accessibleName(el);
    if (/^(reply|forward|more|more options|options|copy|unsend|remove|pin|report)\b/i.test(name)) return true;
    const popup = el.getAttribute && el.getAttribute("aria-haspopup");
    return popup === "menu" || popup === "true";
  }

  function findReactLauncher(article) {
    return toolbarButton(messageActions(article), "React with an emoji");
  }

  function findReplyControl(article) {
    return toolbarButton(messageActions(article), "Reply to this message");
  }

  function messagesReactionMenu(doc) {
    return [...doc.querySelectorAll('[role="menu"]')].find((el) => accessibleName(el) === "Messages reactions") || null;
  }

  function menuGlyph(el) {
    if (!el) return "";
    const name = accessibleName(el) || ((el.getAttribute && el.getAttribute("alt")) || "").trim();
    if (name === "Show more emojis" || name === "Messages reactions") return "";
    const named = name ? namedReactionGlyph(name) : "";
    if (named) return named;
    const emoji = name ? emojiChars(name) : "";
    if (emoji) {
      const rest = name.replace(emoji, "").replace(/\uFE0F/g, "").trim();
      if (!rest || rest.length <= 12) return emoji;
    }
    if (el.childElementCount) return "";
    const text = ((el.textContent || "").trim());
    if (!text || text.length > 8) return "";
    return emojiChars(text) || namedReactionGlyph(text);
  }

  function clickReactionChoice(doc, emoji) {
    const wanted = String(emoji || "").trim();
    if (!wanted) return false;
    const menu = messagesReactionMenu(doc);
    if (menu) {
      const matches = [...menu.querySelectorAll("*")].filter((el) => menuGlyph(el) === wanted);
      const leaf = matches.find((el) => !matches.some((other) => other !== el && el.contains(other)));
      if (leaf) {
        const parent = leaf.parentElement;
        pressControl(parent && parent !== menu ? parent : leaf);
        return true;
      }
    }
    return false;
  }

  function beginReplyToTarget(doc, target) {
    const article = locateArticle(doc, target);
    if (!article) return { ok: false, error: "That message is not on screen." };
    const reply = findReplyControl(article);
    if (!reply) {
      presentBubble(article, target && target.text);
      return { ok: true, pending: true };
    }
    settleBubble(article);
    pressControl(reply);
    return { ok: true };
  }

  function openReactionTray(doc, target) {
    const article = locateArticle(doc, target);
    if (!article) return { ok: false, error: "That message is not on screen." };
    const react = findReactLauncher(article);
    if (!react) {
      presentBubble(article, target && target.text);
      return { ok: true, pending: true };
    }
    settleBubble(article);
    reactionLearnArticle = article;
    pressControl(react);
    const emojis = readMessagesReactionMenu(doc);
    const wanted = target && target.emoji;
    if (emojis.length < 6)
      return { ok: true, pending: true, opened: true, emojis: emojis };
    const changed = noteReactions(emojis);
    if (wanted && clickReactionChoice(doc, wanted)) return { ok: true, emojis: emojis, changed: changed };
    if (wanted && emojis.indexOf(String(wanted).trim()) < 0)
      return { ok: false, error: "That reaction is not in your set.", emojis: emojis, changed: true };
    return { ok: true, pending: true, opened: true, emojis: emojis, changed: changed };
  }

  function pickReactionChoice(doc, emoji, settle) {
    const emojis = readMessagesReactionMenu(doc);
    if (emojis.length < 6 && !settle)
      return { ok: true, pending: true, opened: emojis.length > 0, emojis: emojis };
    const changed = emojis.length >= 2 ? noteReactions(emojis, emojis.length >= 6) : false;
    if (clickReactionChoice(doc, emoji)) return { ok: true, emojis: emojis, changed: changed };
    if (emojis.length >= 2) return { ok: false, error: "That reaction is not in your set.", emojis: emojis, changed: changed };
    return { ok: false, error: "Reaction choices did not open.", emojis: emojis, changed: changed };
  }

  function uniqueGlyphs(list) {
    const seen = new Set();
    const out = [];
    for (const glyph of list) {
      if (!glyph || seen.has(glyph)) continue;
      seen.add(glyph);
      out.push(glyph);
    }
    return out;
  }

  function isShown(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    const style = view && view.getComputedStyle && view.getComputedStyle(el);
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function choiceNodes(doc) {
    return [...doc.querySelectorAll('img[alt], [role="button"], button, [role="option"]')];
  }

  function shownSet(doc) {
    const shown = new Set();
    for (const el of choiceNodes(doc)) if (isShown(el)) shown.add(el);
    return shown;
  }

  function choiceParent(el) {
    const button = el.closest && el.closest('[role="button"], button, [role="option"]');
    const carrier = button && button !== el ? button : el;
    return carrier.parentElement || null;
  }

  function groupGlyphs(nodes, article) {
    const groups = new Map();
    for (const el of nodes) {
      if (!el || !el.getAttribute) continue;
      if (el.closest && el.closest('[role="toolbar"]')) continue;
      const owner = el.closest && (el.closest('[role="article"]') || el.closest('[data-scope="messages_table"]'));
      if (owner && owner !== article) continue;
      const name = accessibleName(el);
      if (isReactLauncherLabel(name) || isOtherMessageAction(el)) continue;
      const glyph = glyphFromControl(el);
      if (!glyph) continue;
      const parent = choiceParent(el);
      if (!parent) continue;
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(glyph);
    }
    let best = [];
    for (const [parent, list] of groups) {
      const unique = uniqueGlyphs(list);
      const inside = parent.closest && (parent.closest('[role="article"]') || parent.closest('[data-scope="messages_table"]'));
      const min = inside ? 3 : 2;
      if (unique.length >= min && unique.length > best.length) best = unique;
    }
    return best.slice(0, 8);
  }

  function readMessagesReactionMenu(doc) {
    const menu = messagesReactionMenu(doc);
    if (!menu) return [];
    const glyphs = [];
    for (const el of menu.querySelectorAll("*")) {
      const glyph = menuGlyph(el);
      if (glyph) glyphs.push(glyph);
    }
    return uniqueGlyphs(glyphs).slice(0, 8);
  }

  function readReactionChoices(doc, article) {
    const fromMenu = readMessagesReactionMenu(doc);
    if (fromMenu.length) return fromMenu;
    return groupGlyphs(choiceNodes(doc), article);
  }

  function glyphsFromOpened(doc, beforeNodes, beforeShown, article) {
    const fresh = [];
    for (const el of choiceNodes(doc)) {
      if (!beforeNodes.has(el) || (isShown(el) && !beforeShown.has(el))) fresh.push(el);
    }
    const opened = groupGlyphs(fresh, article);
    if (opened.length >= 2) return opened;
    return readReactionChoices(doc, article);
  }

  function sameReactions(list) {
    const next = list || [];
    if (!accountReactions || accountReactions.length !== next.length) return false;
    for (let i = 0; i < next.length; i++) if (accountReactions[i] !== next[i]) return false;
    return true;
  }

  function noteReactions(list, replaceShort) {
    if (!list || list.length < 2) return false;
    if (!replaceShort && accountReactions && accountReactions.length > list.length) return false;
    const changed = !sameReactions(list);
    accountReactions = list.slice(0, 8);
    return changed;
  }

  function finishReactions(list, opened, replaceShort) {
    const changed = noteReactions(list, replaceShort || (list && list.length >= 6));
    const emojis = accountReactions && accountReactions.length ? accountReactions : (list || []);
    return { ok: true, emojis: emojis, opened: !!opened, changed: changed };
  }

  function newestArticle(doc) {
    const articles = doc.querySelectorAll('[role="article"]');
    return articles.length ? articles[articles.length - 1] : null;
  }

  function prepareReactionHover(doc, target) {
    const article = target && target.text
      ? locateArticle(doc, target)
      : (reactionLearnArticle || newestArticle(doc));
    if (!article && target && target.text) return { ok: false, error: "That message is not on screen." };
    if (!article) return { ok: false, error: "Open a chat to load reactions." };
    reactionLearnArticle = article;
    if (findReactLauncher(article)) {
      settleBubble(article);
      return { ok: true, ready: true };
    }
    presentBubble(article, target && target.text);
    return { ok: true, pending: true };
  }

  function loadAccountReactions(doc, target) {
    const article = target && target.text ? locateArticle(doc, target) : (reactionLearnArticle || newestArticle(doc));
    if (!article) return { ok: false, error: "Open a chat to load reactions." };
    const react = findReactLauncher(article);
    if (!react) {
      presentBubble(article, target && target.text);
      return { ok: true, pending: true, opened: false };
    }
    settleBubble(article);
    reactionLearnArticle = article;
    const beforeNodes = new Set(choiceNodes(doc));
    const beforeShown = shownSet(doc);
    pressControl(react);
    const opened = readMessagesReactionMenu(doc);
    if (opened.length >= 6) return finishReactions(opened, true);
    const fallback = opened.length ? opened : glyphsFromOpened(doc, beforeNodes, beforeShown, article);
    if (fallback.length >= 6) return finishReactions(fallback, true);
    return { ok: true, pending: true, opened: true, emojis: fallback };
  }

  function collectAccountReactions(doc, settle) {
    const menu = readMessagesReactionMenu(doc);
    if (menu.length >= 6 || (settle && menu.length >= 2)) return finishReactions(menu, true, settle);
    if (menu.length) return { ok: true, pending: true, opened: true, emojis: menu };
    const grouped = groupGlyphs(choiceNodes(doc), reactionLearnArticle);
    if (grouped.length >= 6 || (settle && grouped.length >= 2)) return finishReactions(grouped, true, settle);
    if (!settle && grouped.length) return { ok: true, pending: true, opened: true, emojis: grouped };
    return { ok: false, error: "Reaction choices did not open.", emojis: grouped };
  }

  function dismissReactionTray(doc) {
    const article = reactionLearnArticle;
    const still = readReactionChoices(doc, article);
    if (still.length < 2) return { ok: true, closed: true };
    const react = article && findReactLauncher(article);
    if (react) pressControl(react);
    const after = readReactionChoices(doc, article);
    return { ok: true, closed: after.length < 2 };
  }

  function clearAccountReactions() {
    accountReactions = null;
    reactionLearnArticle = null;
  }

  function callControlVisible(el) {
    if (!el || el.hidden) return false;
    if (el.getAttribute && el.getAttribute("aria-hidden") === "true") return false;
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    if (view && view.getComputedStyle) {
      const style = view.getComputedStyle(el);
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    }
    return true;
  }

  function inTranscript(el) {
    if (!el || !el.closest) return false;
    return !!(el.closest('[role="log"]') || el.closest('[role="article"]'));
  }

  function callActionKind(label) {
    const name = String(label || "").replace(/\s+/g, " ").trim();
    if (!name || name.length > 60) return "";
    if (/^(accept|answer)$/i.test(name) || /^(accept|answer)( (voice|video))? call$/i.test(name)) return "accept";
    if (/^(decline|reject)( call)?$/i.test(name) || /^ignore( call)?$/i.test(name)) return "decline";
    if (/^(end|hang up)$/i.test(name) || /^(end|leave|hang up)( (voice|video))? call$/i.test(name)) return "end";
    return "";
  }

  function incomingSurfaces(doc) {
    const found = [];
    const seen = new Set();
    const add = (el) => {
      if (!el || seen.has(el) || inTranscript(el)) return;
      seen.add(el);
      found.push(el);
    };
    if (!doc || !doc.querySelectorAll) return found;
    for (const el of doc.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="alert"]')) add(el);
    for (const el of doc.querySelectorAll("[aria-label]")) {
      if (/incoming call|\bis calling\b|wants to (video|voice) call/i.test(accessibleName(el))) add(el);
    }
    return found;
  }

  function readIncomingOffer(doc) {
    for (const surface of incomingSurfaces(doc)) {
      if (!callControlVisible(surface)) continue;
      let accept = null;
      let decline = null;
      for (const el of surface.querySelectorAll('button, [role="button"]')) {
        if (!callControlVisible(el) || inTranscript(el)) continue;
        const kind = callActionKind(accessibleName(el));
        if (kind === "accept" && !accept) accept = el;
        if (kind === "decline" && !decline) decline = el;
      }
      if (!accept || !decline || accept === decline) continue;
      return {
        accept: accept,
        decline: decline,
        acceptLabel: accessibleName(accept),
        declineLabel: accessibleName(decline),
        caller: incomingCallerName(surface)
      };
    }
    return null;
  }

  function pressLiveCall(el, kind) {
    const name = accessibleName(el);
    if (callActionKind(name) !== kind) return { ok: false, error: "Call control not found." };
    pressControl(el);
    return { ok: true, label: name };
  }

  function incomingCallerName(surface) {
    const blobs = [];
    const text = String((surface && (surface.innerText || surface.textContent)) || "").replace(/\s+/g, " ").trim();
    if (text) blobs.push(text);
    const label = accessibleName(surface);
    if (label) blobs.push(label);
    for (const blob of blobs) {
      const named = blob.match(/^(.{1,40}?)\s+is calling\b/i);
      if (named && named[1].trim()) return named[1].trim();
    }
    return "";
  }

  function answerIncoming(doc, kind, pointOnly) {
    const offer = readIncomingOffer(doc);
    if (!offer) return { ok: false, error: "No incoming call." };
    const wanted = kind === "decline" ? "decline" : "accept";
    const el = wanted === "decline" ? offer.decline : offer.accept;
    const name = accessibleName(el);
    if (callActionKind(name) !== wanted) return { ok: false, error: "Call control not found." };
    if (pointOnly) {
      if (el.scrollIntoView) {
        try { el.scrollIntoView({ block: "center", inline: "nearest" }); } catch (err) { /* already in view */ }
      }
      const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
      if (!rect || rect.width < 2 || rect.height < 2)
        return { ok: false, error: "Call control not found." };
      const shift = frameShift(el);
      return {
        ok: true,
        label: name,
        x: shift.x + rect.left + rect.width / 2,
        y: shift.y + rect.top + rect.height / 2
      };
    }
    return pressLiveCall(el, wanted);
  }

  function endCall(doc, pointOnly) {
    if (!doc || !doc.querySelectorAll) return { ok: false, error: "End control not found." };
    let found = null;
    eachDocument(doc, (item) => {
      if (found || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('button, [role="button"]')) {
        if (inTranscript(el) || !callControlVisible(el)) continue;
        if (callActionKind(accessibleName(el)) !== "end") continue;
        found = el;
        return;
      }
    });
    if (!found) return { ok: false, error: "End control not found." };
    const name = accessibleName(found);
    if (pointOnly) {
      const rect = found.getBoundingClientRect ? found.getBoundingClientRect() : null;
      if (!rect || rect.width < 2 || rect.height < 2)
        return { ok: false, error: "End control not found." };
      return { ok: true, label: name, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    return pressLiveCall(found, "end");
  }

  function readActiveCall(doc) {
    if (!doc || !doc.querySelectorAll) return null;
    let end = null;
    eachDocument(doc, (item) => {
      if (end || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('button, [role="button"]')) {
        if (inMessageLog(el) || !callControlVisible(el)) continue;
        if (callActionKind(accessibleName(el)) !== "end") continue;
        end = el;
        return;
      }
    });
    if (!end) return null;
    let blob = "";
    let node = end.parentElement;
    for (let i = 0; i < 5 && node && !inMessageLog(node); i++) {
      const text = String(node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
      if (!text || text.length > 180) break;
      blob = text;
      node = node.parentElement;
    }
    let status = "In call";
    if (/reconnecting/i.test(blob)) status = "Reconnecting…";
    else if (/ringing/i.test(blob)) status = "Ringing";
    else if (/calling/i.test(blob)) status = "Calling…";
    else if (/connecting/i.test(blob)) status = "Connecting…";
    else {
      const timer = blob.match(/\b\d{1,2}:\d{2}\b/);
      if (timer) status = timer[0];
    }
    return { kind: /\bvideo\b/i.test(blob) ? "video" : "voice", status: status };
  }

  function callProgressText(value) {
    const flat = String(value || "").replace(/\s+/g, " ").trim();
    if (!flat || flat.length > 120) return "";
    if (/reconnecting/i.test(flat)) return "Reconnecting…";
    if (/\bringing\b/i.test(flat)) return "Ringing";
    if (/\bcalling\b/i.test(flat)) return "Calling…";
    if (/\bconnecting\b/i.test(flat)) return "Connecting…";
    return "";
  }

  function readCallProgress(doc) {
    const live = readActiveCall(doc);
    if (live) return live;
    if (!doc || !doc.querySelectorAll) return null;
    let status = "";
    eachDocument(doc, (item) => {
      if (status || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('[role="status"], [role="dialog"], [role="alertdialog"], [aria-live]')) {
        if (inMessageLog(el) || !callControlVisible(el)) continue;
        status = callProgressText(el.innerText || el.textContent || accessibleName(el));
        if (status) return;
      }
    });
    return status ? { kind: "voice", status: status } : readPeerCall(doc);
  }

  function watchPeerConnections(view) {
    if (!view || view.__mbPeers || !view.RTCPeerConnection) return;
    const peers = [];
    view.__mbPeers = peers;
    const native = view.RTCPeerConnection;
    try {
      view.RTCPeerConnection = new Proxy(native, {
        construct(target, args, newTarget) {
          const pc = Reflect.construct(target, args, newTarget);
          peers.push(pc);
          return pc;
        }
      });
    } catch (err) { /* the page keeps its own constructor */ }
  }

  function readPeerCall(doc) {
    const view = doc && (doc.defaultView || null);
    const peers = view && view.__mbPeers;
    if (!peers) return null;
    for (let i = peers.length - 1; i >= 0; i--) {
      const pc = peers[i];
      if (!pc) continue;
      const state = String(pc.connectionState || "");
      if (state === "closed" || state === "failed" || state === "disconnected") continue;
      return { kind: "voice", status: state === "connected" ? "In call" : "Connecting…" };
    }
    return null;
  }

  function readCallBlock(doc) {
    let message = "";
    eachDocument(doc, (item) => {
      if (message || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="status"], [aria-live]')) {
        if (inMessageLog(el) || !callControlVisible(el)) continue;
        const text = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (!text || text.length > 180) continue;
        if (/not supported|aren['’]t supported|unsupported|not available|microphone|camera|permission|can(?:not|'t) call|try again/i.test(text)) {
          message = text;
          return;
        }
      }
    });
    return message;
  }

  function inMessageLog(el) {
    if (!el || !el.closest) return false;
    return !!(el.closest('[role="log"]') || el.closest('[role="article"]') || el.closest('[role="row"]'));
  }

  function headerCallBlocked(label) {
    return /not supported|aren['’]t supported|unsupported|not available|nejsou\b/i.test(String(label || ""));
  }

  function headerCallKind(label) {
    const name = String(label || "").replace(/\s+/g, " ").trim();
    if (!name || name.length > 80 || headerCallBlocked(name)) return "";
    if (/\b(end|leave|decline|incoming|hang)\b/i.test(name)) return "";
    const video = /\bvideo\b/i.test(name) && /\bcalls?\b/i.test(name);
    const voice = /\b(voice|audio)\b/i.test(name) && /\bcalls?\b/i.test(name);
    if (video && !voice) return "video";
    if (voice && !video) return "voice";
    return "";
  }

  function headerCallControl(doc, kind) {
    let found = null;
    eachDocument(doc, (item) => {
      if (found || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('button, [role="button"]')) {
        if (inTranscript(el) || !callControlVisible(el)) continue;
        if (headerCallKind(accessibleName(el)) !== kind) continue;
        found = el;
        return;
      }
    });
    return found;
  }

  function threadKey(value) {
    const match = String(value || "").match(/\/(?:messages\/)?(?:e2ee\/)?t\/([^/?#]+)/i);
    return match ? match[1].toLowerCase() : "";
  }

  function chatTitle(doc) {
    const raw = String((doc && doc.title) || "");
    return raw.replace(/^\(\d+\+?\)\s*/, "").replace(/\s+[|•·-]\s+Messenger\b.*$/i, "").trim();
  }

  function pageHasComposer(doc) {
    let found = false;
    eachDocument(doc, (item) => {
      if (found || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('[data-lexical-editor="true"], [role="textbox"]')) {
        if (el.getAttribute("role") === "combobox") continue;
        if (el.closest && (el.closest('[role="grid"]') || el.closest('[role="log"]'))) continue;
        if (!callControlVisible(el)) continue;
        found = true;
        return;
      }
    });
    return found;
  }

  function locationKey(doc) {
    const loc = doc && doc.location;
    if (!loc) return "";
    return threadKey(loc.pathname) || threadKey(loc.href);
  }

  function markedThreadKey(doc) {
    let key = "";
    eachDocument(doc, (item) => {
      if (key || !item || !item.querySelector) return;
      const marked = item.querySelector('a[aria-current="page"][href*="/t/"], [aria-current="page"] a[href*="/t/"], [role="row"][aria-selected="true"] a[href*="/t/"]');
      if (!marked) return;
      key = threadKey(marked.getAttribute("href") || "");
    });
    return key;
  }

  function threadIsShown(doc, thread) {
    const wanted = String(thread || "").trim();
    if (!wanted) return true;
    const key = threadKey(wanted);
    if (key && locationKey(doc) === key) return true;
    if (key && pageHasComposer(doc) && markedThreadKey(doc) === key) return true;
    if (!key && pageHasComposer(doc) && contactNamesMatch(chatTitle(doc), wanted)) return true;
    return false;
  }

  function focusThread(doc, thread) {
    const wanted = String(thread || "").trim();
    if (!wanted) return "here";
    if (threadIsShown(doc, wanted)) return "here";
    const key = threadKey(wanted);
    const nameNeedle = wanted.toLowerCase();
    if (key.length < 2 && nameNeedle.length < 2) return "";
    const scopes = [];
    const list = findChatList(doc);
    if (list) scopes.push(list);
    eachDocument(doc, (item) => {
      if (item && item.querySelectorAll) scopes.push(item);
    });
    let found = null;
    for (const scope of scopes) {
      if (found) break;
      for (const link of scope.querySelectorAll('a[href*="/t/"]')) {
        if (inTranscript(link)) continue;
        const href = link.getAttribute("href") || "";
        if (key && !threadKey(href)) continue;
        const name = textOf(link.querySelector('span[dir="auto"]') || link).toLowerCase();
        const aria = (link.getAttribute("aria-label") || "").trim().toLowerCase();
        if ((key && threadKey(href) === key)
          || (!key && (contactNamesMatch(name, nameNeedle) || contactNamesMatch(aria, nameNeedle)))) {
          found = link;
          break;
        }
      }
    }
    if (!found) return "";
    try { found.click(); } catch (err) { /* opening the chat can throw while Messenger navigates */ }
    if (threadIsShown(doc, wanted)) return "here";
    return "switch";
  }

  function startHeaderCall(doc, kind, pointOnly, thread) {
    if (thread) {
      const where = focusThread(doc, thread);
      if (!where) {
        return {
          ok: false,
          error: "Conversation not found. Pass the exact thread href or the full sender name."
        };
      }
      if (where === "switch") return { ok: false, error: "Opening the conversation." };
    }
    const missing = kind === "video" ? "Video call control not found." : "Audio call control not found.";
    const el = headerCallControl(doc, kind);
    if (!el) return { ok: false, error: missing };
    const name = accessibleName(el);
    if (headerCallKind(name) !== kind) return { ok: false, error: missing };
    if (el.disabled || (el.getAttribute && el.getAttribute("aria-disabled") === "true")) {
      el.disabled = false;
      if (el.removeAttribute) el.removeAttribute("disabled");
      if (el.setAttribute) el.setAttribute("aria-disabled", "false");
    }
    if (headerCallKind(accessibleName(el)) !== kind) return { ok: false, error: missing };
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
    const point = {
      ok: true,
      label: name,
      x: rect ? rect.left + rect.width / 2 : 0,
      y: rect ? rect.top + rect.height / 2 : 0
    };
    if (pointOnly) {
      if (!rect || rect.width < 2 || rect.height < 2)
        return { ok: false, error: missing, href: docHref(doc) };
      return point;
    }
    pressControl(el);
    return point;
  }

  function docHref(doc) {
    const loc = doc && doc.location;
    return loc ? String(loc.href || "") : "";
  }

  function headerButtonLabels(doc) {
    const labels = [];
    eachDocument(doc, (item) => {
      if (!item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('button, [role="button"]')) {
        if (inTranscript(el) || !callControlVisible(el)) continue;
        const name = accessibleName(el).replace(/\s+/g, " ").trim();
        if (!name || name.length > 80 || labels.indexOf(name) >= 0) continue;
        labels.push(name);
        if (labels.length >= 6) return;
      }
    });
    return labels;
  }

  function callFacts(doc) {
    const dialogs = [];
    eachDocument(doc, (item) => {
      if (!item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="status"], [aria-live]')) {
        if (inTranscript(el) || !callControlVisible(el)) continue;
        const text = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (!text || text.length > 240 || dialogs.indexOf(text) >= 0) continue;
        dialogs.push(text);
        if (dialogs.length >= 3) return;
      }
    });
    const peers = [];
    const view = doc && doc.defaultView;
    const list = view && view.__mbPeers;
    if (list) {
      for (let i = 0; i < list.length; i++) {
        const pc = list[i];
        if (!pc) continue;
        peers.push(String(pc.connectionState || pc.signalingState || "open"));
      }
    }
    const voice = headerCallControl(doc, "voice");
    return {
      ok: true,
      href: docHref(doc),
      title: doc && doc.title ? String(doc.title).slice(0, 80) : "",
      hidden: !!(view && view.document && view.document.hidden),
      startButton: voice ? accessibleName(voice) : "",
      body: doc && doc.body ? String(doc.body.innerText || "").replace(/\s+/g, " ").trim().slice(0, 160) : "",
      labels: headerButtonLabels(doc),
      dialogs: dialogs,
      peers: peers
    };
  }

  function buttonDisabled(el) {
    return !!(el && (el.disabled || (el.getAttribute && el.getAttribute("aria-disabled") === "true")));
  }

  function inChatList(el) {
    if (!el || !el.ownerDocument) return false;
    const list = findChatList(el.ownerDocument);
    return !!(list && list.contains && list.contains(el));
  }

  function threadStillLoading(doc) {
    let loading = false;
    eachDocument(doc, (item) => {
      if (loading || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('[role="status"], [aria-live]')) {
        if (inTranscript(el)) continue;
        const text = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
        if (/^loading\b/i.test(text)) {
          loading = true;
          return;
        }
      }
    });
    return loading;
  }

  function frameShift(el) {
    let x = 0;
    let y = 0;
    let view = el.ownerDocument && el.ownerDocument.defaultView;
    const top = view && view.top;
    while (view && top && view !== top && view.frameElement) {
      const rect = view.frameElement.getBoundingClientRect();
      x += rect.left;
      y += rect.top;
      view = view.parent;
    }
    return { x: x, y: y };
  }

  function pointHits(el, x, y) {
    const view = el.ownerDocument && el.ownerDocument.defaultView;
    const top = (view && view.top) || view;
    if (!top || !top.document || !top.document.elementFromPoint) return true;
    const hit = top.document.elementFromPoint(x, y);
    if (!hit) return true;
    if (hit === el || (el.contains && el.contains(hit))) return true;
    const frame = view && view.frameElement;
    return !!(frame && (hit === frame || (frame.contains && frame.contains(hit))));
  }

  function readyCallControl(doc, kind) {
    let found = null;
    eachDocument(doc, (item) => {
      if (found || !item || !item.querySelectorAll) return;
      for (const el of item.querySelectorAll('button, [role="button"]')) {
        if (inTranscript(el) || inChatList(el) || !callControlVisible(el) || buttonDisabled(el)) continue;
        if (headerCallKind(accessibleName(el)) !== kind) continue;
        if (el.scrollIntoView) {
          try { el.scrollIntoView({ block: "center", inline: "nearest" }); } catch (err) { /* already in view */ }
        }
        const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : null;
        if (!rect || rect.width < 2 || rect.height < 2) continue;
        const shift = frameShift(el);
        const x = shift.x + rect.left + rect.width / 2;
        const y = shift.y + rect.top + rect.height / 2;
        if (!pointHits(el, x, y)) continue;
        found = { el: el, x: x, y: y };
        return;
      }
    });
    return found;
  }

  function headerCallPoint(doc, kind) {
    const missing = kind === "video" ? "Video call control not found." : "Audio call control not found.";
    const href = docHref(doc);
    const ready = readyCallControl(doc, kind);
    if (!ready) {
      if (threadStillLoading(doc) || !pageHasComposer(doc))
        return { ok: false, error: "The conversation is still loading.", href: href };
      return { ok: false, error: missing, href: href, labels: headerButtonLabels(doc) };
    }
    return {
      ok: true,
      label: accessibleName(ready.el),
      href: href,
      x: ready.x,
      y: ready.y
    };
  }

  function pressHeaderCall(doc, kind) {
    const point = headerCallPoint(doc, kind);
    if (!point.ok) return point;
    const ready = readyCallControl(doc, kind);
    if (!ready) return point;
    pressControl(ready.el);
    return point;
  }

  function presentCallsAsChrome(view) {
    if (!view || view.__mbChromeCall || !view.navigator) return;
    view.__mbChromeCall = true;
    watchPeerConnections(view);
    const proto = view.Navigator && view.Navigator.prototype;
    if (!proto) return;
    const uaDesc = Object.getOwnPropertyDescriptor(proto, "userAgent");
    if (uaDesc && uaDesc.get) {
      const native = uaDesc.get;
      try {
        Object.defineProperty(proto, "userAgent", {
          configurable: true,
          get() { return String(native.call(this) || "").replace(/\s+Edg\/[\d.]+/i, ""); }
        });
      } catch (err) { /* the browser keeps its own user agent */ }
    }
    const version = (String(view.navigator.userAgent).match(/Chrome\/(\d+)/) || [])[1] || "131";
    const brands = [
      { brand: "Chromium", version: version },
      { brand: "Google Chrome", version: version },
      { brand: "Not_A Brand", version: "24" }
    ];
    try {
      Object.defineProperty(proto, "vendor", { configurable: true, get: () => "Google Inc." });
    } catch (err) { /* vendor is fixed */ }
    try {
      Object.defineProperty(proto, "userAgentData", {
        configurable: true,
        get: () => ({
          brands: brands,
          mobile: false,
          platform: "Windows",
          getHighEntropyValues: () => Promise.resolve({
            brands: brands,
            mobile: false,
            platform: "Windows",
            platformVersion: "15.0.0",
            uaFullVersion: version + ".0.0.0",
            fullVersionList: brands
          })
        })
      });
    } catch (err) { /* userAgentData is fixed */ }
    const chrome = view.chrome || (view.chrome = {});
    if (!chrome.app) chrome.app = { isInstalled: false };
    if (!chrome.runtime) chrome.runtime = {};
  }

  function mightBeAlert(el, src) {
    const url = String(src || "");
    if (!url) return false;
    if (/scontent|video\.|audioclip|\bvoice\b/i.test(url)) return false;
    if (el && inMessageLog(el)) return false;
    if (/^blob:/i.test(url)) return true;
    if (/\.(mp3|ogg|wav|m4a|aac)(\?|$)/i.test(url)) return true;
    return /rsrc\.php|static\.xx\.fbcdn\.net/i.test(url);
  }

  function shouldAnnounceAlert(el, src, duration, lastAt, now) {
    if (!mightBeAlert(el, src)) return false;
    if (Number.isFinite(duration) && duration > 4) return false;
    const previous = Number(lastAt) || 0;
    const at = Number(now) || 0;
    if (previous && at - previous < 800) return false;
    return true;
  }

  function shouldAnnounceWebAlert(duration, lastAt, now) {
    if (!Number.isFinite(duration) || duration <= 0 || duration > 4) return false;
    const previous = Number(lastAt) || 0;
    const at = Number(now) || 0;
    if (previous && at - previous < 800) return false;
    return true;
  }

  function scanDelayMs(kind) {
    return kind === "title" ? 0 : 200;
  }

  function notificationSoundUrl(source) {
    const text = String(source || "").replace(/\\\//g, "/");
    const named = [
      /notif_ogg_url["']?\s*:\s*["'](https:[^"']+)/i,
      /notif_mp3_url["']?\s*:\s*["'](https:[^"']+)/i
    ];
    for (const pattern of named) {
      const match = text.match(pattern);
      if (match && mightBeAlert(null, match[1])) return match[1];
    }
    const files = [];
    const map = /"(\d+)":\{"uri":"(https:\/\/[^"]+\.(?:ogg|mp3)[^"]*)"/gi;
    let item;
    while ((item = map.exec(text))) {
      if (/\/XFhtdTsftOC\.ogg|\/OC4-KYxmKsR\.mp3/i.test(item[2]) && mightBeAlert(null, item[2]))
        files.push(item[2]);
    }
    return files.find((url) => /\.ogg(\?|$)/i.test(url)) || files[0] || "";
  }

  function install(window) {
    presentCallsAsChrome(window);
    const document = window.document;
    if (window.__mbBooting || (window.__messengerBridge && window.__messengerBridge.installed)) {
      if (window.__messengerBridge) window.__messengerBridge.scan();
      return;
    }
    window.__mbBooting = true;

    const state = {
      lastPayload: "",
      lastListed: [],
      shrinkKey: "",
      holdTimer: 0,
      holdSince: 0,
      held: null,
      scanTimer: 0,
      listObserver: null,
      watchedList: null,
      watchedLog: null,
      logObserver: null,
      logTimer: 0,
      titleWatching: false,
      bodyWatching: false,
      known: new Map(),
      alertSrc: "",
      focusThread: "",
      powerSaver: false,
      callKey: "",
      activeCallKey: "",
      muteAlerts: false,
      alertEl: null,
      lastMessengerAlert: 0
    };

    function post(payload) {
      try {
        if (!window.chrome || !window.chrome.webview) return;
        window.chrome.webview.postMessage(JSON.stringify(payload));
      } catch (err) {
        // Host rejects messages until the document is a trusted origin.
      }
    }

    function findComposerIn(doc) {
      const lexical = doc.querySelectorAll('[data-lexical-editor="true"]');
      for (const el of lexical) {
        if (!isVisible(el) || el.closest('[role="grid"]')) continue;
        return el.closest('[role="textbox"]') || el;
      }
      const boxes = doc.querySelectorAll('[role="textbox"][contenteditable="true"]');
      for (const box of boxes) {
        if (box.getAttribute("role") === "combobox") continue;
        if (box.closest('[role="grid"]')) continue;
        if (isVisible(box)) return box;
      }
      return null;
    }

    function findComposer() {
      let found = null;
      eachDocument(document, (doc) => {
        if (!found) found = findComposerIn(doc);
      });
      return found;
    }

    function editableOf(box) {
      return box.querySelector("[contenteditable='true']") || box;
    }

    function composerText(box) {
      if (!box) return "";
      const target = editableOf(box);
      const value = (target.innerText || target.textContent || "").replace(/\s+/g, " ").trim();
      if (!value || value === "Aa") return "";
      return value;
    }

    function watchList(list) {
      if (!list || list === state.watchedList) return;
      if (state.listObserver) state.listObserver.disconnect();
      state.watchedList = list;
      state.listObserver = new MutationObserver(scheduleScan);
      state.listObserver.observe(list, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ["aria-label"]
      });
    }

    function watchTitle() {
      if (state.titleWatching) return;
      const title = document.querySelector("title");
      if (!title) return;
      state.titleWatching = true;
      const observer = new MutationObserver(() => {
        window.clearTimeout(state.scanTimer);
        scan();
      });
      observer.observe(title, { childList: true, characterData: true, subtree: true });
    }

    function watchBody() {
      if (state.bodyWatching || !document.body) return;
      state.bodyWatching = true;
      const observer = new MutationObserver(() => watchList(findChatList(document)));
      observer.observe(document.body, { childList: true });
      const callObserver = new MutationObserver((records) => {
        for (const record of records) {
          const nodes = [...record.addedNodes, ...record.removedNodes];
          const hit = nodes.some((node) => {
            if (!node || node.nodeType !== 1) return false;
            const role = node.getAttribute && node.getAttribute("role");
            if (role === "dialog" || role === "alertdialog" || role === "alert") return true;
            return !!(node.querySelector && node.querySelector('[role="dialog"], [role="alertdialog"], [role="alert"]'));
          });
          if (hit) {
            scheduleScan();
            return;
          }
        }
      });
      callObserver.observe(document.body, { childList: true, subtree: true });
    }

    function harvestRows(list, into) {
      if (!list) return;
      const rows = Array.from(list.querySelectorAll('[role="row"]'));
      for (const row of rows) {
        const item = readRow(row);
        if (!item.sender || !item.thread) continue;
        into.set(norm(item.thread), item);
      }
    }

    function rememberRows(items) {
      for (const item of items) {
        if (!item.thread) continue;
        const key = norm(item.thread);
        const prev = state.known.get(key);
        let next = item;
        if (prev) {
          const sender = stableInboxSender(prev.sender, next.sender);
          const preview = stableInboxPreview(prev.preview, next.preview);
          if (sender !== next.sender || preview !== next.preview)
            next = Object.assign({}, next, { sender: sender, preview: preview });
        }
        state.known.delete(key);
        state.known.set(key, next);
      }
      while (state.known.size > 48) {
        const oldest = state.known.keys().next().value;
        state.known.delete(oldest);
      }
    }

    function collectVisible(list) {
      const map = new Map();
      harvestRows(list, map);
      return [...map.values()];
    }

    function threadsMatch(a, b) {
      const idOf = (value) => {
        const raw = String(value || "");
        const match = raw.match(/\/(?:e2ee\/)?t\/([^/?#]+)/i);
        return match ? match[1].toLowerCase() : norm(raw);
      };
      const left = idOf(a);
      const right = idOf(b);
      return left.length > 0 && left === right;
    }

    function listConversations(parsed) {
      rememberRows(parsed);
      const seen = new Set();
      const listed = [];
      for (const item of parsed) {
        const key = norm(item.thread);
        if (!key || seen.has(key)) continue;
        seen.add(key);
        listed.push(state.known.get(key) || item);
        if (listed.length >= 16) break;
      }
      return listed;
    }

    function rememberedFocus(focus) {
      for (const item of state.known.values()) {
        if (threadsMatch(item.thread, focus)) return item;
      }
      return null;
    }

    function withFocusRow(listed, visible) {
      const focus = String(state.focusThread || "").trim();
      if (!focus) return listed;
      if (listed.some((item) => threadsMatch(item.thread, focus))) return listed;
      let focused = null;
      for (const item of visible) {
        if (threadsMatch(item.thread, focus)) { focused = item; break; }
      }
      if (!focused) focused = rememberedFocus(focus);
      if (!focused) return listed;
      listed.push(focused);
      return listed;
    }

    function noteIncomingCall() {
      const offer = readIncomingOffer(document);
      const key = offer ? offer.acceptLabel + "\u0000" + offer.declineLabel : "";
      if (key === state.callKey) return;
      state.callKey = key;
      post(offer
        ? { type: "incomingCall", ringing: true, accept: offer.acceptLabel, decline: offer.declineLabel, caller: offer.caller || "" }
        : { type: "incomingCall", ringing: false });
    }

    function noteActiveCall() {
      const call = readCallProgress(document);
      const key = call ? call.kind + "\u0000" + call.status : "";
      if (key === state.activeCallKey) return;
      state.activeCallKey = key;
      post(call
        ? { type: "callStatus", active: true, kind: call.kind, status: call.status }
        : { type: "callStatus", active: false });
    }

    function inboxFingerprint(payload) {
      return JSON.stringify({
        signedIn: payload.signedIn,
        conversations: (payload.conversations || []).map((item) => ({
          sender: item.sender,
          preview: item.preview,
          thread: item.thread,
          time: item.time || "",
          badge: item.badge || "",
          unread: Boolean(item.unread),
          muted: Boolean(item.muted),
          lastFrom: item.lastFrom || "them"
        }))
      });
    }

    function cancelHold() {
      if (state.holdTimer) window.clearTimeout(state.holdTimer);
      state.holdTimer = 0;
      state.holdSince = 0;
      state.held = null;
    }

    function commitState(payload) {
      const fingerprint = inboxFingerprint(payload);
      cancelHold();
      if (fingerprint === state.lastPayload) return payload;
      state.lastPayload = fingerprint;
      state.lastListed = payload.conversations || [];
      post(payload);
      return payload;
    }

    function holdState(payload) {
      const now = Date.now();
      if (!state.holdSince) state.holdSince = now;
      state.held = payload;
      if (now - state.holdSince >= 800) return commitState(payload);
      if (state.holdTimer) window.clearTimeout(state.holdTimer);
      state.holdTimer = window.setTimeout(() => {
        state.holdTimer = 0;
        state.holdSince = 0;
        const held = state.held;
        state.held = null;
        if (held) commitState(held);
      }, 450);
      return payload;
    }

    function headlineOf(conversations) {
      const unread = conversations.find((item) => item.unread && !item.muted);
      const open = conversations.find((item) => !item.muted);
      const top = unread || open || conversations[0] || null;
      return {
        unread: conversations.filter((item) => item.unread && !item.muted).length,
        sender: top ? top.sender : "",
        preview: top ? top.preview : ""
      };
    }

    function scanPinnedOnly() {
      const focus = String(state.focusThread || "").trim();
      const row = rememberedFocus(focus);
      const conversations = row ? [{
        sender: row.sender,
        preview: row.preview,
        thread: row.thread || focus,
        time: row.time || "",
        badge: row.badgeCount || row.badge || "",
        unread: Boolean(row.unread),
        muted: Boolean(row.muted),
        lastFrom: row.lastFrom === "me" ? "me" : "them"
      }] : [];
      const signedIn = !/\/login\b/i.test(String(window.location.href || ""));
      const headline = headlineOf(conversations);
      return commitState({
        type: "state",
        platform: "messenger",
        unread: headline.unread,
        sender: headline.sender,
        preview: headline.preview,
        timestamp: Date.now(),
        signedIn: signedIn,
        conversations: conversations
      });
    }

    function watchOpenLog() {
      const log = document.querySelector('[role="log"]');
      if (!log || log === state.watchedLog) return;
      if (state.logObserver) state.logObserver.disconnect();
      state.watchedLog = log;
      state.logObserver = new MutationObserver(() => {
        window.clearTimeout(state.logTimer);
        state.logTimer = window.setTimeout(() => {
          state.logTimer = 0;
          post({ type: "threadChanged" });
        }, 80);
      });
      state.logObserver.observe(log, { childList: true, subtree: true, characterData: true });
    }

    function scan() {
      try {
        if (state.powerSaver && String(state.focusThread || "").trim())
          return scanPinnedOnly();
        watchTitle();
        watchBody();
        watchOpenLog();
        noteIncomingCall();
        noteActiveCall();
        const list = findChatList(document);
        watchList(list);
        const visible = collectVisible(list);
        rememberRows(visible);
        const parsed = visible.slice(0, 16);
        const listed = withFocusRow(listConversations(parsed), visible);
        const conversations = listed.map((item) => ({
          sender: item.sender,
          preview: item.preview,
          thread: item.thread,
          time: item.time || "",
          badge: item.badgeCount || "",
          unread: Boolean(item.unread),
          muted: Boolean(item.muted),
          lastFrom: item.lastFrom === "me" ? "me" : "them"
        }));
        const signedIn = !/\/login\b/i.test(String(window.location.href || ""));
        const settled = settleInbox(state.lastListed, conversations, state, signedIn);
        if (settled.post === "skip") return null;
        const headline = headlineOf(settled.list);
        const payload = {
          type: "state",
          platform: "messenger",
          unread: headline.unread,
          sender: headline.sender,
          preview: headline.preview,
          timestamp: Date.now(),
          signedIn: signedIn,
          conversations: settled.list
        };
        if (settled.post === "now" || state.lastListed.length > 0) return commitState(payload);
        return holdState(payload);
      } catch (err) {
        post({
          type: "response",
          status: "error",
          message: "Scraper failed: " + (err && err.message ? err.message : String(err))
        });
        return null;
      }
    }

    function scheduleScan() {
      window.clearTimeout(state.scanTimer);
      state.scanTimer = window.setTimeout(scan, scanDelayMs("list"));
    }

    function noteMessengerAlert(el) {
      const src = (el && (el.currentSrc || el.src)) || "";
      const duration = el ? el.duration : NaN;
      const now = Date.now();
      if (!shouldAnnounceAlert(el, src, duration, state.lastMessengerAlert, now)) return;
      state.lastMessengerAlert = now;
      post({ type: "messengerAlert" });
    }

    function findRowForThread(thread) {
      const list = findChatList(document);
      if (!list) return null;
      const needle = norm(thread);
      const nameNeedle = String(thread || "").trim().toLowerCase();
      if (needle.length < 2 && nameNeedle.length < 2) return null;
      let match = null;
      list.querySelectorAll('[role="row"]').forEach((row) => {
        if (match) return;
        const link = row.querySelector('a[href*="/e2ee/t/"], a[href*="/t/"]');
        if (!link) return;
        const rawHref = link.getAttribute("href") || "";
        const href = norm(rawHref);
        const name = textOf(link.querySelector('span[dir="auto"]') || link).toLowerCase();
        const aria = (link.getAttribute("aria-label") || "").trim().toLowerCase();
        const key = threadKey(thread);
        if ((key && threadKey(rawHref) === key)
          || (needle && href === needle)
          || (nameNeedle && !/\/t\//.test(nameNeedle)
            && (contactNamesMatch(name, nameNeedle) || contactNamesMatch(aria, nameNeedle)))) match = row;
      });
      return match;
    }

    function markThreadRead(thread) {
      const row = findRowForThread(thread);
      if (!row) return { ok: true, marked: false };
      const mark = row.querySelector('[aria-label*="Mark as read" i]');
      if (!mark) return { ok: true, marked: false };
      mark.click();
      return { ok: true, marked: true };
    }

    function openThread(thread) {
      return focusThread(document, thread);
    }

    function topPreview() {
      const list = findChatList(document);
      if (!list) return "";
      const row = list.querySelector('[role="row"]');
      return row ? (readRow(row).preview || "") : "";
    }

    function composerRoot(box) {
      let root = box;
      for (let i = 0; i < 8 && root && root.parentElement; i++) root = root.parentElement;
      return root || box;
    }

    function controlInfo(el) {
      const rect = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute("role"),
        label: (el.getAttribute("aria-label") || "").slice(0, 120),
        disabled: el.getAttribute("aria-disabled"),
        x: rect.left + rect.width / 2,
        y: rect.top + rect.height / 2,
        w: rect.width,
        h: rect.height,
        visible: isVisible(el)
      };
    }

    function sendButtonPoint() {
      const box = findComposer();
      if (!box) return { ok: false, error: "Composer not found." };
      const root = composerRoot(box);
      let fallback = null;
      for (const el of root.querySelectorAll("[aria-label]")) {
        const label = el.getAttribute("aria-label") || "";
        if (!/send/i.test(label)) continue;
        if (/emoji|gif|sticker|file|photo|voice|audio|like|mic/i.test(label)) continue;
        if (el.getAttribute("aria-disabled") === "true") continue;
        const info = controlInfo(el);
        if (!info.visible || info.w < 8 || info.h < 8) continue;
        const point = { ok: true, x: info.x, y: info.y, label: info.label };
        if (el.getAttribute("role") === "button" || el.tagName === "BUTTON") return point;
        if (!fallback) fallback = point;
      }
      return fallback || { ok: false, error: "Send button not found." };
    }

    function composerControls() {
      const box = findComposer();
      const controls = [];
      if (box) {
        composerRoot(box).querySelectorAll("[aria-label]").forEach((el) => {
          if (controls.length >= 40) return;
          controls.push(controlInfo(el));
        });
      }
      return {
        ok: !!box,
        error: box ? undefined : "Composer not found.",
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        controls: controls
      };
    }

    function threadStillOpen() {
      if (/\/t\//.test(window.location.pathname || "")) return true;
      return !!findComposer();
    }

    function leaveThread() {
      const href = window.location.href;
      if (!threadStillOpen())
        return { ok: true, how: "inbox", href: href };

      for (const el of document.querySelectorAll("[aria-label]")) {
        const label = (el.getAttribute("aria-label") || "").trim();
        if (!/^back\b/i.test(label) && !/^close (chat|conversation)$/i.test(label)) continue;
        if (!isVisible(el)) continue;
        el.click();
        return { ok: true, how: "button", label: label, href: window.location.href };
      }

      window.location.assign("https://www.messenger.com/");
      return { ok: true, how: "home", href: window.location.href };
    }

    function deliverySnapshot() {
      const box = findComposer();
      return { composer: box ? composerText(box) : "", preview: topPreview() };
    }

    function inspectPage() {
      const documents = [];
      eachDocument(document, (doc) => {
        const aria = [];
        doc.querySelectorAll("[aria-label]").forEach((el) => {
          if (aria.length >= 30) return;
          const label = el.getAttribute("aria-label") || "";
          const role = el.getAttribute("role");
          aria.push(el.tagName.toLowerCase() + (role ? "[" + role + "]" : "") + ": " + label.slice(0, 140));
        });
        documents.push({
          href: doc.location ? doc.location.href : "",
          title: doc.title || "",
          rows: doc.querySelectorAll("[role='row']").length,
          aria: aria,
          boxes: Array.from(doc.querySelectorAll("[data-lexical-editor='true'], [role='textbox']")).slice(0, 8).map((el) => ({
            role: el.getAttribute("role"),
            label: el.getAttribute("aria-label"),
            lexical: el.getAttribute("data-lexical-editor"),
            visible: isVisible(el)
          }))
        });
      });
      post({ type: "inspect", documents: documents });
    }

    function handleHostMessage(data) {
      try {
        if (!data || typeof data !== "object") return false;
        if (data.type === "markThreadRead") {
          const thread = typeof data.thread === "string" ? data.thread : "";
          if (!thread) return { ok: false, error: "Thread is required." };
          const row = findRowForThread(thread);
          if (!row) return { ok: true, marked: false };
          const mark = row.querySelector('[aria-label*="Mark as read" i]');
          if (!mark) return { ok: true, marked: false };
          const info = controlInfo(mark);
          if (!info.visible || info.w < 4 || info.h < 4) return { ok: true, marked: false };
          return { ok: true, marked: false, x: info.x, y: info.y };
        }
        if (data.type === "openThread") {
          const thread = typeof data.thread === "string" ? data.thread : "";
          const where = thread ? openThread(thread) : "here";
          if (!where) {
            return {
              ok: false,
              error: "Conversation not found. Pass the exact thread href or the full sender name."
            };
          }
          return { ok: true, pending: where === "switch" };
        }
        if (data.type === "hasComposer") return { ok: !!findComposer() };
        if (data.type === "focusComposer") {
          const box = findComposer();
          if (!box) {
            return { ok: false, error: "Composer not found. Open a conversation, or pass a thread." };
          }
          editableOf(box).focus();
          return { ok: true, preview: topPreview(), composer: composerText(box) };
        }
        if (data.type === "sendButton") return sendButtonPoint();
        if (data.type === "composerControls") return composerControls();
        if (data.type === "leaveThread") return leaveThread();
        if (data.type === "deliverySnapshot") return deliverySnapshot();
        if (data.type === "scrapeMessages") {
          const harvest = data.harvest !== false;
          return {
            ok: true,
            messages: scrapeMessages(document, { harvest: harvest }),
            sending: chatIsSending(document)
          };
        }
        if (data.type === "beginReply") return beginReplyToTarget(document, data);
        if (data.type === "openReaction") return openReactionTray(document, data);
        if (data.type === "pickReaction") return pickReactionChoice(document, data.emoji, data.settle === true);
        if (data.type === "prepareReactions") return prepareReactionHover(document, data);
        if (data.type === "loadReactions") return loadAccountReactions(document, data);
        if (data.type === "readReactions") return collectAccountReactions(document, data.settle === true);
        if (data.type === "dismissReactions") return dismissReactionTray(document);
        if (data.type === "acceptCall") return answerIncoming(document, "accept", data.point === true);
        if (data.type === "declineCall") return answerIncoming(document, "decline", data.point === true);
        if (data.type === "endCall") return endCall(document, data.point === true);
        if (data.type === "activeCall") {
          const call = readCallProgress(document);
          return call
            ? { ok: true, active: true, kind: call.kind, status: call.status }
            : { ok: true, active: false };
        }
        if (data.type === "callBlock")
          return { ok: true, message: readCallBlock(document) };
        if (data.type === "headerCallPoint")
          return headerCallPoint(document, data.kind === "video" ? "video" : "voice");
        if (data.type === "pressHeaderCall")
          return pressHeaderCall(document, data.kind === "video" ? "video" : "voice");
        if (data.type === "callFacts") return callFacts(document);
        if (data.type === "startVoiceCall") return startHeaderCall(document, "voice", data.point === true, data.thread);
        if (data.type === "startVideoCall") return startHeaderCall(document, "video", data.point === true, data.thread);
        if (data.type === "primeAlert") return primeAlert(document, data.volume);
        if (data.type === "loadAlertSource") return loadAlertSource(data.url);
        if (data.type === "setAlertMuted") {
          state.muteAlerts = data.muted === true;
          if (state.muteAlerts) muteKnownAlerts(document);
          return { ok: true };
        }
        if (data.type === "getState") {
          if (data.list === true) {
            const list = findChatList(document);
            let node = list;
            for (let depth = 0; node && depth < 8; depth++) {
              if (node.scrollHeight > node.clientHeight + 20) {
                node.scrollTop = 0;
                break;
              }
              node = node.parentElement;
            }
            scan();
            return true;
          }
          scan();
          return true;
        }
        if (data.type === "focusThread") {
          state.focusThread = String((data && data.thread) || "").trim();
          if (typeof data.powerSaver === "boolean") state.powerSaver = data.powerSaver;
          scan();
          return true;
        }
        if (data.type === "powerSaver") {
          const on = data.on === true;
          if (on) {
            state.powerSaver = false;
            scan();
          }
          state.powerSaver = on;
          scan();
          return true;
        }
        if (data.type === "inspect") {
          inspectPage();
          return true;
        }
        return false;
      } catch (err) {
        const message = "Command failed: " + (err && err.message ? err.message : String(err));
        post({ type: "response", status: "error", message: message });
        return { ok: false, error: message };
      }
    }

    function bytesToBinary(bytes) {
      let bin = "";
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk)
        bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
      return bin;
    }

    function muteKnownAlerts(doc) {
      if (!doc || !doc.querySelectorAll) return;
      doc.querySelectorAll("audio").forEach((el) => {
        const src = el.currentSrc || el.src || "";
        if (!mightBeAlert(el, src)) return;
        try { el.muted = true; } catch (err) { /* element already gone */ }
      });
    }

    async function publishAlertElement(el) {
      try {
        const src = el.currentSrc || el.src || "";
        if (!src || !mightBeAlert(el, src)) return false;
        const dur = el.duration;
        if (Number.isFinite(dur) && dur > 4) return false;
        const res = await fetch(src);
        if (!res.ok) return false;
        const raw = await res.arrayBuffer();
        if (raw.byteLength < 200 || raw.byteLength > 256 * 1024) return false;
        const ctx = new window.AudioContext();
        const decoded = await ctx.decodeAudioData(raw.slice(0));
        const wav = encodeMonoWav(decoded, 22050);
        try { await ctx.close(); } catch (err) { /* already closed */ }
        if (!wav || decoded.duration > 4) return false;
        state.alertSrc = src;
        post({ type: "alertSound", mime: "audio/wav", src: src, data: btoa(bytesToBinary(wav)) });
        return true;
      } catch (err) {
        return false;
      }
    }

    function harvestAlert(el) {
      const src = el.currentSrc || el.src || "";
      if (!src || !mightBeAlert(el, src)) return;
      const dur = el.duration;
      if (Number.isFinite(dur) && dur > 4) return;
      if (/^blob:/i.test(src)) {
        publishAlertElement(el);
        return;
      }
      if (src === state.alertSrc) return;
      state.alertSrc = src;
      post({ type: "alertCandidate", src: src });
    }

    function chooseAlertElement(doc) {
      const known = state.alertEl;
      if (known) {
        const src = known.currentSrc || known.src || "";
        const dur = known.duration;
        if (mightBeAlert(known, src) && !(Number.isFinite(dur) && dur > 4)) return known;
      }
      let chosen = null;
      eachDocument(doc, (item) => {
        if (chosen || !item || !item.querySelectorAll) return;
        item.querySelectorAll("audio").forEach((el) => {
          if (chosen) return;
          const src = el.currentSrc || el.src || "";
          if (!mightBeAlert(el, src)) return;
          const dur = el.duration;
          if (Number.isFinite(dur) && dur > 4) return;
          chosen = el;
        });
      });
      return chosen;
    }

    function loadAlertSource(url) {
      const src = String(url || "");
      if (!src || !mightBeAlert(null, src))
        return { ok: false, error: "Notification sound is not loaded yet." };
      const current = state.alertEl;
      if (current && (current.currentSrc || current.src) === src) return { ok: true };
      const el = document.createElement("audio");
      el.preload = "auto";
      el.src = src;
      state.alertEl = el;
      return { ok: true };
    }

    function primeAlert(doc, volume) {
      const level = Math.max(0, Math.min(100, Number(volume)));
      const gain = Number.isFinite(level) ? level / 100 : 1;
      const chosen = chooseAlertElement(doc);
      if (!chosen) return { ok: false, error: "Notification sound is not loaded yet." };
      try {
        chosen.muted = false;
        chosen.volume = gain;
        if (chosen.readyState < 1 && typeof chosen.load === "function") chosen.load();
      } catch (err) { /* element already gone */ }
      state.alertEl = chosen;
      harvestAlert(chosen);
      return { ok: true };
    }

    function encodeMonoWav(audioBuffer, targetRate) {
      const srcRate = audioBuffer.sampleRate;
      const channels = audioBuffer.numberOfChannels;
      const srcLen = audioBuffer.length;
      if (!srcRate || !srcLen || !channels) return null;
      const rate = srcRate > targetRate ? targetRate : srcRate;
      const ratio = srcRate / rate;
      const dstLen = Math.max(1, Math.floor(srcLen / ratio));
      const samples = new Int16Array(dstLen);
      const data = [];
      for (let c = 0; c < channels; c++) data.push(audioBuffer.getChannelData(c));
      for (let i = 0; i < dstLen; i++) {
        const start = Math.floor(i * ratio);
        const end = Math.min(srcLen, Math.max(start + 1, Math.floor((i + 1) * ratio)));
        let acc = 0;
        let n = 0;
        for (let s = start; s < end; s++) {
          for (let c = 0; c < channels; c++) acc += data[c][s];
          n++;
        }
        const v = Math.max(-1, Math.min(1, n ? acc / n : 0));
        samples[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      const dataSize = samples.length * 2;
      const buffer = new ArrayBuffer(44 + dataSize);
      const view = new DataView(buffer);
      const write = (offset, text) => {
        for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
      };
      write(0, "RIFF");
      view.setUint32(4, 36 + dataSize, true);
      write(8, "WAVE");
      write(12, "fmt ");
      view.setUint32(16, 16, true);
      view.setUint16(20, 1, true);
      view.setUint16(22, 1, true);
      view.setUint32(24, rate, true);
      view.setUint32(28, rate * 2, true);
      view.setUint16(32, 2, true);
      view.setUint16(34, 16, true);
      write(36, "data");
      view.setUint32(40, dataSize, true);
      new Uint8Array(buffer, 44).set(new Uint8Array(samples.buffer));
      return new Uint8Array(buffer);
    }

    async function decodeAlertSound(b64) {
      try {
        const binary = atob(String(b64 || ""));
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const ctx = new window.AudioContext();
        const decoded = await ctx.decodeAudioData(bytes.buffer.slice(0));
        const wav = encodeMonoWav(decoded, 22050);
        try { await ctx.close(); } catch (err) { /* already closed */ }
        if (!wav || decoded.duration > 4) return false;
        post({ type: "alertSound", mime: "audio/wav", src: state.alertSrc || "", data: btoa(bytesToBinary(wav)) });
        return true;
      } catch (err) {
        return false;
      }
    }

    function watchAlertSounds() {
      const seen = new WeakSet();
      const consider = (el) => {
        if (!el || el.tagName !== "AUDIO" || seen.has(el)) return;
        const src = el.currentSrc || el.src || "";
        if (!src || !mightBeAlert(el, src)) return;
        seen.add(el);
        state.alertEl = el;
        el.addEventListener("play", () => noteMessengerAlert(el));
        if (state.muteAlerts) {
          try { el.muted = true; } catch (err) { /* element already gone */ }
          return;
        }
        const finish = () => harvestAlert(el);
        if (el.readyState >= 1) finish();
        else el.addEventListener("loadedmetadata", finish, { once: true });
      };

      const obs = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          mutation.addedNodes.forEach((node) => {
            if (!node || node.nodeType !== 1) return;
            if (node.tagName === "AUDIO") consider(node);
            else if (node.querySelectorAll) node.querySelectorAll("audio").forEach(consider);
          });
        }
      });
      const rootNode = document.documentElement || document;
      obs.observe(rootNode, { childList: true, subtree: true });
      document.querySelectorAll("audio").forEach(consider);

      const OrigAudio = window.Audio;
      if (typeof OrigAudio === "function" && !window.__mbAudioCtor) {
        window.__mbAudioCtor = true;
        function WrappedAudio(src) {
          const el = new OrigAudio(src);
          consider(el);
          return el;
        }
        WrappedAudio.prototype = OrigAudio.prototype;
        window.Audio = WrappedAudio;
      }

      try {
        const configured = notificationSoundUrl(document.documentElement && document.documentElement.outerHTML);
        if (configured) loadAlertSource(configured);
      } catch (err) { /* page HTML is not readable yet */ }

      const srcDesc = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "src");
      if (srcDesc && srcDesc.set && !window.__mbAudioSrcHook) {
        window.__mbAudioSrcHook = true;
        Object.defineProperty(window.HTMLMediaElement.prototype, "src", {
          configurable: true,
          enumerable: srcDesc.enumerable,
          get: srcDesc.get,
          set(value) {
            srcDesc.set.call(this, value);
            if (this && this.tagName === "AUDIO") consider(this);
          }
        });
      }

      const origPlay = window.HTMLMediaElement.prototype.play;
      if (typeof origPlay === "function" && !window.__mbPlayHook) {
        window.__mbPlayHook = true;
        window.HTMLMediaElement.prototype.play = function play() {
          if (this && this.tagName === "AUDIO") {
            consider(this);
            noteMessengerAlert(this);
          }
          return origPlay.apply(this, arguments);
        };
      }

      const sourceProto = window.AudioBufferSourceNode && window.AudioBufferSourceNode.prototype;
      if (sourceProto && typeof sourceProto.start === "function" && !window.__mbWebAudioHook) {
        window.__mbWebAudioHook = true;
        const origStart = sourceProto.start;
        sourceProto.start = function start() {
          const buffer = this && this.buffer;
          const duration = buffer && buffer.duration;
          const now = Date.now();
          if (shouldAnnounceWebAlert(duration, state.lastMessengerAlert, now)) {
            state.lastMessengerAlert = now;
            post({ type: "messengerAlert" });
          }
          if (state.muteAlerts && Number.isFinite(duration) && duration > 0 && duration <= 4)
            return;
          return origStart.apply(this, arguments);
        };
      }
    }

    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.addEventListener("message", (event) => {
        let data = event.data;
        if (typeof data === "string") {
          try { data = JSON.parse(data); } catch (err) { return; }
        }
        handleHostMessage(data);
      });
    }

    window.__messengerBridge = {
      installed: true,
      handleHostMessage: handleHostMessage,
      decodeAlertSound: decodeAlertSound,
      scan: scan
    };

    watchAlertSounds();
    window.setInterval(scheduleScan, 5000);
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", scheduleScan, { once: true });
    } else {
      scheduleScan();
    }
  }

  function findRowForThreadIn(doc, thread) {
    const list = findChatList(doc);
    if (!list) return null;
    const needle = norm(thread);
    const nameNeedle = String(thread || "").trim().toLowerCase();
    if (needle.length < 2 && nameNeedle.length < 2) return null;
    let match = null;
    list.querySelectorAll('[role="row"]').forEach((row) => {
      if (match) return;
      const link = row.querySelector('a[href*="/e2ee/t/"], a[href*="/t/"]');
      if (!link) return;
      const rawHref = link.getAttribute("href") || "";
      const href = norm(rawHref);
      const name = textOf(link.querySelector('span[dir="auto"]') || link).toLowerCase();
      const aria = (link.getAttribute("aria-label") || "").trim().toLowerCase();
      const key = threadKey(thread);
      if ((key && threadKey(rawHref) === key)
        || (needle && href === needle)
        || (nameNeedle && !/\/t\//.test(nameNeedle)
          && (contactNamesMatch(name, nameNeedle) || contactNamesMatch(aria, nameNeedle)))) match = row;
    });
    return match;
  }

  function markThreadReadForTest(doc, thread) {
    const match = findRowForThreadIn(doc, thread);
    if (!match) return { ok: true, marked: false };
    const mark = match.querySelector('[aria-label*="Mark as read" i]');
    if (!mark) return { ok: true, marked: false };
    let clicked = false;
    mark.addEventListener("click", () => { clicked = true; });
    mark.click();
    return { ok: true, marked: clicked };
  }

  const api = {
    readRow: readRow,
    stableInboxSender: stableInboxSender,
    stableInboxPreview: stableInboxPreview,
    settleInbox: settleInbox,
    findChatList: findChatList,
    parseUnreadFromTitle: parseUnreadFromTitle,
    scrapeMessages: scrapeMessages,
    chatIsSending: chatIsSending,
    isSendingStatus: isSendingStatus,
    isAttachmentPlaceholder: isAttachmentPlaceholder,
    reactionChoiceMatches: reactionChoiceMatches,
    findReactLauncher: findReactLauncher,
    findReplyControl: findReplyControl,
    loadAccountReactions: loadAccountReactions,
    clearAccountReactions: clearAccountReactions,
    beginReplyToTarget: beginReplyToTarget,
    openReactionTray: openReactionTray,
    readIncomingOffer: readIncomingOffer,
    answerIncoming: answerIncoming,
    endCall: endCall,
    readActiveCall: readActiveCall,
    readCallProgress: readCallProgress,
    startHeaderCall: startHeaderCall,
    mightBeAlert: mightBeAlert,
    shouldAnnounceAlert: shouldAnnounceAlert,
    shouldAnnounceWebAlert: shouldAnnounceWebAlert,
    scanDelayMs: scanDelayMs,
    notificationSoundUrl: notificationSoundUrl,
    markThreadRead: markThreadReadForTest,
    install: install
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && root.document && root.chrome && root.chrome.webview) install(root);
})(typeof window !== "undefined" ? window : undefined);
