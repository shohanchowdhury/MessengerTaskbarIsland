const test = require("node:test");
const assert = require("node:assert/strict");
const { JSDOM } = require("jsdom");
const bridge = require("../bridge.js");

function rowFrom(html) {
  const dom = new JSDOM(`<div role="row">${html}</div>`);
  return dom.window.document.querySelector('[role="row"]');
}

test("readRow skips a lone dot preview and uses the real message span", () => {
  const row = rowFrom(`
    <a href="/t/99/">
      <span dir="auto">mooshda</span>
      <span dir="auto">.</span>
      <span dir="auto">see you tonight</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.sender, "mooshda");
  assert.equal(item.preview, "see you tonight");
});

test("readRow falls back to link aria when visible preview is only a dot", () => {
  const row = rowFrom(`
    <a href="/t/99/" aria-label="mooshda sent see you tonight">
      <span dir="auto">mooshda</span>
      <span dir="auto">.</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.preview, "see you tonight");
});

test("readRow does not repeat the sender name as the inbox preview", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Ada</span>
      <span dir="auto">
        <span dir="auto">Ada</span>
        <span dir="auto">see you tonight</span>
      </span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.sender, "Ada");
  assert.equal(item.preview, "see you tonight");
});

test("readRow keeps the message when You is its own line", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Ada</span>
      <span dir="auto">You</span>
      <span dir="auto">on my way</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.sender, "Ada");
  assert.equal(item.preview, "You: on my way");
  assert.equal(item.lastFrom, "me");
});

test("readRow reads the sender, preview, href, and numeric badge", () => {
  const row = rowFrom(`
    <a href="/e2ee/t/abc/">
      <span dir="auto">Ada Lovelace</span>
      <span dir="auto">See you there</span>
    </a>
    <span>2</span>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.sender, "Ada Lovelace");
  assert.equal(item.preview, "See you there");
  assert.equal(item.thread, "/e2ee/t/abc/");
  assert.equal(item.badge, true);
  assert.equal(item.ariaUnread, false);
});

test("readRow skips the timestamp and keeps the message preview", () => {
  const row = rowFrom(`
    <a href="/t/xyz/">
      <span dir="auto">Grace Hopper</span>
      <span dir="auto">5 minutes ago</span>
      <abbr>5 minutes ago</abbr>
      <span dir="auto">hello</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.sender, "Grace Hopper");
  assert.equal(item.preview, "hello");
  assert.equal(item.badge, false);
});

test("readRow treats an unread accessible name as unread", () => {
  const row = rowFrom(`
    <a href="/t/1/" aria-label="Ada, unread message">
      <span dir="auto">Ada</span>
      <span dir="auto">ping</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.ariaUnread, true);
  assert.equal(item.unread, true);
});

test("findChatList uses the grid that contains thread links", () => {
  const dom = new JSDOM(`
    <a role="link" aria-label="Chats" href="/">Chats</a>
    <div role="grid" aria-label="Something else"></div>
    <div role="grid">
      <div role="row"><a href="/t/9/"><span dir="auto">Ada</span></a></div>
    </div>
  `);
  const list = bridge.findChatList(dom.window.document);
  assert.ok(list);
  assert.equal(list.getAttribute("role"), "grid");
  assert.equal(list.querySelectorAll('[role="row"]').length, 1);
});

test("readRow marks Mark as read as unread without a title badge", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Ada Lovelace</span>
      <span dir="auto">ping</span>
    </a>
    <div role="button" aria-label="Mark as read"></div>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.markAsRead, true);
  assert.equal(item.unread, true);
  assert.equal(item.ariaUnread, false);
});

test("readRow reports the row time and the unread badge count", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Ada Lovelace</span>
      <span dir="auto">ok</span>
      <abbr>10:31 AM</abbr>
    </a>
    <span>2</span>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.time, "10:31 AM");
  assert.equal(item.badgeCount, "2");
  assert.equal(item.preview, "ok");
});

test("readRow treats Mark as unread as a read row", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Mooshda</span>
      <span dir="auto">Reacted to your message</span>
    </a>
    <div role="button" aria-label="Mark as unread"></div>
  `);
  assert.equal(bridge.readRow(row).unread, false);
});

test("readRow ignores Mark as unread in the row chrome", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Ada</span>
      <span dir="auto">hello</span>
    </a>
    <div role="button" aria-label="Mark as unread"></div>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.ariaUnread, false);
  assert.equal(item.unread, false);
});

test("readRow is unread for reactions and your previews when Messenger marks the row unread", () => {
  for (const preview of ["Reacted to your message", "You: on my way", "😀"]) {
    const row = rowFrom(`
      <a href="/t/1/">
        <span dir="auto">Mooshda</span>
        <span dir="auto">${preview}</span>
      </a>
      <div role="button" aria-label="Mark as read"></div>
    `);
    assert.equal(bridge.readRow(row).unread, true, preview);
  }
});

test("readRow marks a conversation muted from the bell label", () => {
  const row = rowFrom(`
    <a href="/t/7/">
      <span dir="auto">Ada</span>
      <span dir="auto">hello</span>
    </a>
    <svg aria-label="Muted"></svg>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.muted, true);
  assert.equal(item.unread, false);
});

test("readRow marks a slash bell from its svg title", () => {
  const row = rowFrom(`
    <a href="/t/7b/">
      <span dir="auto">Ada</span>
      <span dir="auto">Muted</span>
      <span dir="auto">hello</span>
    </a>
    <svg><title>Notifications silenced</title></svg>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.muted, true);
  assert.equal(item.preview, "hello");
});

test("a message that mentions muted is not the bell", () => {
  const row = rowFrom(`
    <a href="/t/7c/">
      <span dir="auto">Ada</span>
      <span dir="auto">I muted the alarm</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.muted, false);
  assert.equal(item.preview, "I muted the alarm");
});

test("readRow leaves a conversation without a mute icon unmuted", () => {
  const row = rowFrom(`
    <a href="/t/8/">
      <span dir="auto">Ada</span>
      <span dir="auto">hello</span>
    </a>
  `);
  assert.equal(bridge.readRow(row).muted, false);
});

test("readRow treats bold incoming preview as unread without Mark as read", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto" style="font-weight:700">Ada</span>
      <span dir="auto">new line</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.unread, true);
  assert.equal(item.lastFrom, "them");
});

test("readRow ignores bold alone on You previews", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto" style="font-weight:700">Ada</span>
      <span dir="auto">You: on my way</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.unread, false);
  assert.equal(item.lastFrom, "me");
});

test("readRow ignores bold alone on reaction previews", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto" style="font-weight:700">Mooshda</span>
      <span dir="auto">Reacted to your message</span>
    </a>
  `);
  assert.equal(bridge.readRow(row).unread, false);
});

test("readRow treats variable font wght on preview as unread", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto" style="font-weight:400;font-variation-settings:'wght' 600">mooshda!</span>
      <span dir="auto" style="font-weight:400;font-variation-settings:'wght' 600">hi baby</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.unread, true);
  assert.equal(item.signals.bold, true);
  assert.ok(item.signals.weight >= 600);
});

test("readRow counts heavy weight on preview span not only sender", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto" style="font-weight:400">mooshda!</span>
      <span dir="auto" style="font-weight:700">hi baby</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.unread, true);
  assert.equal(item.signals.bold, true);
});

test("readRow exposes signals without changing preview text", () => {
  const row = rowFrom(`
    <a href="/t/1/">
      <span dir="auto">Ada</span>
      <span dir="auto">ping</span>
    </a>
    <div role="button" aria-label="Mark as read"></div>
  `);
  const item = bridge.readRow(row);
  assert.deepEqual(item.signals, {
    bold: item.signals.bold,
    weight: item.signals.weight,
    markAsRead: true,
    badge: false,
    ariaUnread: false
  });
  assert.equal(item.unread, true);
  assert.equal(item.markAsRead, true);
});

