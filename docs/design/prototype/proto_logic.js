var CH_LEN = 623;          // chapter 1 runs 10:23
var BOOK_LEFT = 89528;     // 24:54:00 total, minus 1:52 into chapter 1
var SPEEDS = [1, 1.2, 1.5, 2];
var SLEEP = ['Off', '15 min', '30 min', 'End of chapter'];
var NEW_CARDS = [[10, 'About 5 minutes a day'], [20, 'About 10 minutes a day'], [30, 'About 15 minutes a day']];
var APPEARANCE = [['System', 'Follows your phone'], ['Light', ''], ['Dark', '']];

// Chapter 1, paragraph 1, split into the clauses the narrator speaks (long sentences break at their pauses).
var SENTENCES = [
  'Call me Ishmael.',
  'Some years ago—never mind how long precisely—having little or no money in my purse, and nothing particular to interest me on shore, I thought I would sail about a little and see the watery part of the world.',
  'It is a way I have of driving off the spleen and regulating the circulation.',
  'Whenever I find myself growing grim about the mouth;',
  'whenever it is a damp, drizzly November in my soul;',
  'whenever I find myself involuntarily pausing before coffin warehouses, and bringing up the rear of every funeral I meet;',
  'and especially whenever my hypos get such an upper hand of me,',
  'that it requires a strong moral principle to prevent me from deliberately stepping into the street, and methodically knocking people’s hats off—',
  'then, I account it high time to get to sea as soon as I can.',
  'This is my substitute for pistol and ball.',
  'With a philosophical flourish Cato throws himself upon his sword; I quietly take to the ship.',
  'There is nothing surprising in this.',
  'If they but knew it, almost all men in their degree, some time or other, cherish very nearly the same feelings towards the ocean with me.'
];
// Seconds into the chapter where each clause starts (the sample starts at 1:52).
var SENT_AT = [70, 73, 88, 94, 98, 101, 110, 114, 121, 128, 132, 140, 143, 152, 162, 166, 176];
var SYNC_END = 181; // the sample's text is aligned up to here
var PARA2 = ['There now is your insular city of the Manhattoes, belted round by wharves as Indian isles by coral reefs—commerce surrounds it with her surf.', 'Right and left, the streets take you waterward.', 'Its extreme downtown is the battery, where that noble mole is washed by waves, and cooled by breezes, which a few hours previous were out of sight of land.', 'Look at the crowds of water-gazers there.'];
var ALL_TEXT = SENTENCES.concat(PARA2);
// Paragraph 3, shown after where the reader has got to (not searched, so search offsets stay put).
var PARA3 = 'Circumambulate the city of a dreamy Sabbath afternoon. Go from Corlears Hook to Coenties Slip, and from thence, by Whitehall, northward. What do you see?—Posted like silent sentinels all around the town, stand thousands upon thousands of mortal men fixed in ocean reveries. Some leaning against the spiles; some seated upon the pier-heads; some looking over the bulwarks of ships from China; some high aloft in the rigging, as if striving to get a still better seaward peep. But these are all landsmen; of week days pent up in lath and plaster—tied to counters, nailed to benches, clinched to desks. How then is this? Are the green fields gone? What do they here?';

var CARDS = [
  ['What does Ishmael call his habit of going to sea?', 'His “substitute for pistol and ball”: the sea is how he keeps a dark mood from going further.', true, ''],
  ['Ishmael compares his low moods to which month?', 'November: “a damp, drizzly November in my soul”.', true, ''],
  ['What is the downtown tip of Manhattan called?', 'The Battery, “where that noble mole is washed by waves”.', true, ''],
  ['What does Ishmael call the crowds staring out to sea?', 'Water-gazers.', true, ''],
  ['Which city does the chapter open in?', 'Manhattan, “your insular city of the Manhattoes”.', true, ''],
  ['What are the first three words of the book?', '“Call me Ishmael.”', true, ''],
  ['Which Roman does Ishmael say throws himself on his sword?', 'Cato.', true, ''],
  ['Instead of Cato’s sword, what does Ishmael choose?', '“I quietly take to the ship.”', true, ''],
  ['Which way do the streets of Manhattan take you?', 'Waterward: “Right and left, the streets take you waterward.”', false, 'Due in 2 days'],
  ['What is Manhattan belted round by?', 'Wharves, “as Indian isles by coral reefs”.', false, 'Due in 3 days'],
  ['What look on his face tells Ishmael it is time to go to sea?', 'Growing “grim about the mouth”.', false, 'Due in 4 days'],
  ['What does Ishmael say almost all men feel towards the ocean?', 'Very nearly the same feelings he does.', false, 'Due in 5 days']
];
var MORE_CARDS = [
  ['What sight does Ishmael say makes him stop in the street?', 'Coffin warehouses.'],
  ['What does going to sea help Ishmael regulate?', 'His circulation: “driving off the spleen and regulating the circulation”.'],
  ['How much money does Ishmael have at the start?', 'Little or none.'],
  ['What part of the world does Ishmael want to see?', '“The watery part of the world.”']
];
// [label, next interval, comes back today?]
var GRADES = [['Again', '10 min', true], ['Hard', '1 day', false], ['Good', '3 days', false], ['Easy', '6 days', false]];


var CHAPTERS = [['1', 'Loomings', '10:23'], ['2', 'The Carpet-Bag', '12:41'], ['3', 'The Spouter-Inn', '47:05'], ['4', 'The Counterpane', '11:12'], ['5', 'Breakfast', '6:58'], ['6', 'The Street', '6:30'], ['7', 'The Chapel', '8:47']];

function msg(role, text, cites, name) { return { role: role, text: text, cites: cites || [], name: name || '' }; }

function seedChats(name) {
  return [
    { id: 'c1', at: 100, title: 'Why Ishmael goes to sea', about: 'Moby-Dick', when: '2:14 PM', group: 'Today', moby: true, messages: [
      msg('you', 'Why does Ishmael talk about going to sea as if it were a cure?'),
      msg('librarian', 'Because for him it is one. He says he goes to sea whenever he feels “a damp, drizzly November” in his soul, and calls it his “substitute for pistol and ball”. The voyage is how he keeps a dark mood from turning into something worse.', [{ label: 'Chapter 1, paragraph 1', phrases: ['damp, drizzly November', 'substitute for pistol and ball'] }], name)] },
    { id: 'c2', at: 90, title: 'Who are the suitors?', about: 'The Odyssey', when: 'Yesterday', group: 'This week', messages: [
      msg('you', 'Who are the suitors?'),
      msg('librarian', 'Young nobles from Ithaca and the nearby islands. They have moved into Odysseus’s house to court Penelope while he is away, and are eating through his wealth.', [{ label: 'Book 1' }], name)] },
    { id: 'c3', at: 80, title: 'System 1 and System 2, with examples', about: 'Thinking, Fast and Slow', when: 'Tue', group: 'This week', messages: [
      msg('you', 'Explain System 1 and System 2 with an everyday example.'),
      msg('librarian', 'System 1 is fast and automatic: you read anger in a face without trying. System 2 is slow and effortful: working out 17 × 24 in your head. Kahneman’s point is that System 1 runs far more of our thinking than we believe.', [{ label: 'Part 1, chapter 1' }], name)] },
    { id: 'c4', at: 70, title: 'What to read after Middlemarch', about: 'Whole library', when: 'Dec 12', group: 'Earlier', messages: [
      msg('you', 'What should I read after Middlemarch?'),
      msg('librarian', 'From your unread books: Pride and Prejudice, for another sharp look at marriage and money in a small community.', [], name)] },
    { id: 'c5', at: 60, title: 'The cave, in plain words', about: 'Lecture 3: Plato’s Republic', when: 'Dec 9', group: 'Earlier', messages: [
      msg('you', 'Explain the cave in plain words.'),
      msg('librarian', 'Prisoners have only ever seen shadows on a cave wall and take them for the real world. One is freed, sees the fire and then the sun, and understands what the shadows were. The lecture uses it to separate opinion from knowledge.', [{ label: 'Lecture 3, 14:20' }], name)] },
    { id: 'c6', at: 50, title: 'Odysseus and the Cyclops', about: 'The Odyssey', when: 'Dec 3', group: 'Earlier', messages: [
      msg('you', 'How does Odysseus escape the Cyclops?'),
      msg('librarian', 'He gets Polyphemus drunk, tells him his name is “Nobody”, blinds him with a sharpened stake, and slips out tied under the sheep.', [{ label: 'Book 9' }], name)] }
  ];
}

function fmt(sec) {
  sec = Math.max(0, Math.round(sec));
  var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  var mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}