test("scrapeMessages reads the open chat and skips the inbox list", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a href="/t/1/"><span dir="auto">Ada</span><span dir="auto">hello</span></a>
      </div>
    </div>
    <div role="main">
      <div role="row">
        <h5><span dir="auto">Ada</span></h5>
        <div dir="auto">hello</div>
        <abbr>10:30 AM</abbr>
      </div>
      <div role="row" aria-label="You sent hi at 10:31 AM"></div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.deepEqual(messages[0], { sender: "Ada", text: "hello", isMe: false, time: "10:30 AM" });
  assert.equal(messages[1].sender, "You");
  assert.equal(messages[1].text, "hi");
  assert.equal(messages[1].isMe, true);
  assert.equal(messages[1].time, "10:31 AM");
});

test("scrapeMessages reads sent labels outside the inbox list", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a href="/t/1/" aria-label="Ada sent inbox preview"><span dir="auto">Ada</span></a>
      </div>
    </div>
    <div role="main" aria-label="Messages">
      <div aria-label="Ada sent hello at 10:30 AM"></div>
      <div aria-label="You sent hi at 10:31 AM"></div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "hello");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].text, "hi");
  assert.equal(messages[1].isMe, true);
});

test("scrapeMessages reads message text in the open chat when bubbles have no row", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a href="/t/1/"><span dir="auto">Ada</span><span dir="auto">inbox preview</span></a>
      </div>
    </div>
    <div role="log" aria-label="Messages in conversation with Ada">
      <div role="article">
        <h4 dir="auto"><span dir="auto">Ada Lovelace</span></h4>
        <div dir="auto"><span dir="auto">hello there</span></div>
      </div>
      <div role="article">
        <div dir="auto"><span dir="auto">second line</span></div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, "Ada Lovelace");
  assert.equal(messages[0].text, "hello there");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].sender, "Ada Lovelace");
  assert.equal(messages[1].text, "second line");
  assert.equal(messages[1].isMe, false);
});

test("scrapeMessages keeps message buttons, including a reply with no sender heading", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div role="button">
          <div dir="auto"><span dir="auto">hello there</span></div>
          <div role="button" aria-label="React"></div>
        </div>
      </div>
      <div role="article">
        <div role="button">
          <div dir="auto"><span dir="auto">my reply</span></div>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, "Ada Lovelace");
  assert.equal(messages[0].text, "hello there");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].text, "my reply");
});

test("scrapeMessages removes the sent-by label and keeps your side", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div role="button">
          <span dir="auto">Enter message sent by Ada Lovelace hello there</span>
        </div>
      </div>
      <div role="article">
        <div role="button">
          <span dir="auto">Enter message sent by You my reply</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, "Ada Lovelace");
  assert.equal(messages[0].text, "hello there");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].sender, "You");
  assert.equal(messages[1].text, "my reply");
  assert.equal(messages[1].isMe, true);
});

test("scrapeMessages treats an aria sent-by-you label as your side", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div role="button" aria-label="Enter message sent by Ada Lovelace">
          <span dir="auto">hello there</span>
        </div>
      </div>
      <div role="article">
        <div role="button" aria-label="Enter message sent by You">
          <span dir="auto">my reply</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "hello there");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].text, "my reply");
  assert.equal(messages[1].sender, "You");
  assert.equal(messages[1].isMe, true);
});

test("scrapeMessages marks You sent and Your profile as your side", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div aria-label="Ada Lovelace sent hello there"><span dir="auto">hello there</span></div>
      </div>
      <div role="article">
        <img alt="Your profile">
        <div aria-label="You sent my reply"><span dir="auto">my reply</span></div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, "Ada Lovelace");
  assert.equal(messages[0].text, "hello there");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].sender, "You");
  assert.equal(messages[1].text, "my reply");
  assert.equal(messages[1].isMe, true);
});

test("scrapeMessages reads Enter message sent by you as your side", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div aria-label="Enter message sent ping by Ada Lovelace">
          <span dir="auto">ping</span>
        </div>
      </div>
      <div role="article">
        <div aria-label="Enter message sent my reply by you">
          <span dir="auto">my reply</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].sender, "Ada Lovelace");
  assert.equal(messages[0].text, "ping");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].sender, "You");
  assert.equal(messages[1].text, "my reply");
  assert.equal(messages[1].isMe, true);
});

test("scrapeMessages reads a sent-by-you label when the bubble has no text node", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div aria-label="Enter message sent ping by Ada Lovelace"></div>
      </div>
      <div role="article">
        <div aria-label="Enter message sent my reply by you"></div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "ping");
  assert.equal(messages[0].isMe, false);
  assert.equal(messages[1].sender, "You");
  assert.equal(messages[1].text, "my reply");
  assert.equal(messages[1].isMe, true);
});

test("scrapeMessages keeps emoji image alt as message text", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <img alt="😀">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "😀");
});

test("scrapeMessages keeps repeated emoji images", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <img alt="😀">
          <img alt="😀">
          <img alt="👍">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "😀 😀 👍");
});

test("scrapeMessages splits mooshda colon heading from timestamp body lines", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h5><span dir="auto">mooshda!: hi baby</span></h5>
        <div role="button">
          <span dir="auto">1:35 AM</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].sender, "mooshda!");
  assert.equal(messages[0].text, "hi baby");
  assert.equal(messages[0].time, "1:35 AM");
});

test("scrapeMessages keeps your message when only timestamp is visible in the bubble", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="You sent on my way">
          <span dir="auto">1:35 AM</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[0].sender, "You");
  assert.equal(messages[0].text, "on my way");
  assert.equal(messages[0].time, "1:35 AM");
});

test("scrapeMessages keeps your Enter message sent label when bubble has only a clock", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div aria-label="Enter message sent hello again by you">
          <span dir="auto">2:10 AM</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[0].text, "hello again");
  assert.equal(messages[0].time, "2:10 AM");
});

test("scrapeMessages strips time by You meta prefix from visible text", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <span dir="auto">1:35 AM by You: on my way</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[0].text, "on my way");
  assert.equal(messages[0].time, "1:35 AM");
});

test("scrapeMessages strips time by contact meta prefix from visible text", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h5><span dir="auto">mooshda!</span></h5>
        <div role="button">
          <span dir="auto">1:35 AM by mooshda!: hi baby</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].sender, "mooshda!");
  assert.equal(messages[0].text, "hi baby");
  assert.equal(messages[0].time, "1:35 AM");
});

test("scrapeMessages omits meta-only time by sender line and uses aria body", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="You sent on my way">
          <span dir="auto">1:35 AM by You:</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "on my way");
  assert.equal(messages[0].time, "1:35 AM");
});

test("scrapeMessages reads You colon heading as your message body", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h5><span dir="auto">You: wave back</span></h5>
        <div role="button">
          <span dir="auto">2:11 AM</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[0].text, "wave back");
  assert.equal(messages[0].time, "2:11 AM");
});

test("scrapeMessages treats weekday timestamps as time not message body", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h5><span dir="auto">mooshda!: GOODLUCK BABYY</span></h5>
        <div role="button">
          <span dir="auto">Tuesday 10:37pm</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "GOODLUCK BABYY");
  assert.equal(messages[0].time, "Tuesday 10:37pm");
});

test("scrapeMessages keeps message text when timestamp is a separate line", () => {
  const dom = new JSDOM(`
    <div role="log">
      <motion.article role="article">
        <h5><span dir="auto">mooshda!</span></h5>
        <div role="button">
          <span dir="auto">hi baby</span>
          <span dir="auto">8:12 PM</span>
        </div>
        <abbr>8:12 PM</abbr>
      </motion.article>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "hi baby");
  assert.equal(messages[0].time, "8:12 PM");
});

test("scrapeMessages keeps emoji with message and ignores clock line", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <span dir="auto">hi baby</span>
          <img alt="grinning face">
          <span dir="auto">8:12 PM</span>
        </div>
        <abbr>8:12 PM</abbr>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.match(messages[0].text, /hi baby/);
  assert.match(messages[0].text, /grinning face/);
  assert.equal(messages[0].time, "8:12 PM");
});

test("scrapeMessages reads trailing time from sent label", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div aria-label="Enter message sent hello by you 10:31 AM">
          <span dir="auto">hello</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "hello");
  assert.equal(messages[0].time, "10:31 AM");
  assert.equal(messages[0].isMe, true);
});

test("scrapeMessages reads reaction on a sibling chip beside the article", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div>
        <div role="article">
          <div role="button">
            <span dir="auto">I LOVE YOU TOOOO</span>
          </div>
        </div>
        <span aria-label="mooshda reacted with 🖤"></span>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "I LOVE YOU TOOOO");
  assert.equal(messages[0].reaction, "🖤");
});

test("scrapeMessages reads thumbs up from sibling reaction chip on emoji message", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div>
        <div role="article">
          <div role="button" aria-label="You sent 🥰">
            <img alt="🥰">
          </div>
        </div>
        <div aria-label="1 reaction">
          <img alt="Thumbs up">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "🥰");
  assert.equal(messages[0].reaction, "Thumbs up");
});

test("scrapeMessages reads reaction inside the message button", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Enter message sent nice by Ada Lovelace">
          <span dir="auto">nice</span>
          <span aria-label="Ada Lovelace reacted with ❤"></span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "nice");
  assert.equal(messages[0].reaction, "❤");
});

test("scrapeMessages reads reaction chip without duplicating the message", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Enter message sent nice by Ada Lovelace">
          <span dir="auto">nice</span>
        </div>
        <motion.span aria-label="Ada Lovelace reacted with 👍"></motion.span>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "nice");
  assert.equal(messages[0].reaction, "👍");
});

test("scrapeMessages merges reply quote into one bubble", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div role="button">
          <motion.div dir="auto"><span dir="auto">hello there</span></motion.div>
        </div>
      </div>
      <div role="article">
        <div role="button" aria-label="Enter message sent thanks by you">
          <motion.div dir="auto"><span dir="auto">hello there</span></motion.div>
          <motion.div dir="auto"><span dir="auto">thanks</span></motion.div>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "hello there");
  assert.equal(messages[1].text, "thanks");
  assert.equal(messages[1].quote, "hello there");
});

test("scrapeMessages does not emit a second row for quoted text alone", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <motion.div dir="auto"><span dir="auto">ping</span></motion.div>
      </div>
      <div role="article">
        <motion.div dir="auto"><span dir="auto">ping</span></motion.div>
        <motion.div dir="auto"><span dir="auto">pong</span></motion.div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].text, "pong");
  assert.equal(messages[1].quote, "ping");
});

test("scrapeMessages quotes long originals when reply is short", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Mooshda</h4>
        <div role="button" aria-label="Enter message sent shundor by Mooshda">
          <motion.div dir="auto"><span dir="auto">kemon lagche ammuder ei wall</span></motion.div>
          <motion.div dir="auto"><span dir="auto">shundor</span></motion.div>
        </motion.div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "shundor");
  assert.equal(messages[0].quote, "kemon lagche ammuder ei wall");
  assert.equal(messages[0].isMe, false);
});

test("scrapeMessages drops to this chrome between quote and reply", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Enter message sent shundor by Mooshda">
          <motion.div dir="auto"><span dir="auto">kemon lagche ammuder ei wall</span></motion.div>
          <motion.div dir="auto"><span dir="auto">to this</span></motion.div>
          <motion.div dir="auto"><span dir="auto">shundor</span></motion.div>
        </motion.div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "shundor");
  assert.equal(messages[0].quote, "kemon lagche ammuder ei wall");
});

test("scrapeMessages uses your side from root sent label not quoted text", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Enter message sent AMI TOH BESHI KICHU BOLI OH NAII by you">
          <motion.div dir="auto"><span dir="auto">old line</span></motion.div>
          <motion.div dir="auto"><span dir="auto">AMI TOH BESHI KICHU BOLI OH NAII</span></motion.div>
        </motion.div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "AMI TOH BESHI KICHU BOLI OH NAII");
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[0].sender, "You");
});

test("scrapeMessages uses *image* placeholder for photo attachments", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <motion.div role="button">
          <img alt="Open photo">
        </motion.div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "*image*");
  assert.equal(messages[0].image, undefined);
});

test("scrapeMessages captures https src for photo attachments", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <motion.div role="button">
          <img alt="Open photo" src="https://cdn.example/photo.jpg">
        </motion.div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "*image*");
  assert.equal(messages[0].image, "https://cdn.example/photo.jpg");
});

test("scrapeMessages prefers the smallest srcset photo url", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <img alt="Open photo" srcset="https://cdn.example/big.jpg 960w, https://cdn.example/small.jpg 320w">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].image, "https://cdn.example/small.jpg");
});

test("scrapeMessages reads a photo url from an img inside an Open photo label", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Open photo">
          <img alt="" src="https://cdn.example/inside.jpg">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "*image*");
  assert.equal(messages[0].image, "https://cdn.example/inside.jpg");
});

test("scrapeMessages does not set image on emoji messages", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="You sent 😀">
          <img alt="😀" src="https://cdn.example/emoji.png">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].image, undefined);
});

test("scrapeMessages does not treat emoji beside icon as a reply", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="You sent 🥰">
          <img alt="🥰">
        </div>
        <div role="button" aria-label="More options">
          <img alt="More options">
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "🥰");
  assert.equal(messages[0].quote, undefined);
});

test("scrapeMessages keeps text quote when quote chip has decorative img", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="herechi 2 ta :(">
          <img alt="More options">
          <span dir="auto">herechi 2 ta :(</span>
        </div>
        <div role="button" aria-label="Enter message sent NOOOO by Mooshda">
          <span dir="auto">NOOOO</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "NOOOO");
  assert.equal(messages[0].quote, "herechi 2 ta :(");
});

test("scrapeMessages uses image placeholder for photo reply quote chip", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Open photo">
          <img alt="Open photo">
        </div>
        <div role="button" aria-label="Enter message sent nice shot by Mooshda">
          <span dir="auto">nice shot</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "nice shot");
  assert.equal(messages[0].quote, "*image*");
});

test("scrapeMessages keeps a call row standalone instead of a reply", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <span dir="auto">Missed voice call</span>
          <span dir="auto">Call again</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "Missed audio call");
  assert.equal(messages[0].quote, undefined);
  assert.equal(messages[0].call, true);
});

test("a rich call notification is the call detail without called back", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article" aria-label="One rich content attachment attached">
        <div role="button" aria-label="One rich content attachment attached">
          <span dir="auto">One rich content attachment attached</span>
          <span dir="auto">Missed audio call</span>
          <span dir="auto">Called back</span>
        </div>
      </div>
      <div role="article" aria-label="One rich content attachment attached">
        <span dir="auto">One rich content attachment attached</span>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "Missed audio call");
  assert.equal(messages[0].quote, undefined);
  assert.equal(messages[0].call, true);
  assert.equal(messages[1].text, "Call");
  assert.equal(messages[1].call, true);
});

test("a call note stays on the side Messenger placed it", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article" style="align-items: flex-end">
        <span dir="auto">Missed audio call</span>
      </div>
      <div role="article" style="align-items: flex-start">
        <h4>Ada</h4>
        <span dir="auto">Missed video call</span>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  const audio = messages.find((message) => message.text === "Missed audio call");
  const video = messages.find((message) => message.text === "Missed video call");
  assert.equal(audio.isMe, true);
  assert.equal(audio.sender, "You");
  assert.equal(video.isMe, false);
  assert.equal(video.sender, "Ada");
});

test("a placed call card is read from its own lines", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article" style="align-items: flex-end">
        <div aria-label="One rich content attachment attached">
          <div><span>Audio call</span></div>
          <div><span>No answer</span></div>
          <div><span>Call again</span></div>
        </div>
      </div>
      <div role="row" style="align-items: flex-start">
        <h4>Ada</h4>
        <div aria-label="One rich content attachment attached">
          <span>Video call</span>
          <span>1:04</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  const audio = messages.find((message) => message.text === "Missed audio call");
  const video = messages.find((message) => message.text === "Video call");
  assert.ok(audio);
  assert.equal(audio.note || "", "");
  assert.equal(audio.call, true);
  assert.equal(audio.callBack, false);
  assert.equal(audio.isMe, true);
  assert.equal(audio.quote, undefined);
  assert.ok(video);
  assert.equal(video.note, "1 min 4 sec");
  assert.equal(video.call, true);
  assert.equal(video.isMe, false);
  assert.equal(messages.filter((message) => /rich content attachment|call again|no answer/i.test(message.text)).length, 0);
});

test("a call card ignores you sent and the contact name", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article" style="align-items: flex-end">
        <h4>Mooshda</h4>
        <div aria-label="One rich content attachment attached">
          <span>You sent</span>
          <span>Mooshda!</span>
          <span>Audio call</span>
          <span>15 sec</span>
        </div>
      </div>
      <div role="article" style="align-items: flex-start">
        <h4>Mooshda</h4>
        <div aria-label="One rich content attachment attached">
          <span>Mooshda!</span>
          <span>Missed audio call</span>
          <span>1:18 AM</span>
          <span>Call back</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "Audio call");
  assert.equal(messages[0].note, "15 sec");
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[0].callBack, false);
  assert.equal(messages[1].text, "Missed audio call");
  assert.equal(messages[1].isMe, false);
  assert.equal(messages[1].callBack, true);
  assert.equal(messages[1].time, "1:18 AM");
});

test("a rich card whose only label is the short attachment name is still a call", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article" style="align-items: flex-end">
        <div aria-label="One rich content attached">
          <span>Audio call</span>
          <span>12 sec</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "Audio call");
  assert.equal(messages[0].note, "12 sec");
  assert.equal(messages[0].call, true);
  assert.equal(messages[0].isMe, true);
});

test("an ended call keeps its kind and says it ended", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <span dir="auto">The video call ended.</span>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "Video call");
  assert.equal(messages[0].note, "Ended");
  assert.equal(messages[0].call, true);
});

test("the inbox names a rich attachment preview as a call", () => {
  const row = rowFrom(`
    <a href="/t/7/">
      <span dir="auto">mooshda</span>
      <span dir="auto">One rich content attachment attached</span>
    </a>
  `);
  const item = bridge.readRow(row);
  assert.equal(item.sender, "mooshda");
  assert.equal(item.preview, "Call");
});

test("a connected call keeps its duration on the next line", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article" style="align-items: flex-end">
        <div aria-label="One rich content attachment attached">
          <span>Audio call</span>
          <span>You called for 15 seconds</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "Audio call");
  assert.equal(messages[0].note, "15 sec");
});

test("scrapeMessages keeps a call beside a message as its own row", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <span dir="auto">see you tonight</span>
        </div>
        <div role="button">
          <span dir="auto">You missed a voice call</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].text, "Missed audio call");
  assert.equal(messages[0].quote, undefined);
  assert.equal(messages[0].isMe, true);
  assert.equal(messages[1].text, "see you tonight");
  assert.equal(messages[1].quote, undefined);
});

test("scrapeMessages reads sibling quote chip and reply button", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="widget">
          <span dir="auto">widget</span>
        </div>
        <div role="button" aria-label="Enter message sent hashir bishoy eita by Mooshda">
          <span dir="auto">hashir bishoy eita</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "hashir bishoy eita");
  assert.equal(messages[0].quote, "widget");
});

test("scrapeMessages prefers short reply on sibling button over long quote chip", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="herechi 2 ta :(">
          <span dir="auto">herechi 2 ta :(</span>
        </div>
        <div role="button" aria-label="Enter message sent NOOOO by Mooshda">
          <span dir="auto">NOOOO</span>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "NOOOO");
  assert.equal(messages[0].quote, "herechi 2 ta :(");
});

test("scrapeMessages fixes duplicate quote DOM using aria in reply to", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Enter message sent NOOOO in reply to herechi 2 ta :( by Mooshda">
          <motion.div dir="auto"><span dir="auto">herechi 2 ta :(</span></motion.div>
          <motion.div dir="auto"><span dir="auto">herechi 2 ta :(</span></motion.div>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "NOOOO");
  assert.equal(messages[0].quote, "herechi 2 ta :(");
  assert.equal(messages[0].isMe, false);
});

test("scrapeMessages pairs heading quote with visible reply line", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4><span dir="auto">mooshda: herechi 2 ta :(</span></h4>
        <div role="button" aria-label="Enter message sent NOOOO by Mooshda">
          <motion.div dir="auto"><span dir="auto">NOOOO</span></motion.div>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "NOOOO");
  assert.equal(messages[0].quote, "herechi 2 ta :(");
});

test("scrapeMessages reads reply text from aria when DOM only shows quote", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button" aria-label="Enter message sent NOOOO in reply to herechi 2 ta :( by Mooshda">
          <motion.div dir="auto"><span dir="auto">herechi 2 ta :(</span></motion.div>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].text, "NOOOO");
  assert.equal(messages[0].quote, "herechi 2 ta :(");
});

test("markThreadRead does not treat a longer name as the same contact", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a href="/t/adam/" aria-label="Adam sent hey">
          <span dir="auto">Adam</span>
          <span dir="auto">hey</span>
        </a>
        <div role="button" aria-label="Mark as read"></div>
      </div>
    </div>
  `);
  const result = bridge.markThreadRead(dom.window.document, "Ada");
  assert.equal(result.marked, false);
});