function fmtLeft(sec) {
  sec = Math.max(0, sec);
  var h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  if (h) return h + ' h ' + m + ' min';
  return Math.max(1, m) + ' min';
}
function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }
function midEllipsis(s, max) { return s.length <= max ? s : s.slice(0, Math.ceil((max - 1) / 2)) + '…' + s.slice(s.length - Math.floor((max - 1) / 2)); }
function pct(x) { return (Math.round(Math.max(0, Math.min(1, x)) * 1000) / 10) + '%'; }

// Typographic placeholder covers. Small ones drop the author and use a bigger title so they stay legible.
function cover(title, author, bg, ink, small, noAuthor) {
  var esc = function (s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); };
  if (small) {
    var ini = esc(String(title).replace(/^The /, '').charAt(0));
    var s2 = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><rect width="200" height="300" fill="' + bg + '"/><text x="100" y="196" text-anchor="middle" font-family="Literata, Georgia, serif" font-weight="600" font-size="150" fill="' + ink + '">' + ini + '</text><rect x="76" y="248" width="48" height="5" fill="' + ink + '" opacity="0.8"/></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(s2);
  }
  var max = small ? 7 : 12, size = small ? 34 : 21, lh = small ? 38 : 25, words = esc(title).split(' '), lines = [], cur = '';
  words.forEach(function (w) { if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur.trim()); cur = w; } else cur += ' ' + w; });
  lines.push(cur.trim());
  if (small) lines = lines.slice(0, 3);
  var t = lines.map(function (l, i) { return '<text x="18" y="' + ((small ? 54 : 46) + i * lh) + '" font-family="Literata, Georgia, serif" font-weight="600" font-size="' + size + '" fill="' + ink + '">' + l + '</text>'; }).join('');
  var foot = small || noAuthor ? '<rect x="18" y="262" width="36" height="3" fill="' + ink + '"/>' :
    '<rect x="18" y="248" width="32" height="2" fill="' + ink + '"/><text x="18" y="274" font-family="Instrument Sans, Helvetica, Arial, sans-serif" font-size="13" fill="' + ink + '" opacity="0.85">' + esc(author) + '</text>';
  var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300" viewBox="0 0 200 300"><rect width="200" height="300" fill="' + bg + '"/>' + t + foot + '</svg>';
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
var BOOKS = {
  moby: ['Moby-Dick', 'Herman Melville', '#1f3a4d', '#f2efe6'],
  ody: ['The Odyssey', 'Homer', '#b4532a', '#fff6ea'],
  tfs: ['Thinking, Fast and Slow', 'Daniel Kahneman', '#f1efe9', '#1d1d1b'],
  mid: ['Middlemarch', 'George Eliot', '#c9d6cf', '#23332c'],
  rose: ['The Name of the Rose', 'Umberto Eco', '#2d2a26', '#e9dcc4'],
  pride: ['Pride and Prejudice', 'Jane Austen', '#e8d3c7', '#5a2a1f']
};
var COVERS = {}, SHELF = {}, THUMBS = {}, LIGHT = {};
function lum(hex) { var n = parseInt(hex.slice(1), 16); return (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; }
Object.keys(BOOKS).forEach(function (k) { var b = BOOKS[k]; COVERS[k] = cover(b[0], b[1], b[2], b[3], false); SHELF[k] = cover(b[0], b[1], b[2], b[3], false, true); THUMBS[k] = cover(b[0], b[1], b[2], b[3], true); LIGHT[k] = lum(b[2]) > 0.7; });

class Component extends DCLogic {
  constructor(props) {
    super(props);
    var id = 0;
    var cards = CARDS.map(function (c) { id += 1; return { id: id, front: c[0], back: c[1], due: c[2], when: c[3], suspended: false, isNew: false }; });
    this.state = {
      stack: ['library'], sheet: null, choice: null, toast: null, scrolled: false,
      playing: false, elapsed: 112, speed: 1, sleep: 0, readAlong: false,
      ai: true, appearance: 0, newCards: 1, ankiScope: 'all', downloaded: true, librarian: 'Carrel',
      query: '', chatQuery: '',
      cards: cards, nextId: id + 1, moreMade: false, filter: 'all',
      editId: null, editFront: '', editBack: '',
      editSuspended: false,
      queue: [], pos: 0, revealed: false, seen: [], missed: [],
      chats: seedChats('Carrel'), chatId: 'c1', drafts: {}, typing: false, newChats: 0, usedSugg: [],
      needs: ['tfs', 'lec'], scanned: false, dlOnly: false, searchHit: null, readerScrolled: false, editErr: {}, job: null, nameDraft: 'Carrel', clock: 200, cite: false, textAll: false, lastGrade: null, spent: 3.1, jumpHidden: false, placeMark: true, rfocus: null
    };
    this.timers = [];
  }

  componentDidMount() {
    var self = this;
    this.tick = setInterval(function () {
      if (!self.state.playing) return;
      var e = self.state.elapsed + self.state.speed;
      if (e >= CH_LEN) { self.setState({ elapsed: CH_LEN, playing: false }); return; }
      self.setState({ elapsed: e });
    }, 1000);
  }
  componentWillUnmount() { clearInterval(this.tick); this.timers.forEach(clearTimeout); }
  componentDidUpdate() {
    var st = this.state, screen = st.stack[st.stack.length - 1];
    if (this.msgEl && screen === 'librarian') {
      var ch = this.currentChat(), mkey = st.chatId + ':' + (ch ? ch.messages.length : 0) + ':' + st.typing;
      if (mkey !== this.lastMsgKey) { this.lastMsgKey = mkey; this.msgEl.scrollTop = this.msgEl.scrollHeight; }
    } else this.lastMsgKey = null;
    // Opened from a search hit: bring the matching passage into view once.
    if (screen === 'reader' && st.searchHit != null && this.pageEl && this.lastHit !== st.searchHit) {
      var hit = this.pageEl.querySelector('[data-found="true"]');
      if (hit) { this.lastHit = st.searchHit; this.pageEl.scrollTop = this.snap(this.pageEl.scrollTop + hit.getBoundingClientRect().top - this.pageEl.getBoundingClientRect().top - this.pageEl.clientHeight * 0.3); }
    }
    if (screen !== 'reader') this.lastHit = null;
    var curCard = screen === 'review' && st.queue[st.pos] != null ? st.queue[st.pos] + ':' + st.pos : null;
    var enteringReview = screen === 'review' && this.lastScreen !== 'review';
    var cardChanged = curCard !== this.lastCard && this.lastCard != null && curCard != null;
    // Sheets: move focus in, keep the screen behind inert, put focus back on close
    // (unless the review card changed underneath, then its question takes focus below).
    if (st.sheet !== this.lastSheet) {
      if (st.sheet && !this.lastSheet) this.opener = document.activeElement;
      if (this.screenEl) this.screenEl.inert = !!st.sheet;
      if (st.sheet && this.sheetEl) this.sheetEl.focus();
      if (!st.sheet && this.opener && this.opener.focus && !cardChanged) this.opener.focus();
      if (!st.sheet) this.opener = null;
      this.lastSheet = st.sheet;
    }
    // Review: when the card on screen changes (grade, suspend, delete, undo), move focus to its question.
    if (curCard !== this.lastCard || enteringReview) { if ((cardChanged || (enteringReview && curCard != null)) && this.qEl) this.qEl.focus(); if (this.lastCard != null && curCard == null && screen === 'review' && this.doneEl) this.doneEl.focus(); this.lastCard = curCard; }
    var rev = screen === 'review' && st.revealed;
    if (rev && !this.lastRev && this.ansEl) this.ansEl.focus();
    this.lastRev = rev;
    // Library: put the list back where it was when you return (search results included).
    if (screen === 'library' && this.lastScreen !== 'library' && this.libEl && this.libTop) this.libEl.scrollTop = this.libTop;
    this.lastScreen = screen;
    // Reader: entry lands on whole lines. Ordinary entry puts the reading place about a third of the way down;
    // citations open at their paragraph; search hits have their own target below.
    if (screen === 'reader' && !this.inReader && this.pageEl) {
      this.inReader = true;
      this.quietUntil = Date.now() + 600;
      if (st.searchHit == null && !st.readAlong) {
        if (this.readTop != null) this.pageEl.scrollTop = this.snap(this.readTop);
        else { var a = this.pageEl.querySelector('[data-place="true"]'); if (a) this.pageEl.scrollTop = this.snap(this.pageEl.scrollTop + a.getBoundingClientRect().top - this.pageEl.getBoundingClientRect().top - this.pageEl.clientHeight * 0.33); }
      }
    }
    if (screen !== 'reader') this.inReader = false;
    // Read-along: a rule in the left margin marks the spoken lines, so the place doesn't rely on colour alone.
    if (this.ruleEl) {
      var nowEl = screen === 'reader' && this.pageEl ? (st.readAlong ? this.pageEl.querySelector('[data-now="true"]') : st.placeMark && st.searchHit == null && this.readTop == null ? this.pageEl.querySelector('[data-place="true"]') : null) : null;
      if (nowEl) {
        var nr = nowEl.getBoundingClientRect(), pr = this.pageEl.getBoundingClientRect();
        this.ruleEl.style.top = (nr.top - pr.top + this.pageEl.scrollTop + 2) + 'px';
        this.ruleEl.style.height = Math.max(20, nr.height - 4) + 'px';
        this.ruleEl.style.display = 'block';
      } else this.ruleEl.style.display = 'none';
    }
    // Suggestion chips: fade the edge only when more chips are off-screen.
    if (this.chipsEl) this.chipsMore();
    // Keep the spoken clause in view while reading along.
    if (screen === 'reader' && st.readAlong && this.pageEl) {
      var now = this.pageEl.querySelector('[data-now="true"]');
      var key = now ? now.textContent : '';
      if (now && key !== this.lastSpoken) {
        this.lastSpoken = key;
        var r = now.getBoundingClientRect(), box = this.pageEl.getBoundingClientRect();
        if (r.top < box.top + box.height * 0.3 || r.bottom > box.top + box.height * 0.7) this.pageEl.scrollTop = this.snap(this.pageEl.scrollTop + r.top - box.top - box.height * 0.33);
      }
    } else this.lastSpoken = null;
  }
  // Text after the chapter heading sits on a 28px grid (paragraphs indent rather than add space), so snapping
  // to it means the top edge never cuts through a line.
  snap(y) {
    var first = this.pageEl && this.pageEl.querySelector('[data-anchor="p1"]');
    if (!first || y <= first.offsetTop) return 0; // never cut through the chapter heading
    return first.offsetTop + Math.round((y - first.offsetTop) / 28) * 28;
  }
  chipsMore() { var t = this.chipsEl; if (t && t.parentNode) t.parentNode.classList.toggle('more', t.scrollWidth - t.scrollLeft - t.clientWidth > 2); }

  later(fn, ms) { var t = setTimeout(fn, ms); this.timers.push(t); }
  say(text, action, fn) {
    var self = this;
    clearTimeout(this.toastTimer);
    this.setState({ toast: { text: text, action: action || '', fn: fn || null } });
    this.toastMs = action ? 10000 : 4000;
    this.toastTimer = setTimeout(function () { self.setState({ toast: null }); }, this.toastMs);
    this.timers.push(this.toastTimer);
  }
  holdToast() { clearTimeout(this.toastTimer); }
  releaseToast() { var self = this; clearTimeout(this.toastTimer); if (this.state.toast) { this.toastTimer = setTimeout(function () { self.setState({ toast: null }); }, this.toastMs || 4000); this.timers.push(this.toastTimer); } }
  go(screen, extra) { this.setState(Object.assign({ stack: this.state.stack.concat([screen]), sheet: null, scrolled: false, readerScrolled: false, searchHit: null, cite: false }, extra || {})); }
  back() { var s = this.state.stack; if (s.length > 1) this.setState({ stack: s.slice(0, -1), sheet: null, scrolled: false }); }
  tab(screen) { if (screen === this.state.stack[0] && this.state.stack.length === 1) return; this.libTop = 0; this.setState({ stack: [screen], sheet: null, scrolled: false }); }

  currentChat() { var id = this.state.chatId; return this.state.chats.find(function (c) { return c.id === id; }); }
  updateChat(id, fn) { this.setState({ chats: this.state.chats.map(function (c) { return c.id === id ? fn(c) : c; }) }); }

  answer(text, chat) {
    var t = text.toLowerCase(), name = this.state.librarian;
    if (!chat.moby) return { m: msg('librarian', 'In this prototype I can only answer questions about Moby-Dick. Start a new chat to try them.', [], name) };
    if (t.indexOf('card') >= 0) {
      if (this.state.moreMade) return { m: msg('librarian', 'You already have cards for everything you’ve read. I can make more once you read further.', [], name) };
      var dueAfter = this.state.cards.filter(function (c) { return c.due && !c.suspended; }).length + MORE_CARDS.length;
      return { m: Object.assign(msg('librarian', 'Added 4 cards from what you’ve read. ' + dueAfter + ' are due today.', [], name), { hasActions: true }), addCards: true };
    }
    if (t.indexOf('recap') >= 0 || t.indexOf('summar') >= 0 || t.indexOf('happen') >= 0) {
      return { m: msg('librarian', 'So far: Ishmael introduces himself and says that whenever he feels low (“a damp, drizzly November in my soul”) he goes to sea. He calls it his “substitute for pistol and ball”, and adds that almost everyone feels the same pull towards the ocean.', [{ label: 'Chapter 1, paragraph 1', phrases: ['damp, drizzly November', 'substitute for pistol and ball'] }], name) };
    }
    if (t.indexOf('cato') >= 0) {
      return { m: msg('librarian', 'Cato the Younger, a Roman statesman who killed himself rather than live under Julius Caesar. That part comes from outside the book. Ishmael sets Cato’s sword beside his own quieter choice: “I quietly take to the ship.”', [{ label: 'Chapter 1, paragraph 1', phrases: ['Cato throws himself upon his sword', 'I quietly take to the ship'] }], name) };
    }
    return { m: msg('librarian', 'In this prototype I can only answer a few set questions. Try one of the suggestions above the box.', [], name) };
  }

  send(text, keepDraft) {
    text = (text || '').trim();
    if (!text || this.state.typing) return;
    var self = this, chat = this.currentChat(), id = chat.id;
    this.state.chats = this.state.chats.map(function (c) {
      return c.id === id ? Object.assign({}, c, { title: c.messages.length ? c.title : text.slice(0, 40), messages: c.messages.concat([msg('you', text)]) }) : c;
    });
    var drafts = Object.assign({}, this.state.drafts); if (!keepDraft) drafts[id] = '';
    var clock = this.state.clock + 1;
    this.setState({ drafts: drafts, typing: true, clock: clock, chats: this.state.chats.map(function (c) {
      return c.id === id ? Object.assign({}, c, { at: clock, when: 'Now', group: 'Today', used: (c.used || []).concat([text]) }) : c;
    }) });
    this.later(function () {
      var a = self.answer(text, chat), extra = {};
      if (a.addCards) {
        var nid = self.state.nextId;
        var add = MORE_CARDS.map(function (c, i) { return { id: nid + i, front: c[0], back: c[1], due: true, when: '', suspended: false, isNew: true }; });
        extra = { cards: add.concat(self.state.cards), nextId: nid + add.length, moreMade: true };
      }
      self.setState(Object.assign({ typing: false, chats: self.state.chats.map(function (c) { return c.id === id ? Object.assign({}, c, { messages: c.messages.concat([a.m]) }) : c; }) }, extra));
    }, 1100);
  }

  startReview() {
    var q = this.state.cards.filter(function (c) { return c.due && !c.suspended; }).map(function (c) { return c.id; });
    if (!q.length) return;
    this.setState({ queue: q, pos: 0, revealed: false, seen: [], missed: [], lastGrade: null, stack: this.state.stack.concat(['review']), sheet: null, scrolled: false });
  }
  grade(g) {
    var id = this.state.queue[this.state.pos], again = g[2];
    var seen = this.state.seen.indexOf(id) >= 0 ? this.state.seen : this.state.seen.concat([id]);
    var missed = again && this.state.missed.indexOf(id) < 0 ? this.state.missed.concat([id]) : this.state.missed;
    var when = g[1] === '1 day' ? 'Due tomorrow' : 'Due in ' + g[1];
    var st = this.state, before = st.cards.find(function (c) { return c.id === id; });
    var snapshot = { id: id, card: { due: before.due, isNew: before.isNew, soon: before.soon, when: before.when }, pos: st.pos, seen: st.seen, missed: st.missed, label: g[0] };
    this.setState({
      cards: st.cards.map(function (c) { return c.id === id ? Object.assign({}, c, { due: false, isNew: false, soon: again, when: when }) : c; }),
      pos: st.pos + 1, revealed: false, seen: seen, missed: missed, lastGrade: snapshot
    });
  }
  undoGrade() {
    var lg = this.state.lastGrade;
    if (!lg) return;
    if (!this.state.cards.some(function (c) { return c.id === lg.id; })) { this.setState({ lastGrade: null }); return; }
    this.setState({ cards: this.state.cards.map(function (c) { return c.id === lg.id ? Object.assign({}, c, lg.card) : c; }), pos: lg.pos, seen: lg.seen, missed: lg.missed, revealed: true, lastGrade: null });
    this.say('Took back “' + lg.label + '”.');
  }
  openEdit(card) {
    if (card) this.setState({ sheet: 'edit', editId: card.id, editFront: card.front, editBack: card.back, editSuspended: card.suspended, editErr: {} });
    else this.setState({ sheet: 'edit', editId: null, editFront: '', editBack: '', editSuspended: false, editErr: {} });
  }
  // Undo puts back just this card (at its old place) and its queue entries; later edits stay.
  restoreCard(card, idx, queueBefore) {
    var cards = this.state.cards.filter(function (c) { return c.id !== card.id; });
    cards.splice(Math.min(idx, cards.length), 0, card);
    var pos = this.state.pos, q = this.state.queue.slice();
    queueBefore.forEach(function (x, k) { if (x === card.id && k >= pos && q.indexOf(x, pos) < 0) q.splice(Math.min(k, q.length), 0, x); });
    this.setState({ cards: cards, queue: q, revealed: q[pos] === this.state.queue[pos] ? this.state.revealed : false });
  }
  dropFromQueue(id) {
    var pos = this.state.pos;
    return this.state.queue.filter(function (x, k) { return k < pos || x !== id; });
  }

  renderVals() {
    var self = this, st = this.state;
    var screen = st.stack[st.stack.length - 1];
    var is = {}; ['library', 'book', 'reader', 'player', 'study', 'deck', 'review', 'librarian', 'chats', 'settings', 'sources'].forEach(function (k) { is[k] = screen === k; });
    var root = st.stack[0];
    var dark = st.appearance === 2 || (st.appearance === 0 && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);

    var openBook = function (title) {
      return function () { if (title === 'Moby-Dick') self.go('book'); else self.say('Only Moby-Dick is wired up in this prototype.'); };
    };
    var allBooks = [
      { k: 'moby', progress: 0.03, downloaded: st.downloaded },
      { k: 'ody', progress: 0.38, downloaded: true },
      { k: 'tfs', progress: 0.15, downloaded: false },
      { k: 'mid' }, { k: 'rose' }, { k: 'pride' }
    ].map(function (b) {
      var d = BOOKS[b.k];
      return { title: d[0], author: d[1], cover: SHELF[b.k], cvCls: LIGHT[b.k] ? 'cv light' : 'cv', thumb: THUMBS[b.k], pct: pct(b.progress || 0), pctNum: Math.round((b.progress || 0) * 100), progressLabel: Math.round((b.progress || 0) * 100) + '% read', downloaded: !!b.downloaded, open: openBook(d[0]) };
    });
    var q = st.query.trim().toLowerCase();
    var pool = st.dlOnly ? allBooks.filter(function (b) { return b.downloaded; }) : allBooks;
    var results = q ? pool.filter(function (b) { return (b.title + ' ' + b.author).toLowerCase().indexOf(q) >= 0; }) : [];
    var textResults = [];
    var textTotal = 0;
    if (q.length >= 2 && (!st.dlOnly || st.downloaded)) {
      ALL_TEXT.forEach(function (s, at) {
        var i = s.toLowerCase().indexOf(q);
        if (i >= 0) textTotal += 1;
        if (i < 0 || (!st.textAll && textResults.length >= 3)) return;
        var a = Math.max(0, i - 36);
        if (a > 0) { var sp = s.indexOf(' ', a); a = sp >= 0 && sp < i ? sp + 1 : a; }
        var end = i + q.length + 60, post = s.slice(i + q.length, end);
        textResults.push({ pre: (a > 0 ? '…' : '') + s.slice(a, i), hit: s.slice(i, i + q.length), post: post + (end < s.length ? '…' : ''), open: function () { self.go('reader', { readAlong: false, playing: false, searchHit: { at: at, start: i, len: q.length } }); } });
      });
    }

    // Reader clauses: read-along tint, or the exact search match.
    var clause = function (t, k, now) {
      var txt = /—$/.test(t) ? t : t + ' ', hs = st.searchHit ? [].concat(st.searchHit) : [], h = hs.filter(function (x) { return x.at === k; })[0], found = !st.readAlong && !!h;
      return { pre: found ? txt.slice(0, h.start) : txt, hit: found ? txt.slice(h.start, h.start + h.len) : '', post: found ? txt.slice(h.start + h.len) : '', isFound: found,
        cls: 'spoken' + (now ? ' now' : ''), now: now ? 'true' : 'false', found: found && hs.indexOf(h) === 0 ? 'true' : 'false', place: k === ALL_TEXT.length - 1 ? 'true' : 'false' };
    };
    // Playback
    var e = st.elapsed, sIdx = -1;
    for (var i = 0; i < ALL_TEXT.length; i++) if (e >= SENT_AT[i]) sIdx = i;
    if (e >= SYNC_END) sIdx = -1;
    var speedLabel = (st.speed === 1 ? '1' : String(st.speed)) + '×';
    var leftAt = function (sec) { sec = sec / st.speed; return sec < 60 ? 'under 1 min' : fmtLeft(sec); };

    // Cards
    var active = st.cards.filter(function (c) { return !c.suspended; });
    var due = active.filter(function (c) { return c.due; });
    var suspended = st.cards.filter(function (c) { return c.suspended; });
    var deckList = st.filter === 'due' ? due : st.filter === 'suspended' ? suspended : st.cards;
    var reviewCard = st.cards.find(function (c) { return c.id === st.queue[st.pos]; });
    var reviewActive = is.review && !!reviewCard;
    var soon = active.filter(function (c) { return c.soon; });
    var daysOf = function (c) { if (c.due) return 0; if (c.soon) return 0.01; var m = /in (\d+) day/.exec(c.when); return /tomorrow/.test(c.when) ? 1 : m ? Number(m[1]) : 99; };
    var nextDays = Math.min(1, active.reduce(function (n, c) { return Math.min(n, daysOf(c)); }, 99)); // The Odyssey deck is due tomorrow (see Study)
    var nextLabel = soon.length ? plural(soon.length, 'card') + ' to try again in 10 minutes.' : nextDays === 0 ? plural(due.length, 'card') + (due.length === 1 ? ' is' : ' are') + ' still due today.' : nextDays === 1 ? 'Next review tomorrow.' : nextDays < 99 ? 'Next review in ' + nextDays + ' days.' : '';
    var uniq = st.queue.filter(function (x, k) { return st.queue.indexOf(x) === k; });
    var isRepeat = !!reviewCard && st.queue.indexOf(reviewCard.id) < st.pos;
    var leftUnique = st.queue.slice(st.pos).filter(function (x, k, arr) { return arr.indexOf(x) === k; }).length;
    var doneCount = uniq.length - leftUnique;
    var repeatsLeft = st.queue.slice(st.pos).filter(function (x, k) { return st.queue.indexOf(x) < st.pos + k; }).length;
    var firstTry = st.seen.filter(function (x) { return st.missed.indexOf(x) < 0; }).length;
    var editing = st.cards.find(function (c) { return c.id === st.editId; });
    var totalCards = 86 + st.cards.length;

    // Librarian
    var chat = this.currentChat() || { messages: [], about: 'Moby-Dick', moby: true };
    var cq = st.chatQuery.trim().toLowerCase();
    var matches = function (c) {
      if (!cq) return true;
      return (c.title + ' ' + c.about + ' ' + c.messages.map(function (m) { return m.text; }).join(' ')).toLowerCase().indexOf(cq) >= 0;
    };
    var groups = ['Today', 'This week', 'Earlier'].map(function (g) {
      return { label: g, items: st.chats.filter(function (c) { return c.group === g && c.messages.length && matches(c); }).sort(function (x, y) { return (y.at || 0) - (x.at || 0); }).map(function (c) {
        var cur = c.id === st.chatId;
        return { title: c.title, sub: c.about, when: c.when, cls: 'row chatrow' + (cur ? ' current' : ''), current: cur ? 'true' : 'false', open: function () { self.setState({ chatId: c.id, stack: st.stack.slice(0, -1) }); } };
      }) };
    }).filter(function (g) { return g.items.length; });
    var SUGG = [['Recap so far', 'Recap so far'], ['Make flashcards', 'Make flashcards'], ['Who is Cato?', 'Who is Cato?']];
    var sugg = chat.moby ? SUGG.filter(function (s) { return !(s[0] === 'Make flashcards' && st.moreMade) && (chat.used || []).indexOf(s[1]) < 0; }) : [];
    var draft = st.drafts[st.chatId] || '';
    var askLabel = is.book ? 'Ask ' + st.librarian + ' about Moby-Dick' : 'Ask ' + st.librarian + ', your librarian';
    var chatAbout = chat.about === 'Whole library' ? 'your library' : chat.about;

    var needsAll = {
      tfs: { title: 'Thinking, Fast and Slow', author: 'KFX file, from Calibre library', cover: THUMBS.tfs, reason: 'Looks like a second copy', action: 'Merge', done: 'Merged into Thinking, Fast and Slow.' },
      lec: { title: 'phil-101-lecture-03.mp3', author: 'MP3, from Books', cover: '', reason: 'No details found', action: 'Find details', done: 'Matched to Lecture 3: Plato’s Republic.' }
    };
    var needs = st.needs.map(function (k) {
      var n = needsAll[k];
      return Object.assign({}, n, { fixAria: n.action === 'Merge' ? 'Merge ' + n.title : 'Find details for ' + n.title, shown: /\.\w+$/.test(n.title) ? midEllipsis(n.title, 24) : n.title, hasCover: !!n.cover, noCover: !n.cover, fix: function () {
        var before = self.state.needs;
        self.setState({ needs: before.filter(function (x) { return x !== k; }) });
        self.say(n.done, 'Undo', function () { self.setState({ needs: before }); });
      } });
    });
    var dlBooks = allBooks.filter(function (b) { return b.downloaded; });
    var sheetTitles = { stopJob: 'Stop making the audiobook?', bookActions: 'Book actions', approve: 'Make a new audiobook', formats: 'Formats', chapters: 'Chapters', profiles: 'Librarian’s name', edit: 'Edit card', choice: 'Choose' };

    // Choice sheets (settings)
    var radio = function (on) { return on ? 'radio on' : 'radio'; };
    var choice = { title: '', note: '', hasNote: false, options: [], hasConfirm: false, instant: false, confirm: function () {}, confirmLabel: '' };
    if (st.choice === 'newCards') choice = { title: 'New cards a day', instant: true, hasNote: true, note: 'Reviews of cards you’ve already seen are never limited.', hasConfirm: false, confirm: function () {}, confirmLabel: '',
      options: NEW_CARDS.map(function (n, k) { return { label: String(n[0]), detail: n[1], hasDetail: true, aria: st.newCards === k ? 'true' : 'false', tab: st.newCards === k ? '0' : '-1', radio: radio(st.newCards === k), pick: function () { self.setState({ newCards: k, sheet: null }); } }; }) };
    if (st.choice === 'appearance') choice = { title: 'Appearance', instant: true, hasNote: false, note: '', hasConfirm: false, confirm: function () {}, confirmLabel: '',
      options: APPEARANCE.map(function (a, k) { return { label: a[0], detail: a[1], hasDetail: !!a[1], aria: st.appearance === k ? 'true' : 'false', tab: st.appearance === k ? '0' : '-1', radio: radio(st.appearance === k), pick: function () { self.setState({ appearance: k, sheet: null }); } }; }) };
    var instantChoice = function (title, list, cur, key) {
      return { title: title, instant: true, hasNote: false, note: '', hasConfirm: false, confirm: function () {}, confirmLabel: '',
        options: list.map(function (lab, k) { return { label: lab, detail: '', hasDetail: false, aria: cur === k ? 'true' : 'false', tab: cur === k ? '0' : '-1', radio: radio(cur === k), pick: function () { var o = { sheet: null }; o[key] = key === 'speed' ? SPEEDS[k] : k; self.setState(o); } }; }) };
    };
    if (st.choice === 'speed') choice = instantChoice('Playback speed', SPEEDS.map(function (s) { return s + '×'; }), SPEEDS.indexOf(st.speed), 'speed');
    if (st.choice === 'sleep') choice = instantChoice('Sleep timer', SLEEP, st.sleep, 'sleep');
    if (st.choice === 'anki') {
      var mobyCount = st.cards.length;
      choice = { title: 'Export to Anki', instant: false, hasNote: true, note: 'Cards keep their schedule and a link back to the passage.', hasConfirm: true, confirmLabel: 'Export',
        options: [['all', 'All decks', totalCards + ' cards from 4 books'], ['moby', 'Moby-Dick only', mobyCount + ' cards']].map(function (o) { return { label: o[1], detail: o[2], hasDetail: true, aria: st.ankiScope === o[0] ? 'true' : 'false', tab: st.ankiScope === o[0] ? '0' : '-1', radio: radio(st.ankiScope === o[0]), pick: function () { self.setState({ ankiScope: o[0] }); } }; }),
        confirm: function () { var n = self.state.ankiScope === 'all' ? totalCards : mobyCount; self.setState({ sheet: null }); self.say('Saved carrel-cards.apkg with ' + n + ' cards.', 'Share', function () { self.say('This opens Android’s share sheet.'); }); } };
    }

    var JOB_SO_FAR = 4.2; // what the running sample job has cost so far; it counts as it happens
    var spentNow = st.spent + (st.job ? JOB_SO_FAR : 0);
    var showBar = is.library || is.study || is.settings;
    var showMini = showBar || is.deck || is.sources;
    var toast = st.toast;
    var fabOn = st.ai && is.book && !toast;
    var scrollPad = toast && showBar ? '168px' : '104px';
    var snackBottom = is.reader ? (st.readAlong ? '80px' : '48px') : is.deck ? (due.length ? '88px' : '16px') : is.review ? '104px' : is.librarian ? '128px' : '16px';
    var editingSuspended = editing && editing.suspended;

    return {
      theme: dark ? 'dark' : 'light',
      is: is, moby: COVERS.moby, mobyThumb: THUMBS.moby, thumbs: THUMBS,
      screenRef: function (el) { self.screenEl = el; },
      tabs: { library: root === 'library' ? 'page' : 'false', study: root === 'study' ? 'page' : 'false', settings: root === 'settings' ? 'page' : 'false' },
      showBar: showBar, showMini: showMini, showBottom: showBar || showMini, scrollPad: scrollPad, miniGap: showBar ? 'var(--space-2)' : 'var(--space-3)',
      fabInBar: false, fabFloat: fabOn, fabExtended: is.book && !st.scrolled, fabText: 'Ask ' + st.librarian,
      fabClass: is.book && !st.scrolled ? 'fab ext' : 'fab',
      hasToastBar: !!toast && !st.sheet && (showBar || showMini), hasToastFloat: !!toast && !st.sheet && !(showBar || showMini), snackBottom: snackBottom,
      toast: { text: toast ? toast.text : '', hasAction: !!(toast && toast.action), action: toast ? toast.action : '', act: function () { var f = self.state.toast && self.state.toast.fn; self.setState({ toast: null }); if (f) f(); } },
      ai: st.ai, aiChecked: st.ai ? 'true' : 'false', switchClass: st.ai ? 'switch on' : 'switch', askLabel: askLabel, librarianName: st.librarian,
      goLibrary: function () { self.tab('library'); }, goStudy: function () { self.tab('study'); }, goSettings: function () { self.tab('settings'); },
      back: function () { self.back(); },
      onScroll: function (ev) { if (is.library) self.libTop = ev.target.scrollTop; var s = ev.target.scrollTop > (is.book ? 36 : 44); if (s !== self.state.scrolled) self.setState({ scrolled: s }); },
      libRef: function (el) { self.libEl = el; },
      barClass: 'topbar' + (st.scrolled ? ' lift' : ''),
      rootBarClass: 'topbar clear' + (st.scrolled ? ' lift' : ''),

      // Library
      query: st.query, onQuery: function (ev) { self.setState({ query: ev.target.value, textAll: false }); }, clearQuery: function () { self.setState({ query: '', textAll: false }); },
      searching: !!q, notSearching: !q, queryShown: st.query.trim(), dlOnly: st.dlOnly, notDlOnly: !st.dlOnly,
      searchScope: q.length < 2 ? (st.dlOnly ? 'Searching titles and authors on this phone.' : 'Searching titles and authors.') : st.dlOnly ? 'Searched the ' + plural(dlBooks.length, 'book') + ' on this phone.' : 'Searched titles, authors and the text of 412 books.',
      results: results, textResults: textResults, hasBookResults: results.length > 0, hasTextResults: textResults.length > 0,
      noBookLine: !!q && !results.length && textResults.length > 0, noTextLine: !!q && results.length > 0 && !textResults.length,
      noTextText: q.length < 2 ? 'Type another letter to search inside books.' : 'No passages match.',
      noResults: !!q && !results.length && !textResults.length, noResultsTitle: 'Nothing matches “' + st.query.trim() + '”',
      noResultsBody: q.length < 2 ? 'Type another letter to search inside books too.' : st.dlOnly ? 'Only books on this phone were searched.' : 'Check the spelling, or try fewer words.',
      textGroupLabel: 'In the text · ' + textTotal, mobyThumbSmall: THUMBS.moby,
      textMore: textTotal > textResults.length, textMoreLabel: 'Show all ' + textTotal + ' passages', showAllText: function () { self.setState({ textAll: true }); },
      dlOnlyPressed: st.dlOnly ? 'true' : 'false', toggleDlOnly: function () { self.setState({ dlOnly: !self.state.dlOnly }); },
      showDlOnly: !q && st.dlOnly, deckShadow: st.scrolled ? '0 1px 0 var(--border)' : 'none', showShelves: !q && !st.dlOnly, dlBooks: dlBooks,
      continueBooks: allBooks.slice(0, 3), recentBooks: allBooks.slice(3),
      toastShelves: function () { self.say('Shelves aren’t in this prototype.'); }, toastAuthors: function () { self.say('Browsing by author isn’t in this prototype.'); },
      mobyNoAuthor: SHELF.moby, searchScopeShown: q.length < 2 || st.dlOnly,
      toastAllBooks: function () { self.say('The full library grid isn’t in this prototype.'); },
      toastDownloads: function () { self.say(st.downloaded ? 'On this phone: Moby-Dick and The Odyssey, 1.4 GB.' : 'On this phone: The Odyssey, 1.0 GB.'); },
      downloadsCaption: st.downloaded ? '2 books · 1.4 GB on this phone' : '1 book · 1.0 GB on this phone',

      // Book
      downloaded: st.downloaded, notDownloaded: !st.downloaded, readLabel: 'Read',
      openBookActions: function () { self.setState({ sheet: 'bookActions' }); },
      openFormats: function () { self.setState({ sheet: 'formats' }); },
      openReader: function () { self.go('reader', { readAlong: false, playing: false, placeMark: true }); },
      hasAudioPos: st.elapsed > 0, audioRowLabel: st.playing ? 'Now playing · ' + leftAt(CH_LEN - e) + ' left' : 'Listened to ' + fmt(e) + ' of ' + fmt(CH_LEN),
      bookPad: toast ? '168px' : '96px',
      openPlayer: function () { self.go('player'); },
      listen: function () { if (self.state.playing) self.setState({ playing: false }); else self.go('player', { playing: true }); },
      notPlaying: !st.playing, listenLabel: 'Listen', listenAria: st.playing ? 'Pause audiobook' : 'Listen to audiobook',
      fabBottom: toast ? '92px' : '24px',
      openDeck: function () { self.go('deck', { filter: 'all' }); },
      openLibrarian: function () {
        // From a book, continue that book's latest chat (or start one); elsewhere, the last chat.
        if (is.book) { var mc = self.state.chats.filter(function (c) { return c.moby && c.messages.length; }).sort(function (x, y) { return (y.at || 0) - (x.at || 0); })[0]; if (mc) { self.go('librarian', { chatId: mc.id }); return; } }
        self.go('librarian');
      },
      toastNotes: function () { self.say('Notes and highlights aren’t in this prototype.'); },
      deckDueLabel: due.length ? due.length + ' due' : active.length + ' cards',

      // Playback
      playing: st.playing, playIcon: st.playing ? 'pause' : 'play', playLabel: st.playing ? 'Pause' : 'Play',
      togglePlay: function () { self.setState({ playing: !self.state.playing }); },
      back30: function () { self.setState({ elapsed: Math.max(0, self.state.elapsed - 30) }); },
      fwd30: function () { self.setState({ elapsed: Math.min(CH_LEN, self.state.elapsed + 30) }); },
      onSeek: function (ev) { self.setState({ elapsed: Number(ev.target.value) }); },
      elapsedInt: Math.round(e), chapterPct: pct(e / CH_LEN), chapterPctNum: Math.round(e / CH_LEN * 100), elapsedLabel: fmt(e), chapterRemaining: '-' + fmt(CH_LEN - e), readLeftLabel: 'About 6 min left in chapter',
      chapterLeftLabel: leftAt(CH_LEN - e) + ' left in chapter', chapterLeftShort: leftAt(CH_LEN - e) + ' left',
      bookLeftLabel: leftAt(BOOK_LEFT - (e - 112)) + ' left in book',
      nowPlayingLabel: (st.playing ? 'Now playing · ' : 'Paused · ') + leftAt(CH_LEN - e) + ' left' + (st.speed === 1 ? '' : ' at ' + speedLabel),
      chaptersSub: '135 chapters · ' + leftAt(BOOK_LEFT - (e - 112)) + ' left' + (st.speed === 1 ? '' : ' at ' + speedLabel),
      prevChapter: function () { if (self.state.elapsed > 3) self.setState({ elapsed: 0 }); else self.say('This is the first chapter.'); },
      nextChapter: function () { self.say('Only chapter 1 is in this prototype.'); },
      speedLabel: speedLabel, sleepLabel: st.sleep ? SLEEP[st.sleep] : 'Sleep',
      openSpeed: function () { self.setState({ sheet: 'choice', choice: 'speed' }); },
      openSleep: function () { self.setState({ sheet: 'choice', choice: 'sleep' }); },
      sleepAria: SLEEP[st.sleep],
      openChapters: function () { self.setState({ sheet: 'chapters' }); },
      readAlong: st.readAlong, notReadAlong: !st.readAlong,
      startReadAlong: function () { self.setState({ readAlong: true, playing: true }); },
      toggleReadAlong: function () { var on = !self.state.readAlong; self.setState({ readAlong: on, playing: on }); },
      readAlongPressed: st.readAlong ? 'true' : 'false', readAlongBtnClass: st.readAlong ? 'iconbtn on' : 'iconbtn',
      ruleRef: function (el) { self.ruleEl = el; },
      pageClass: 'page scroll' + (st.readerScrolled ? ' scrolled' : ''),
      para3: PARA3, raTitle: st.playing ? 'Reading along' : 'Paused',
      stopReadAlong: function () { self.setState({ readAlong: false, playing: false }); },
      readAlongFromPlayer: function () { self.go('reader', { readAlong: true }); },
      openReaderChapters: function () { self.setState({ sheet: 'chapters' }); },
      sentences: SENTENCES.map(function (t, k) { return clause(t, k, st.readAlong && k === sIdx); }),
      para2: PARA2.map(function (t, k) { return clause(t, SENTENCES.length + k, st.readAlong && SENTENCES.length + k === sIdx); }),
      raCaption: sIdx < 0 ? (e >= SYNC_END ? 'Text not synced past here in this sample' : 'Synced text starts at 1:10') : leftAt(CH_LEN - e) + ' left in chapter',
      readerScrolled: st.readerScrolled,
      onReaderScroll: function (ev) { if (Date.now() > (self.quietUntil || 0) && self.state.placeMark) self.setState({ placeMark: false }); if (!self.state.readAlong && self.state.searchHit == null && !self.state.cite && Date.now() > (self.quietUntil || 0)) self.readTop = ev.target.scrollTop; var s = ev.target.scrollTop > 24; if (s !== self.state.readerScrolled) self.setState({ readerScrolled: s }); },
      pageRef: function (el) { self.pageEl = el; },
      toastText: function () { self.say('Font, size, spacing and page colour live here.'); },
      toastSearch: function () { self.say('Search inside the book isn’t in this prototype.'); },
      chapters: CHAPTERS.map(function (c) { var cur = c[0] === '1'; return { n: c[0], title: c[1], len: c[2], current: cur, aria: cur ? 'true' : 'false', titleCls: cur ? 'body-strong accent' : 'body', pick: function () { self.setState({ sheet: null }); if (!cur) self.say('Only chapter 1 is in this prototype.'); } }; }),

      // Study
      hasDue: due.length > 0, dueShort: due.length + ' due',
      dueTitle: due.length ? (due.length === 1 ? '1 card due' : due.length + ' cards due') : soon.length ? 'Caught up for now' : 'You’re all caught up',
      dueCaption: due.length ? 'About ' + plural(Math.max(1, Math.round(due.length / 2)), 'minute') + ' · all from Moby-Dick' : soon.length ? plural(soon.length, 'Moby-Dick card') + ' come back in 10 minutes.' : 'Next review tomorrow, from The Odyssey.',
      startReview: function () { self.startReview(); },
      totalCardsLabel: totalCards + ' cards',
      mobyDeckLabel: plural(st.cards.length, 'card') + (suspended.length ? ' · ' + suspended.length + ' suspended' : '') + (!due.length && soon.length ? ' · ' + soon.length + ' due in 10 minutes' : ''),
      toastOtherDeck: function () { self.say('Only the Moby-Dick deck is wired up in this prototype.'); },
      dueMinutes: 'About ' + plural(Math.max(1, Math.round(due.length / 2)), 'minute'), showDueCard: due.length > 0 && st.filter !== 'suspended',
      filterOpts: [['all', 'All', st.cards.length], ['due', 'Due', due.length], ['suspended', 'Suspended', suspended.length]].map(function (o) { return { word: o[1], count: o[2] || '', pressed: st.filter === o[0] ? 'true' : 'false', pick: function () { self.setState({ filter: o[0] }); } }; }),
      deckGroups: [['New', due.filter(function (c) { return c.isNew; })], ['Due now', due.filter(function (c) { return !c.isNew; })],
        ['Later', active.filter(function (c) { return !c.due; }).map(function (c, k) { return [c, k]; }).sort(function (x, y) { return (daysOf(x[0]) - daysOf(y[0])) || (x[1] - y[1]); }).map(function (x) { return x[0]; })],
        ['Suspended', suspended]].filter(function (gp) {
        return gp[1].length && (st.filter === 'all' || (st.filter === 'due' && (gp[0] === 'Due now' || gp[0] === 'New')) || (st.filter === 'suspended' && gp[0] === 'Suspended'));
      }).map(function (gp) {
        var showCount = !((gp[0] === 'Due now') && due.length > 0 && st.filter !== 'suspended' && !due.some(function (c) { return c.isNew; }));
        return { label: gp[0] + (showCount ? ' · ' + gp[1].length : ''), items: gp[1].map(function (c) {
          var w = c.suspended ? '' : c.due ? '' : c.soon ? 'In 10 minutes' : c.when.replace('Due in', 'In').replace('Due tomorrow', 'Tomorrow');
          return { front: c.front, when: w, hasMeta: !!w, edit: function () { self.openEdit(c); } };
        }) };
      }),
      deckEmpty: deckList.length === 0,
      deckEmptyTitle: st.filter === 'suspended' ? 'No suspended cards' : st.filter === 'due' ? 'Nothing due' : 'No cards yet',
      deckEmptyBody: st.filter === 'suspended' ? 'Suspend a card to keep it out of reviews without deleting it.' : st.filter === 'due' ? (soon.length ? plural(soon.length, 'card') + ' to try again in 10 minutes.' : 'You’re all caught up on Moby-Dick.') : !st.ai ? 'Tap + to write one.' : 'Tap + to write one, or ask the librarian.',
      newCard: function () { self.openEdit(null); },
      reviewDueLabel: 'Review ' + due.length + (due.length === 1 ? ' card' : ' cards'),

      // Review
      reviewActive: reviewActive, reviewDone: is.review && !reviewCard,
      card: reviewCard || { front: '', back: '' },
      cardAria: st.revealed ? 'Card, answer shown' : 'Card. Tap to show the answer',
      revealed: st.revealed, notRevealed: !st.revealed,
      reveal: function () { self.setState({ revealed: true }); },
      grades: GRADES.map(function (g) { return { label: g[0], next: g[1], cls: 'grade', aria: g[0] + (g[2] ? ', try again in 10 minutes' : ', next in ' + g[1]), pick: function () { self.grade(g); } }; }),
      canUndoGrade: is.review && !!st.lastGrade, ansRef: function (el) { self.ansEl = el; }, doneRef: function (el) { self.doneEl = el; }, undoGrade: function () { self.undoGrade(); }, undoAria: st.lastGrade ? 'Undo “' + st.lastGrade.label + '”' : 'Undo',
      reviewCounter: isRepeat ? 'Again · ' + repeatsLeft + ' left' : Math.min(st.seen.length + 1, uniq.length) + ' of ' + uniq.length,
      reviewPct: pct(uniq.length ? doneCount / uniq.length : 0), reviewDoneCount: doneCount, reviewTotal: uniq.length,
      qRef: function (el) { self.qEl = el; },
      qAria: reviewCard ? (isRepeat ? 'Again. ' : 'Card ' + Math.min(st.seen.length + 1, uniq.length) + ' of ' + uniq.length + '. ') + reviewCard.front : '',
      reviewTitlePad: reviewActive ? '0' : 'var(--space-3)',
      reviewTitle: reviewActive ? 'Review · ' + (isRepeat ? 'again, ' + repeatsLeft + ' left' : Math.min(st.seen.length + 1, uniq.length) + ' of ' + uniq.length) : 'Review',
      reviewDoneText: doneCount + ' of ' + uniq.length + ' completed',
      doneTitle: due.length || soon.length ? 'Review complete' : 'All done for today', hasDoneSummary: st.seen.length > 0, showReviewBar: reviewActive,
      doneStat: nextLabel,
      editCurrent: function () { if (reviewCard) self.openEdit(reviewCard); },
      doneSummary: 'You remembered ' + firstTry + ' of ' + st.seen.length + ' on the first try.',
      keepReading: function () { self.setState({ stack: ['library', 'book', 'reader'], readAlong: false, playing: false, sheet: null, searchHit: null }); },

      // Librarian
      msgRef: function (el) { self.msgEl = el; },
      chatAbout: chatAbout,
      chatContext: chat.moby ? 'Moby-Dick · no spoilers' : chat.about,
      scopeAria: st.librarian + '. ' + (chat.moby ? 'Moby-Dick, up to where you are. About spoilers' : chat.about),
      noDueNow: due.length === 0, reviewNowLabel: due.length ? 'Review ' + due.length + (due.length === 1 ? ' card' : ' cards') : 'Nothing due',
      explainScope: function () { self.say(chat.moby ? self.state.librarian + ' reads only as far as you’ve got, in the book or the audiobook: chapter 1, paragraph 2.' : 'This chat is about ' + chatAbout + '.'); },
      chatEmpty: chat.messages.length === 0,
      messages: chat.messages.map(function (m) {
        return { you: m.role === 'you', lib: m.role !== 'you', text: m.text, name: m.name || st.librarian, hasActions: !!m.hasActions,
          cites: (m.cites || []).map(function (c) { return { label: c.label, open: function () { if (chat.moby) { var hits = (c.phrases || []).map(function (ph) { for (var k = 0; k < ALL_TEXT.length; k++) { var ix = ALL_TEXT[k].indexOf(ph); if (ix >= 0) return { at: k, start: ix, len: ph.length }; } return null; }).filter(Boolean);
              self.go('reader', { readAlong: false, playing: false, cite: 'p1', searchHit: hits.length ? hits : null }); self.say('Opened at ' + c.label.toLowerCase() + '. Your place is kept.'); } else self.say('Only Moby-Dick opens in this prototype.'); } }; }),
          review: function () { self.startReview(); }, deck: function () { self.go('deck', { filter: 'all' }); } };
      }),
      typing: st.typing, suggestions: sugg.map(function (s) { return { text: s[0], long: s[1], ask: function () { self.send(s[1], true); } }; }),
      chipsRef: function (el) { self.chipsEl = el; }, onChipsScroll: function () { self.chipsMore(); },
      toastHold: function () { self.holdToast(); }, toastRelease: function () { self.releaseToast(); }, hasSuggestions: sugg.length > 0 && !st.typing,
      showSuggChips: sugg.length > 0 && !st.typing && chat.messages.length > 0,
      composerPlaceholder: 'Ask about ' + chatAbout,
      draft: draft, onDraft: function (ev) { var d = Object.assign({}, self.state.drafts); d[self.state.chatId] = ev.target.value; self.setState({ drafts: d }); },
      sendDisabled: !draft.trim() || st.typing,
      onSend: function (ev) { ev.preventDefault(); self.send(self.state.drafts[self.state.chatId] || ''); },
      openChats: function () { self.setState({ chatQuery: '' }); self.go('chats'); },
      newChat: function () {
        var n = self.state.newChats + 1, id = 'n' + n;
        var fresh = { id: id, at: self.state.clock + 1, title: 'New chat', about: 'Moby-Dick', when: 'Now', group: 'Today', moby: true, messages: [], used: [] };
        var stack = self.state.stack[self.state.stack.length - 1] === 'chats' ? self.state.stack.slice(0, -1) : self.state.stack;
        self.setState({ chats: [fresh].concat(self.state.chats), chatId: id, newChats: n, stack: stack, clock: self.state.clock + 1 });
      },
      chatQuery: st.chatQuery, onChatQuery: function (ev) { self.setState({ chatQuery: ev.target.value }); },
      clearChatQuery: function () { self.setState({ chatQuery: '' }); },
      chatSearching: !!cq, chatQueryShown: st.chatQuery.trim(),
      chatGroups: groups, noChats: groups.length === 0,

      // Settings
      toastServer: function () { self.say('Server address, account and app updates live here.'); },
      openSources: function () { self.go('sources'); },
      sourcesCaption: '3 watched folders',
      hasNeeds: needs.length > 0, needsCount: needs.length, needsBadge: needs.length + (needs.length === 1 ? ' needs' : ' need') + ' a look',
      newCardsLabel: String(NEW_CARDS[st.newCards][0]),
      openNewCards: function () { self.setState({ sheet: 'choice', choice: 'newCards' }); },
      openAnki: function () { self.setState({ sheet: 'choice', choice: 'anki' }); },
      openAppearance: function () { self.setState({ sheet: 'choice', choice: 'appearance' }); },
      choice: choice,
      aiCaption: st.ai ? 'You approve audiobook costs first. Chats and AI-made cards use your monthly budget.' : st.job ? 'Nothing new is sent to an AI service. The audiobook already being made carries on; you can stop it from the book.' : 'Nothing is sent to an AI service.',
      spendLabel: '$' + spentNow.toFixed(2) + ' of your $10 monthly limit', leftLabel: '$' + Math.max(0, 10 - spentNow).toFixed(2) + ' left',
      toggleAi: function () { self.setState({ ai: !self.state.ai }); },
      openProfiles: function () { self.setState({ sheet: 'profiles', nameDraft: self.state.librarian }); },
      nameDraft: st.nameDraft, onNameDraft: function (ev) { self.setState({ nameDraft: ev.target.value }); },
      saveName: function (ev) { ev.preventDefault(); var n = (self.state.nameDraft || '').trim().slice(0, 24) || 'Carrel'; self.setState({ librarian: n, sheet: null }); if (n !== st.librarian) self.say('Your librarian is now called ' + n + '.'); },
      resetName: function () { self.setState({ nameDraft: 'Carrel' }); }, nameIsDefault: (st.nameDraft || '').trim() === 'Carrel',
      toastProviders: function () { self.say('AI services, models and the monthly limit are set here.'); },
      appearance: APPEARANCE[st.appearance][0],

      // Sources
      sources: [
        { name: 'Books', path: '/srv/books · 318 books' },
        { name: 'Calibre library', path: '/srv/calibre · 61 books' },
        { name: 'Libation', path: '/srv/libation · 33 audiobooks' }
      ].map(function (s) { return Object.assign({}, s, { open: function () { self.say(s.name + ' isn’t editable in this prototype.'); } }); }),
      addSource: function () { self.say('This opens a folder picker on your server.'); },
      scanNow: function () { self.setState({ scanned: true }); self.say('Checked 3 folders. Nothing new.'); },
      scanLabel: st.scanned ? 'Last checked just now' : 'Last checked 2 minutes ago',
      needs: needs, noNeeds: needs.length === 0, needsLabel: 'Needs a look' + (needs.length ? ' · ' + needs.length : ''),
      recentAdds: [
        { cover: THUMBS.mid, title: 'Middlemarch', note: 'Ebook, from Books' },
        { cover: THUMBS.ody, title: 'The Odyssey', note: 'Audiobook, joined to your ebook' },
        { cover: THUMBS.pride, title: 'Pride and Prejudice', note: 'Ebook, from Calibre library' }
      ],

      // Sheets
      sheetOpen: !!st.sheet, sheetTitle: sheetTitles[st.sheet] || '',
      sheetRef: function (el) { self.sheetEl = el; },
      sheetKey: function (ev) {
        if (ev.key === 'Escape') { self.setState({ sheet: null }); return; }
        if (/^Arrow(Up|Down)$/.test(ev.key) && ev.target.getAttribute && ev.target.getAttribute('role') === 'radio') {
          var all = [].slice.call(ev.target.parentNode.parentNode.querySelectorAll('[role="radio"]')), i = all.indexOf(ev.target);
          var nx = all[(i + (ev.key === 'ArrowDown' ? 1 : all.length - 1)) % all.length];
          if (nx) { ev.preventDefault(); all.forEach(function (b) { b.tabIndex = b === nx ? 0 : -1; }); nx.focus(); }
        }
      },
      sheet: { stopJob: st.sheet === 'stopJob', bookActions: st.sheet === 'bookActions', approve: st.sheet === 'approve', formats: st.sheet === 'formats', chapters: st.sheet === 'chapters', profiles: st.sheet === 'profiles', edit: st.sheet === 'edit', choice: st.sheet === 'choice' },
      closeSheet: function () { self.setState({ sheet: null }); },
      openApprove: function () { self.setState({ sheet: 'approve' }); },
      approveJob: function () { self.setState({ sheet: null, job: 'audiobook' }); self.say('Making the audiobook, up to $64. Carrel will tell you when it’s ready.'); },
      jobRunning: st.job === 'audiobook', canMakeAudiobook: st.ai && !st.job, jobCaption: '$4.20 so far · up to $64 · about 3 hours left',
      askStopJob: function () { self.setState({ sheet: 'stopJob' }); },
      stopJob: function () { self.setState({ sheet: null, job: null, spent: Math.round((self.state.spent + JOB_SO_FAR) * 100) / 100 }); self.say('Stopped. The $4.20 already spent isn’t refunded.'); },
      // You read further in the ebook than you've listened: offer a one-tap jump (never automatic).
      showJump: !st.jumpHidden && st.elapsed < SENT_AT[ALL_TEXT.length - 1], jumpToRead: function () { self.setState({ elapsed: SENT_AT[ALL_TEXT.length - 1], jumpHidden: true }); }, hideJump: function () { self.setState({ jumpHidden: true }); },
      toastSync: function () { self.setState({ sheet: null }); self.say('Text and audio are already in sync.'); },
      toastConvert: function () { self.setState({ sheet: null }); self.say('Converting isn’t in this prototype.'); },
      downloadLabel: st.downloaded ? 'Remove from this phone' : 'Download to this phone',
      downloadCaption: st.downloaded ? 'Frees 412 MB. It still streams from your server.' : 'Ebook and audiobook, 412 MB',
      toggleDownload: function () {
        var d = !self.state.downloaded; self.setState({ downloaded: d, sheet: null });
        if (d) self.say('Downloading Moby-Dick.');
        else self.say('Removed from this phone.', 'Undo', function () { self.setState({ downloaded: true }); });
      },
      toastShelf: function () { self.setState({ sheet: null }); self.say('Shelves aren’t in this prototype.'); },
      toastEdit: function () { self.setState({ sheet: null }); self.say('Editing details isn’t in this prototype.'); },
      toastDelete: function () { self.setState({ sheet: null }); self.say('Deleting is turned off in this prototype.'); },
      formats: [
        { name: 'EPUB', detail: 'Ebook · 1.1 MB · opens when you read' },
        { name: 'KFX', detail: 'Kindle file · stored, can’t be opened here' },
        { name: 'M4B', detail: 'Audiobook · 410 MB · plays when you listen' }
      ].map(function (f) { return Object.assign(f, { pick: function () { self.say(f.name === 'KFX' ? 'KFX can’t be opened here. Convert it from the book’s menu.' : f.name + ' is the file Carrel opens.'); } }); }),

      // Card editor
      editTitle: editing ? 'Edit card' : 'New card',
      editExisting: !!editing,
      editFront: st.editFront, editBack: st.editBack,
      onEditFront: function (ev) { self.setState({ editFront: ev.target.value, editErr: Object.assign({}, self.state.editErr, { front: false }) }); },
      onEditBack: function (ev) { self.setState({ editBack: ev.target.value, editErr: Object.assign({}, self.state.editErr, { back: false }) }); },
      frontErr: !!st.editErr.front, backErr: !!st.editErr.back,
      frontInvalid: st.editErr.front ? 'true' : 'false', backInvalid: st.editErr.back ? 'true' : 'false',
      suspendLabel: editingSuspended ? 'Unsuspend' : 'Suspend',
      suspendCaption: editingSuspended ? 'It will come up in reviews again.' : 'Keep it out of reviews without deleting it.',
      editSuspendedAria: st.editSuspended ? 'true' : 'false', editSwitchClass: st.editSuspended ? 'switch on' : 'switch',
      toggleEditSuspended: function () { self.setState({ editSuspended: !self.state.editSuspended }); },
      saveCard: function (ev) {
        ev.preventDefault();
        var f = self.state.editFront.trim(), b = self.state.editBack.trim(), sus = self.state.editSuspended, id = self.state.editId;
        if (!f || !b) {
          self.setState({ editErr: { front: !f, back: !b } });
          self.later(function () { var el = document.getElementById(!f ? 'card-front' : 'card-back'); if (el) el.focus(); }, 0);
          return;
        }
        if (id) {
          var old = self.state.cards.find(function (c) { return c.id === id; }), idx = self.state.cards.indexOf(old), qBefore = self.state.queue;
          var changedSus = !!old && old.suspended !== sus;
          self.setState({ cards: self.state.cards.map(function (c) { return c.id === id ? Object.assign({}, c, { front: f, back: b, suspended: sus }) : c; }), queue: sus ? self.dropFromQueue(id) : self.state.queue, sheet: null, revealed: changedSus ? false : self.state.revealed });
          if (changedSus) self.say(sus ? 'Card suspended.' : 'Card back in reviews.', 'Undo', function () { self.restoreCard(Object.assign({}, old, { front: f, back: b }), idx, qBefore); });
          else self.say('Card saved.');
        } else {
          self.setState({ cards: [{ id: self.state.nextId, front: f, back: b, due: !sus, when: '', suspended: sus, isNew: true }].concat(self.state.cards), nextId: self.state.nextId + 1, sheet: null });
          self.say('Card added to the deck.');
        }
      },
      deleteCard: function () {
        var id = self.state.editId, old = self.state.cards.find(function (c) { return c.id === id; }), idx = self.state.cards.indexOf(old), qBefore = self.state.queue;
        self.setState({ cards: self.state.cards.filter(function (c) { return c.id !== id; }), queue: self.dropFromQueue(id), sheet: null, revealed: false });
        self.say('Card deleted.', 'Undo', function () { self.restoreCard(old, idx, qBefore); });
      }
    };
  }
}