test("markThreadRead finds a row by contact name when it differs by punctuation", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a href="/t/m99/" aria-label="mooshda sent hey">
          <span dir="auto">mooshda!</span>
          <span dir="auto">hey</span>
        </a>
        <motion.div><div role="button" aria-label="Mark as read"></div></motion.div>
      </div>
    </div>
  `);
  const doc = dom.window.document;
  const result = bridge.markThreadRead(doc, "Mooshda");
  assert.equal(result.marked, true);
});

test("markThreadRead clicks Mark as read on the matching inbox row", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a href="/t/abc/">
          <span dir="auto">Ada Lovelace</span>
          <span dir="auto">See you</span>
        </a>
        <div role="button" aria-label="Mark as read"></div>
      </div>
    </div>
  `);
  const doc = dom.window.document;
  const result = bridge.markThreadRead(doc, "/t/abc/");
  assert.equal(result.ok, true);
  assert.equal(result.marked, true);
});

test("parseUnreadFromTitle reads the parenthesized badge", () => {
  assert.equal(bridge.parseUnreadFromTitle("(3) Messenger"), 3);
  assert.equal(bridge.parseUnreadFromTitle("Messenger"), 0);
  assert.equal(bridge.parseUnreadFromTitle("(12+) Messenger"), 12);
});

test("reactionChoiceMatches accepts the quick-reaction names and rejects an existing reaction", () => {
  assert.equal(bridge.reactionChoiceMatches("❤️", "❤️"), true);
  assert.equal(bridge.reactionChoiceMatches("Love", "❤️"), true);
  assert.equal(bridge.reactionChoiceMatches("Like", "👍"), true);
  assert.equal(bridge.reactionChoiceMatches("Ada reacted with ❤", "❤"), false);
});

test("beginReply clicks Reply to this message inside that bubble's toolbar", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div role="button">
          <div dir="auto"><span dir="auto">hello there</span></div>
        </div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" id="reply" aria-label="Reply to this message"></div>
        </div>
      </div>
    </div>
  `);
  const reply = dom.window.document.getElementById("reply");
  let clicked = false;
  reply.addEventListener("click", () => { clicked = true; });
  const result = bridge.beginReplyToTarget(dom.window.document, { text: "hello there", isMe: false, index: 0 });
  assert.equal(result.ok, true);
  assert.equal(result.pending, undefined);
  assert.equal(clicked, true);
  assert.equal(bridge.findReplyControl(dom.window.document.querySelector('[role="article"]')).id, "reply");
});

test("react control is the Message actions button labeled React with an emoji", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <div dir="auto"><span dir="auto">hello there</span></div>
        </div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
          <div role="button" id="more" aria-label="More actions" aria-haspopup="menu"></div>
        </div>
      </div>
    </div>
  `);
  const article = dom.window.document.querySelector('[role="article"]');
  assert.equal(bridge.findReactLauncher(article).id, "react");
});

test("the message actions toolbar opens the account tray, and a later change is read again", () => {
  bridge.clearAccountReactions();
  const dom = new JSDOM(`
    <div role="row">
      <div data-scope="messages_table" aria-label="Ada: hello there">
        <div role="gridcell">
          <div role="article">
            <div role="button">
              <div dir="auto"><span dir="auto">hello there</span></div>
            </div>
            <div role="toolbar" aria-label="Message actions">
              <div role="button" id="react" aria-label="React with an emoji" aria-haspopup="menu"></div>
              <div role="button" aria-label="Reply to this message"></div>
              <div role="button" id="more" aria-label="More actions" aria-haspopup="menu"></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  `);
  const doc = dom.window.document;
  const react = doc.getElementById("react");
  const more = doc.getElementById("more");
  let reactClicks = 0;
  let moreClicks = 0;
  react.addEventListener("click", () => {
    reactClicks += 1;
    if (doc.getElementById("tray")) return;
    const tray = doc.createElement("div");
    tray.id = "tray";
    tray.setAttribute("role", "menu");
    tray.setAttribute("aria-label", "Messages reactions");
    tray.innerHTML = `
      <span><span role="img" aria-label="❤"></span></span>
      <span><span role="img" aria-label="😆"></span></span>
      <span><span role="img" aria-label="😮"></span></span>
      <span><span role="img" aria-label="😢"></span></span>
      <span><span role="img" aria-label="😡"></span></span>
      <span><span role="img" aria-label="👍"></span></span>
    `;
    doc.body.appendChild(tray);
  });
  more.addEventListener("click", () => { moreClicks += 1; });
  assert.equal(bridge.findReactLauncher(doc.querySelector('[role="article"]')).id, "react");
  const loaded = bridge.loadAccountReactions(doc);
  assert.equal(loaded.ok, true);
  assert.equal(loaded.changed, true);
  assert.deepEqual(loaded.emojis, ["❤", "😆", "😮", "😢", "😡", "👍"]);
  assert.equal(reactClicks, 1);
  assert.equal(moreClicks, 0);

  doc.getElementById("tray").innerHTML = `
    <span><span role="img" aria-label="🐸"></span></span>
    <span><span role="img" aria-label="🌙"></span></span>
    <span><span role="img" aria-label="⚡"></span></span>
    <span><span role="img" aria-label="🔥"></span></span>
    <span><span role="img" aria-label="🎉"></span></span>
    <span><span role="img" aria-label="🦕"></span></span>
  `;
  const refreshed = bridge.loadAccountReactions(doc);
  assert.equal(refreshed.ok, true);
  assert.equal(refreshed.changed, true);
  assert.deepEqual(refreshed.emojis, ["🐸", "🌙", "⚡", "🔥", "🎉", "🦕"]);
  assert.equal(moreClicks, 0);
});

test("opening React reads the Messages reactions menu and clicks that emoji", () => {
  bridge.clearAccountReactions();
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <div dir="auto"><span dir="auto">hello there</span></div>
        </div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
          <div role="button" aria-label="More actions" aria-haspopup="menu"></div>
        </div>
      </div>
    </div>
  `);
  const react = dom.window.document.getElementById("react");
  let clicks = 0;
  react.addEventListener("click", () => {
    clicks += 1;
    if (dom.window.document.getElementById("tray")) return;
    const tray = dom.window.document.createElement("div");
    tray.id = "tray";
    tray.setAttribute("role", "menu");
    tray.setAttribute("aria-label", "Messages reactions");
    tray.innerHTML = `
      <span><span role="img" aria-label="❤"></span></span>
      <span><span role="img" aria-label="😆"></span></span>
      <span><span role="img" aria-label="😮"></span></span>
      <span><span role="img" aria-label="😢"></span></span>
      <span><span role="img" aria-label="😡"></span></span>
      <span><span role="img" aria-label="👍"></span></span>
    `;
    dom.window.document.body.appendChild(tray);
  });
  const loaded = bridge.loadAccountReactions(dom.window.document, { text: "hello there", isMe: false, index: 0 });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.opened, true);
  assert.deepEqual(loaded.emojis, ["❤", "😆", "😮", "😢", "😡", "👍"]);
  assert.equal(clicks, 1);

  let picked = false;
  dom.window.document.getElementById("tray").addEventListener("click", (event) => {
    const img = event.target.querySelector && event.target.querySelector('[role="img"]');
    if (img && img.getAttribute("aria-label") === "❤") picked = true;
  });
  const sent = bridge.openReactionTray(dom.window.document, { text: "hello there", isMe: false, index: 0, emoji: "❤" });
  assert.equal(sent.ok, true);
  assert.equal(picked, true);
});

test("a short image list still reads every choice in the Messages reactions menu", () => {
  bridge.clearAccountReactions();
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button">
          <div dir="auto"><span dir="auto">hello there</span></div>
        </div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
        </div>
      </div>
    </div>
  `);
  dom.window.document.getElementById("react").addEventListener("click", () => {
    if (dom.window.document.getElementById("tray")) return;
    const tray = dom.window.document.createElement("div");
    tray.id = "tray";
    tray.setAttribute("role", "menu");
    tray.setAttribute("aria-label", "Messages reactions");
    tray.innerHTML = `
      <span role="img" aria-label="❤"></span>
      <span role="img" aria-label="😆"></span>
      <span aria-label="😮"></span>
      <span aria-label="😢"></span>
      <span aria-label="😡"></span>
      <span aria-label="👍"></span>
      <button aria-label="Show more emojis"></button>
    `;
    dom.window.document.body.appendChild(tray);
  });
  const loaded = bridge.loadAccountReactions(dom.window.document, { text: "hello there", isMe: false, index: 0 });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.pending, undefined);
  assert.deepEqual(loaded.emojis, ["❤", "😆", "😮", "😢", "😡", "👍"]);
});

test("react clicks the selected older bubble, not the newest toolbar", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button"><div dir="auto"><span dir="auto">older text</span></div></div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="older-react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
        </div>
      </div>
      <div role="article">
        <div role="button"><div dir="auto"><span dir="auto">newer text</span></div></div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="newer-react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
        </div>
      </div>
    </div>
  `);
  let olderClicks = 0;
  let newerClicks = 0;
  dom.window.document.getElementById("older-react").addEventListener("click", () => { olderClicks += 1; });
  dom.window.document.getElementById("newer-react").addEventListener("click", () => { newerClicks += 1; });
  const result = bridge.openReactionTray(dom.window.document, { text: "older text", isMe: false, index: 0, emoji: "❤" });
  assert.equal(result.ok, true);
  assert.equal(olderClicks, 1);
  assert.equal(newerClicks, 0);
  const older = dom.window.document.querySelectorAll('[role="article"]')[0];
  const stripped = older.querySelector('[role="toolbar"]');
  stripped.remove();
  assert.equal(bridge.findReactLauncher(older), null);
});

test("duplicate text uses the selected position instead of the newest bubble", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="button"><div dir="auto"><span dir="auto">same text</span></div></div>
        <time>6:00 PM</time>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="first-react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
        </div>
      </div>
      <div role="article">
        <div role="button"><div dir="auto"><span dir="auto">same text</span></div></div>
        <time>6:01 PM</time>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="last-react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
        </div>
      </div>
    </div>
  `);
  let firstClicks = 0;
  let lastClicks = 0;
  dom.window.document.getElementById("first-react").addEventListener("click", () => { firstClicks += 1; });
  dom.window.document.getElementById("last-react").addEventListener("click", () => { lastClicks += 1; });
  bridge.openReactionTray(dom.window.document, { text: "same text", isMe: false, index: 0, emoji: "❤" });
  assert.equal(firstClicks, 1);
  assert.equal(lastClicks, 0);
});

test("reply waits while the selected older message has no toolbar yet", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div aria-label="Ada Lovelace sent older hello"><span dir="auto">older hello</span></div>
      </div>
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div aria-label="Ada Lovelace sent newest hello"><span dir="auto">newest hello</span></div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="newest-reply" aria-label="Reply to this message"></div>
        </div>
      </div>
    </div>
  `);
  let newestClicks = 0;
  dom.window.document.getElementById("newest-reply").addEventListener("click", () => { newestClicks += 1; });
  const waiting = bridge.beginReplyToTarget(dom.window.document, { text: "older hello", isMe: false, index: 0 });
  assert.equal(waiting.ok, true);
  assert.equal(waiting.pending, true);
  assert.equal(newestClicks, 0);

  const older = dom.window.document.querySelectorAll('[role="article"]')[0];
  const toolbar = dom.window.document.createElement("div");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Message actions");
  toolbar.innerHTML = '<div role="button" id="older-reply" aria-label="Reply to this message"></div>';
  older.appendChild(toolbar);
  let olderClicks = 0;
  dom.window.document.getElementById("older-reply").addEventListener("click", () => { olderClicks += 1; });
  const ready = bridge.beginReplyToTarget(dom.window.document, { text: "older hello", isMe: false, index: 0 });
  assert.equal(ready.ok, true);
  assert.equal(ready.pending, undefined);
  assert.equal(olderClicks, 1);
  assert.equal(newestClicks, 0);
});

test("reacting to your own message does not press the previous message", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <h4>Ada Lovelace</h4>
        <div aria-label="Ada Lovelace sent their note"><span dir="auto">their note</span></div>
        <div role="button" id="their-chip" aria-label="1 reaction with ❤"></div>
        <div role="toolbar" aria-label="Message actions">
          <div role="button" id="their-react" aria-label="React with an emoji" aria-haspopup="menu"></div>
          <div role="button" aria-label="Reply to this message"></div>
        </div>
      </div>
      <div role="article">
        <img alt="Your profile">
        <div aria-label="You sent my note"><span dir="auto">my note</span></div>
      </div>
    </div>
  `);
  let chipClicks = 0;
  let theirClicks = 0;
  dom.window.document.getElementById("their-chip").addEventListener("click", () => { chipClicks += 1; });
  dom.window.document.getElementById("their-react").addEventListener("click", () => { theirClicks += 1; });
  const waiting = bridge.openReactionTray(dom.window.document, { text: "my note", isMe: true, index: 1, emoji: "❤" });
  assert.equal(waiting.ok, true);
  assert.equal(waiting.pending, true);
  assert.equal(chipClicks, 0);
  assert.equal(theirClicks, 0);

  const mine = dom.window.document.querySelectorAll('[role="article"]')[1];
  const toolbar = dom.window.document.createElement("div");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Message actions");
  toolbar.innerHTML = '<div role="button" id="my-react" aria-label="React with an emoji" aria-haspopup="menu"></div>';
  mine.appendChild(toolbar);
  let myClicks = 0;
  dom.window.document.getElementById("my-react").addEventListener("click", () => { myClicks += 1; });
  const sent = bridge.openReactionTray(dom.window.document, { text: "my note", isMe: true, index: 1, emoji: "❤" });
  assert.equal(sent.ok, true);
  assert.equal(myClicks, 1);
  assert.equal(chipClicks, 0);
  assert.equal(theirClicks, 0);
});

test("an incoming call offers the Accept and Decline controls it shows", () => {
  const dom = new JSDOM(`
    <div role="dialog" aria-label="Incoming call">
      <button id="decline" aria-label="Decline"></button>
      <button id="accept" aria-label="Accept voice call"></button>
    </div>
    <div role="log">
      <div role="article">
        <div role="button" id="reply" aria-label="Reply to this message"></div>
      </div>
    </div>
  `);
  const offer = bridge.readIncomingOffer(dom.window.document);
  assert.equal(offer.acceptLabel, "Accept voice call");
  assert.equal(offer.declineLabel, "Decline");
  let accepted = 0;
  let declined = 0;
  let replied = 0;
  dom.window.document.getElementById("accept").addEventListener("click", () => { accepted += 1; });
  dom.window.document.getElementById("decline").addEventListener("click", () => { declined += 1; });
  dom.window.document.getElementById("reply").addEventListener("click", () => { replied += 1; });
  const result = bridge.answerIncoming(dom.window.document, "accept");
  assert.equal(result.ok, true);
  assert.equal(result.label, "Accept voice call");
  assert.equal(accepted, 1);
  assert.equal(declined, 0);
  assert.equal(replied, 0);
  const declinedResult = bridge.answerIncoming(dom.window.document, "decline");
  assert.equal(declinedResult.label, "Decline");
  assert.equal(declined, 1);
});

test("a message that mentions a call is not an incoming call", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <div role="dialog" aria-label="Ada is calling">
          <button aria-label="Accept"></button>
          <button aria-label="Decline"></button>
        </div>
      </div>
    </div>
  `);
  assert.equal(bridge.readIncomingOffer(dom.window.document), null);
  const result = bridge.answerIncoming(dom.window.document, "accept");
  assert.equal(result.ok, false);
});

test("ending a call clicks the end control and leaves the chat alone", () => {
  const dom = new JSDOM(`
    <div role="log">
      <div role="article">
        <button id="bubble" aria-label="End call"></button>
      </div>
    </div>
    <button id="end" aria-label="End call"></button>
    <button id="reply" aria-label="Reply to this message"></button>
  `);
  let ended = 0;
  let bubble = 0;
  dom.window.document.getElementById("end").addEventListener("click", () => { ended += 1; });
  dom.window.document.getElementById("bubble").addEventListener("click", () => { bubble += 1; });
  const result = bridge.endCall(dom.window.document);
  assert.equal(result.ok, true);
  assert.equal(result.label, "End call");
  assert.equal(ended, 1);
  assert.equal(bubble, 0);
});

test("a disabled or unsupported call note is not the header control", () => {
  const dom = new JSDOM(`
    <div>
      <button id="dead" aria-label="Video calls aren't supported in this browser" aria-disabled="true"></button>
      <button id="voice" aria-label="Audio call" aria-disabled="true"></button>
      <button id="video" aria-label="Video call"></button>
      <div role="log">
        <div role="article">
          <button id="quoted" aria-label="Audio call"></button>
        </div>
      </div>
    </div>
  `);
  let voice = 0;
  let video = 0;
  let dead = 0;
  let quoted = 0;
  const doc = dom.window.document;
  doc.getElementById("voice").addEventListener("click", () => { voice += 1; });
  doc.getElementById("video").addEventListener("click", () => { video += 1; });
  doc.getElementById("dead").addEventListener("click", () => { dead += 1; });
  doc.getElementById("quoted").addEventListener("click", () => { quoted += 1; });
  const started = bridge.startHeaderCall(doc, "voice");
  assert.equal(started.ok, true);
  assert.equal(started.label, "Audio call");
  assert.equal(voice, 1);
  assert.equal(dead, 0);
  assert.equal(quoted, 0);
  const filmed = bridge.startHeaderCall(doc, "video");
  assert.equal(filmed.label, "Video call");
  assert.equal(video, 1);
});

test("audio and video calls click the header control, not a bubble", () => {
  const dom = new JSDOM(`
    <div>
      <button id="voice" aria-label="Start a voice call"></button>
      <button id="video" aria-label="Start a video call"></button>
      <div role="log">
        <div role="article">
          <button id="quoted" aria-label="Start a voice call"></button>
        </div>
      </div>
    </div>
  `);
  let voice = 0;
  let video = 0;
  let quoted = 0;
  dom.window.document.getElementById("voice").addEventListener("click", () => { voice += 1; });
  dom.window.document.getElementById("video").addEventListener("click", () => { video += 1; });
  dom.window.document.getElementById("quoted").addEventListener("click", () => { quoted += 1; });
  const started = bridge.startHeaderCall(dom.window.document, "voice");
  assert.equal(started.ok, true);
  assert.equal(started.label, "Start a voice call");
  assert.equal(voice, 1);
  assert.equal(quoted, 0);
  const filmed = bridge.startHeaderCall(dom.window.document, "video");
  assert.equal(filmed.label, "Start a video call");
  assert.equal(video, 1);
  assert.equal(voice, 1);
});

test("a voice button in the thread header row is the call control", () => {
  const dom = new JSDOM(`
    <div role="row"><button id="v" aria-label="Start a voice call"></button></div>
  `, { url: "https://www.messenger.com/e2ee/t/8397277343627750/" });
  let clicks = 0;
  dom.window.document.getElementById("v").addEventListener("click", () => { clicks += 1; });
  const found = bridge.startHeaderCall(dom.window.document, "voice", false, "/e2ee/t/8397277343627750/");
  assert.equal(found.ok, true);
  assert.equal(found.label, "Start a voice call");
  assert.equal(clicks, 1);
});

test("opening a chat clicks the inbox row around that link", () => {
  const dom = new JSDOM(`
    <div role="grid">
      <div role="row">
        <a id="row" href="/e2ee/t/8397277343627750/"><span dir="auto">mooshda!</span></a>
      </div>
    </div>
    <div role="log">
      <div role="row"><a id="quoted" href="/t/other/">other</a></div>
    </div>
  `, { url: "https://www.messenger.com/" });
  const doc = dom.window.document;
  let clicks = 0;
  doc.getElementById("row").addEventListener("click", () => { clicks += 1; });
  doc.getElementById("quoted").addEventListener("click", () => { clicks += 10; });
  const opened = bridge.startHeaderCall(doc, "voice", false, "/e2ee/t/8397277343627750/");
  assert.equal(opened.ok, false);
  assert.match(opened.error, /Opening the conversation/);
  assert.equal(clicks, 1);
});

test("a call uses the exact thread href or the full sender name", () => {
  const dom = new JSDOM(`
    <div>
      <a id="row" href="/t/123/"><span dir="auto">mooshda!</span></a>
      <button id="voice" aria-label="Start a voice call"></button>
      <div role="log">
        <button id="again" aria-label="Call again"></button>
      </div>
    </div>
  `, { url: "https://www.messenger.com/" });
  const doc = dom.window.document;
  let row = 0;
  let voice = 0;
  let again = 0;
  doc.getElementById("row").addEventListener("click", () => { row += 1; });
  doc.getElementById("voice").addEventListener("click", () => { voice += 1; });
  doc.getElementById("again").addEventListener("click", () => { again += 1; });

  const missed = bridge.startHeaderCall(doc, "voice", false, "mooshc");
  assert.equal(missed.ok, false);
  assert.match(missed.error, /exact thread href/);
  assert.equal(row, 0);
  assert.equal(voice, 0);
  assert.equal(again, 0);

  const named = bridge.startHeaderCall(doc, "voice", false, "mooshda!");
  assert.equal(named.ok, false);
  assert.match(named.error, /Opening the conversation/);
  assert.equal(row, 1);
  assert.equal(voice, 0);
  assert.equal(again, 0);

  doc.title = "mooshda! | Messenger";
  const open = doc.createElement("div");
  open.setAttribute("role", "textbox");
  open.setAttribute("contenteditable", "true");
  doc.body.appendChild(open);
  const namedOpen = bridge.startHeaderCall(doc, "voice", false, "mooshda!");
  assert.equal(namedOpen.ok, true);
  assert.equal(namedOpen.label, "Start a voice call");
  assert.equal(row, 1);
  assert.equal(voice, 1);

  const started = bridge.startHeaderCall(doc, "voice", false, "/t/123/");
  assert.equal(started.ok, false);
  assert.match(started.error, /Opening the conversation/);
  assert.equal(row, 2);
  assert.equal(voice, 1);
  assert.equal(again, 0);
});

test("a thrown chat click does not fail the call", () => {
  const dom = new JSDOM(`
    <a id="row" href="/e2ee/t/8397277343627750/"><span dir="auto">mooshda!</span></a>
    <button id="voice" aria-label="Start a voice call"></button>
  `, { url: "https://www.messenger.com/" });
  const doc = dom.window.document;
  doc.getElementById("row").addEventListener("click", () => { throw new Error("nav"); });
  const opening = bridge.startHeaderCall(doc, "voice", false, "/e2ee/t/8397277343627750/");
  assert.equal(opening.ok, false);
  assert.match(opening.error, /Opening the conversation/);

  doc.getElementById("row").setAttribute("aria-current", "page");
  const box = doc.createElement("div");
  box.setAttribute("role", "textbox");
  box.setAttribute("contenteditable", "true");
  doc.body.appendChild(box);
  let voice = 0;
  doc.getElementById("voice").addEventListener("click", () => { voice += 1; });
  const started = bridge.startHeaderCall(doc, "voice", false, "/e2ee/t/8397277343627750/");
  assert.equal(started.ok, true);
  assert.equal(voice, 1);
});

test("a call already on that thread clicks the header control", () => {
  const dom = new JSDOM(`
    <title>mooshda!</title>
    <button id="voice" aria-label="Start a voice call"></button>
  `, { url: "https://www.messenger.com/e2ee/t/8397277343627750/" });
  const doc = dom.window.document;
  let voice = 0;
  doc.getElementById("voice").addEventListener("click", () => { voice += 1; });
  const started = bridge.startHeaderCall(
    doc,
    "voice",
    false,
    "https://www.facebook.com/messages/e2ee/t/8397277343627750/");
  assert.equal(started.ok, true);
  assert.equal(started.label, "Start a voice call");
  assert.equal(voice, 1);
});

test("call progress is the page saying Calling, not the start button", () => {
  const idle = new JSDOM(`<button aria-label="Start a voice call"></button>`);
  assert.equal(bridge.readCallProgress(idle.window.document), null);

  const calling = new JSDOM(`<div role="status">Calling</div><button aria-label="Start a voice call"></button>`);
  assert.equal(bridge.readCallProgress(calling.window.document).status, "Calling…");

  const logged = new JSDOM(`<div role="log"><div role="status">Calling</div></div>`);
  assert.equal(bridge.readCallProgress(logged.window.document), null);
});

test("audio call status comes from the live end control, not Call again", () => {
  const calling = new JSDOM(`
    <div id="banner">
      <span>Calling</span>
      <button aria-label="End call"></button>
    </div>
    <div role="log">
      <button aria-label="Call again"></button>
      <span>3:05 PM</span>
    </div>
  `);
  const live = bridge.readActiveCall(calling.window.document);
  assert.equal(live.kind, "voice");
  assert.equal(live.status, "Calling…");

  const ringing = new JSDOM(`<div><span>Ringing</span><button aria-label="End call"></button></div>`);
  assert.equal(bridge.readActiveCall(ringing.window.document).status, "Ringing");

  const timed = new JSDOM(`<div><span>0:12</span><button aria-label="End call"></button></div>`);
  assert.equal(bridge.readActiveCall(timed.window.document).status, "0:12");

  const logged = new JSDOM(`<div role="log"><button aria-label="End call"></button></div>`);
  assert.equal(bridge.readActiveCall(logged.window.document), null);
});

test("the notification sound url is the ogg ding Messenger ships", () => {
  const html = "\"ringtone_ogg_url\":\"https://static.xx.fbcdn.net/rsrc.php/yO/r/kTasEyE42gs.ogg\",\"273041\":{\"uri\":\"https:\\/\\/static.xx.fbcdn.net\\/rsrc.php\\/yq\\/r\\/OC4-KYxmKsR.mp3\"},\"273042\":{\"uri\":\"https:\\/\\/static.xx.fbcdn.net\\/rsrc.php\\/yy\\/r\\/XFhtdTsftOC.ogg\"}";
  assert.equal(
    bridge.notificationSoundUrl(html),
    "https://static.xx.fbcdn.net/rsrc.php/yy/r/XFhtdTsftOC.ogg"
  );
  assert.equal(bridge.notificationSoundUrl("\"ringtone_ogg_url\":\"https://static.xx.fbcdn.net/rsrc.php/yO/r/kTasEyE42gs.ogg\""), "");
});

test("a message clip is not the notification sound", () => {
  const dom = new JSDOM(`
    <audio id="ding" src="blob:https://www.messenger.com/ding"></audio>
    <div role="log">
      <div role="article">
        <audio id="clip" src="blob:https://www.messenger.com/clip"></audio>
      </div>
    </div>
  `);
  const doc = dom.window.document;
  assert.equal(bridge.mightBeAlert(doc.getElementById("ding"), "blob:https://www.messenger.com/ding"), true);
  assert.equal(bridge.mightBeAlert(doc.getElementById("clip"), "blob:https://www.messenger.com/clip"), false);
  assert.equal(bridge.mightBeAlert(doc.getElementById("ding"), "https://scontent.xx.fbcdn.net/v/note.mp3"), false);
  assert.equal(bridge.mightBeAlert(doc.getElementById("ding"), "https://static.xx.fbcdn.net/rsrc.php/v3/yA/r/ding"), true);
});

test("inbox hydration keeps the first name and ignores a blank rescan", () => {
  const memory = {};
  const row = {
    sender: "Maliha",
    preview: "Maliha sent a photo",
    thread: "/t/1/",
    time: "1m",
    badge: "",
    unread: true,
    muted: false,
    lastFrom: "them"
  };
  const first = bridge.settleInbox([], [row], memory, true);
  assert.equal(first.post, "settle");
  assert.equal(first.list[0].sender, "Maliha");

  const blank = bridge.settleInbox(first.list, [], memory, true);
  assert.equal(blank.post, "skip");
  assert.equal(blank.list[0].preview, "Maliha sent a photo");

  const longerName = bridge.settleInbox(first.list, [{
    ...row,
    sender: "Maliha Ahmed",
    preview: "Maliha Ahmed sent a photo"
  }], memory, true);
  assert.equal(longerName.post, "skip");
  assert.equal(longerName.list[0].sender, "Maliha");
  assert.equal(longerName.list[0].preview, "Maliha sent a photo");

  const shorterAgain = bridge.settleInbox(first.list, [row], memory, true);
  assert.equal(shorterAgain.post, "skip");
});

test("a new message still updates the inbox and keeps the other chats", () => {
  const memory = {};
  const current = [
    {
      sender: "Maliha",
      preview: "sent a photo",
      thread: "/t/1/",
      time: "1m",
      badge: "",
      unread: false,
      muted: false,
      lastFrom: "them"
    },
    {
      sender: "Ada",
      preview: "ok",
      thread: "/t/2/",
      time: "2m",
      badge: "",
      unread: false,
      muted: false,
      lastFrom: "them"
    }
  ];
  const partial = bridge.settleInbox(current, [{
    sender: "Maliha Ahmed",
    preview: "sent a photo",
    thread: "/t/1/",
    time: "1m",
    badge: "",
    unread: false,
    muted: false,
    lastFrom: "them"
  }], memory, true);
  assert.equal(partial.post, "skip");
  assert.equal(partial.list.length, 2);

  const message = bridge.settleInbox(current, [{
    sender: "Maliha",
    preview: "you there?",
    thread: "/t/1/",
    time: "now",
    badge: "1",
    unread: true,
    muted: false,
    lastFrom: "them"
  }], memory, true);
  assert.equal(message.post, "now");
  assert.equal(message.list[0].preview, "you there?");
  assert.equal(message.list[0].unread, true);
  assert.equal(message.list[1].sender, "Ada");
  assert.equal(message.list[1].preview, "ok");
});

test("a toolbar outside the selected bubble is not the react control", () => {
  const dom = new JSDOM(`
    <div role="row">
      <div role="article">
        <div aria-label="Ada Lovelace sent hello there"><span dir="auto">hello there</span></div>
      </div>
      <div role="toolbar" aria-label="Message actions">
        <div role="button" id="outside" aria-label="React with an emoji" aria-haspopup="menu"></div>
      </div>
    </div>
  `);
  assert.equal(bridge.findReactLauncher(dom.window.document.querySelector('[role="article"]')), null);
  assert.equal(bridge.findReplyControl(dom.window.document.querySelector('[role="article"]')), null);
});

test("a short Messenger ding is announced once", () => {
  const dom = new JSDOM(`<audio id="ding" src="https://static.xx.fbcdn.net/rsrc.php/v3/yA/r/ding"></audio>`);
  const ding = dom.window.document.getElementById("ding");
  assert.equal(bridge.shouldAnnounceAlert(ding, ding.src, 1.2, 0, 1000), true);
  assert.equal(bridge.shouldAnnounceAlert(ding, ding.src, 1.2, 1000, 1400), false);
  assert.equal(bridge.shouldAnnounceAlert(ding, ding.src, 1.2, 1000, 1900), true);
});

test("a short Web Audio ding is announced once", () => {
  assert.equal(bridge.shouldAnnounceWebAlert(1.2, 0, 1000), true);
  assert.equal(bridge.shouldAnnounceWebAlert(1.2, 1000, 1400), false);
  assert.equal(bridge.shouldAnnounceWebAlert(1.2, 1000, 1900), true);
  assert.equal(bridge.shouldAnnounceWebAlert(8, 0, 1000), false);
  assert.equal(bridge.shouldAnnounceWebAlert(NaN, 0, 1000), false);
});

test("a voice clip or a long sound is not announced as a message alert", () => {
  const dom = new JSDOM(`
    <div role="log"><div role="article"><audio id="clip" src="blob:https://www.messenger.com/clip"></audio></div></div>
    <audio id="long" src="https://static.xx.fbcdn.net/rsrc.php/v3/yA/r/ding"></audio>
  `);
  const doc = dom.window.document;
  assert.equal(bridge.shouldAnnounceAlert(doc.getElementById("clip"), "blob:https://www.messenger.com/clip", 1, 0, 1000), false);
  assert.equal(bridge.shouldAnnounceAlert(doc.getElementById("long"), doc.getElementById("long").src, 8, 0, 1000), false);
});

test("a title change is read immediately and a list redraw keeps the short wait", () => {
  assert.equal(bridge.scanDelayMs("title"), 0);
  assert.equal(bridge.scanDelayMs("list"), 200);
});

test("scrapeMessages skips Sending and an attachment placeholders", () => {
  const dom = new JSDOM(`
    <div role="main">
      <div role="log">
        <div role="article">
          <h5><span dir="auto">Ada</span></h5>
          <div dir="auto">hello</div>
        </div>
        <div role="article">
          <div dir="auto">Sending...</div>
        </div>
        <div role="article">
          <div dir="auto">an attachment</div>
        </div>
        <div role="article" aria-label="You sent https://example.com at 10:31 AM">
          <div dir="auto">https://example.com</div>
        </div>
      </div>
    </div>
  `);
  const messages = bridge.scrapeMessages(dom.window.document, { harvest: false });
  assert.equal(messages.some((message) => /sending|an attachment/i.test(message.text)), false);
  assert.equal(messages.some((message) => message.text === "hello"), true);
  assert.equal(bridge.chatIsSending(dom.window.document), true);
});

test("settleInbox keeps more than five visible chats", () => {
  const memory = {};
  const rows = [];
  for (let i = 1; i <= 8; i++) {
    rows.push({
      sender: "Chat " + i,
      preview: "hello " + i,
      thread: "/t/" + i + "/",
      time: i + "m",
      badge: "",
      unread: false,
      muted: false,
      lastFrom: "them"
    });
  }
  const settled = bridge.settleInbox([], rows, memory, true);
  assert.equal(settled.list.length, 8);
  assert.equal(settled.list[7].thread, "/t/8/");
});

test("a lowercase inbox name stays lowercase", () => {
  assert.equal(bridge.stableInboxSender("Kemon", "kemon"), "kemon");
  assert.equal(bridge.stableInboxSender("kemon", "kemon"), "kemon");
  assert.equal(bridge.stableInboxSender("kemon", "kemon acho"), "kemon");
});

test("readRow keeps the visible lowercase sender", () => {
  const row = rowFrom(`
    <a href="/t/7/">
      <span dir="auto">kemon</span>
      <span dir="auto">acho</span>
    </a>
  `);
  assert.equal(bridge.readRow(row).sender, "kemon");
});
