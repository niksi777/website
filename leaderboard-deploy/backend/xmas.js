// Niksi X Reels calendar (January 2027): 30 doors, a prize a day, winners drawn on a wheel where every ticket has
// its own place. It is the Christmas calendar of December 2026 run again, which is why the routes and the files
// are still called xmas. The places and the winners come from a provably fair seed (see "provably fair" below).
// Tickets come from Reels deposits that the owner confirms in a Discord ticket (ticket-bot/xmas.js):
// $50 = 1 ticket, bigger single deposits give extra tickets, and every third day in a row is doubled (see ticketsFor).
// The December calendar is kept untouched in xmas-calendar.json.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_PATH = path.join(__dirname, '../../niksi-x-reels-calendar.json');
const BOT_URL = 'http://127.0.0.1:3003';
const START = '2027-01-02'; // door 1, Danish date
const DAYS = 30;
const TOTAL_POOL = 1500;
const MAX_WINNERS = 10;
const SPIN_SECONDS = 7;
// [winners, dollars each, prize]: $40 a day, $75 on every seventh day and $200 behind the last door; sums to 1500.
// The owner can change any closed door on the admin page.
const DEFAULT_DAYS = Array.from({ length: DAYS }, (_, i) => [1, i + 1 === DAYS ? 200 : (i + 1) % 7 === 0 ? 75 : 40, 'Tip']);

function defaults() {
  const days = {};
  DEFAULT_DAYS.forEach(([count, amount, kind], i) => { days[i + 1] = { count, amount, prize: `$${amount} ${kind}`, opened: false, openedAt: null, winners: [] }; });
  return { days, entrants: {}, log: [] };
}
function load() {
  try {
    if (fs.existsSync(DATA_PATH)) return JSON.parse(fs.readFileSync(DATA_PATH, 'utf-8'));
  } catch (e) { console.error('[xmas] could not read data:', e.message); }
  return defaults();
}
let data = load();
// every door gets a secret seed up front; only its hash is shown until the door has been opened
(function ensureSeeds() {
  let changed = false;
  Object.values(data.days).forEach(d => { if (!d.seed) { d.seed = crypto.randomBytes(32).toString('hex'); changed = true; } });
  if (changed) try { fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2)); } catch (e) { console.error('[xmas] could not save seeds:', e.message); }
})();
function save() { fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2)); }

// dates are plain Danish calendar days, handled as UTC midnights so a day is always 24 hours
const DAY_MS = 86400000;
const dayMs = (date) => Date.parse(date + 'T00:00:00Z');
const danishDate = (at) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Copenhagen', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at || Date.now()));
const dateOfDoor = (day) => new Date(dayMs(START) + (day - 1) * DAY_MS).toISOString().slice(0, 10);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = (date) => MONTHS[Number(date.slice(5, 7)) - 1] + ' ' + Number(date.slice(8, 10));
const shortDate = (date) => MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3).toUpperCase() + ' ' + Number(date.slice(8, 10));
// the door of today in Denmark; 0 before the calendar starts, DAYS + 1 once it is over
function todayDay() {
  const n = Math.round((dayMs(danishDate()) - dayMs(START)) / DAY_MS) + 1;
  return n < 1 ? 0 : n > DAYS ? DAYS + 1 : n;
}

// ---- tickets for a deposit ----
// $50 = 1 ticket. One deposit of $250 gives 6, $500 gives 13 and $1,000 gives 28 (the bonus repeats for every full $1,000).
const DEPOSIT_PER_TICKET = 50;
function baseTickets(amount) {
  const a = Math.max(0, Number(amount) || 0);
  const rest = a % 1000;
  return Math.floor(a / DEPOSIT_PER_TICKET) + 8 * Math.floor(a / 1000) + (rest >= 500 ? 3 : rest >= 250 ? 1 : 0);
}
// how many days in a row, ending on 'date', this member has an approved deposit (with 'date' itself counted)
function streakOn(entrant, date) {
  const days = (entrant && entrant.depositDays) || {};
  let run = 1;
  for (let t = dayMs(date) - DAY_MS; days[new Date(t).toISOString().slice(0, 10)]; t -= DAY_MS) run++;
  return run;
}
// every third day in a row (day 3, 6, 9 ...) gives double tickets for the deposits sent in that day
function ticketsFor(entrant, amount, date) {
  const base = baseTickets(amount);
  const ok = /^\d{4}-\d{2}-\d{2}$/.test(String(date)) && dayMs(date) >= dayMs(START);
  const streak = ok && base > 0 ? streakOn(entrant, date) : 0;
  const doubled = streak > 0 && streak % 3 === 0;
  return { base, streak, doubled, tickets: doubled ? base * 2 : base };
}

function entrantList() {
  return Object.entries(data.entrants)
    .map(([id, e]) => ({ id, name: e.name, reels: e.reels || '', tickets: e.tickets || 0, deposit: e.deposit || 0, used: e.used || 0 }))
    .filter(e => e.tickets > 0)
    .sort((a, b) => b.tickets - a.tickets || a.name.localeCompare(b.name));
}

// ---- provably fair ----
// Before a door opens only sha256(server seed) is public. When it opens, a client seed is chosen (by the owner, for
// example a word from chat). Every number used comes from HMAC-SHA256(server seed, client seed + ':' + nonce), so once
// the server seed is shown anyone can redo the shuffle and the draws and see that nothing was changed.
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
// a number from 0 up to (not including) 1, from the first 52 bits of the HMAC
function roll(serverSeed, clientSeed, nonce) {
  return parseInt(crypto.createHmac('sha256', serverSeed).update(clientSeed + ':' + nonce).digest('hex').slice(0, 13), 16) / Math.pow(2, 52);
}
// one row per ticket, in a fixed order anyone can rebuild from the public list: by name, then ticket number
function ticketList(list) {
  const sorted = list.slice().sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : x.id < y.id ? -1 : 1));
  const out = [];
  sorted.forEach(e => { for (let no = 1; no <= e.tickets; no++) out.push({ id: e.id, name: e.name, no }); });
  return out;
}
// one round: shuffle the tickets onto the wheel (Fisher-Yates), then pick 'count' winning places.
// A place that has won is taken out before the next pick, so one door never picks the same ticket twice.
function playRound(list, count, serverSeed, clientSeed, nonce) {
  const tickets = ticketList(list);
  const order = tickets.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(roll(serverSeed, clientSeed, nonce + ':shuffle:' + i) * (i + 1));
    const t = order[i]; order[i] = order[j]; order[j] = t;
  }
  const draws = [];
  const left = order.map((_, i) => i); // the places that have not won in this round
  for (let k = 0; k < count && left.length; k++) draws.push(left.splice(Math.floor(roll(serverSeed, clientSeed, nonce + ':draw:' + k) * left.length), 1)[0]);
  const byId = {}; list.forEach(e => { byId[e.id] = e; });
  return {
    round: { nonce, tickets: tickets.map(t => ({ name: t.name, no: t.no })), order, draws },
    wheel: order.map(i => ({ id: tickets[i].id, name: tickets[i].name, no: tickets[i].no })),
    winners: draws.map(pos => { const t = tickets[order[pos]]; return Object.assign({}, byId[t.id], { pos, no: t.no }); }),
  };
}
const cleanSeed = (v) => String(v == null ? '' : v).replace(/[^\x20-\x7e]/g, '').trim().slice(0, 64);
const slim = (e) => ({ id: e.id, name: e.name, tickets: e.tickets, pos: e.pos, no: e.no });

// A ticket that wins is used up: it leaves the wheel for the rest of the calendar.
function useTickets(winners, day) {
  winners.forEach(w => {
    const e = data.entrants[w.id];
    if (!e) return;
    e.tickets = Math.max(0, (e.tickets || 0) - 1);
    e.used = (e.used || 0) + 1;
    data.log.push({ at: Date.now(), type: 'used', day, discordId: w.id, name: e.name, left: e.tickets });
  });
}

async function notifyBot(route, body) {
  try {
    await fetch(BOT_URL + route, { method: 'POST', headers: { 'content-type': 'application/json', 'x-xmas-secret': process.env.XMAS_SECRET || '' }, body: JSON.stringify(body) });
  } catch (e) { console.log('[xmas] bot notify failed:', e.message); }
}

module.exports = function mountXmas(app, { sessions, isAdminUser }) {
  const admin = (req) => {
    const sid = req.query.session || req.headers['x-session-id'] || (req.body && req.body.session);
    const s = sessions[sid];
    return !!(s && isAdminUser(s.username));
  };
  const fromBot = (req) => !!process.env.XMAS_SECRET && req.headers['x-xmas-secret'] === process.env.XMAS_SECRET;

  // public state; what is behind a closed door stays hidden unless the owner asks
  app.get('/xmas/state', (req, res) => {
    const isAdmin = admin(req);
    const plan = isAdmin && req.query.plan === '1'; // only the prize editor asks for this
    const list = entrantList();
    const days = Object.keys(data.days).map(Number).sort((a, b) => a - b).map(day => {
      const d = data.days[day];
      const show = d.opened || plan;
      const date = dateOfDoor(day);
      return { day, date, label: shortDate(date), long: longDate(date), opened: !!d.opened, openedAt: d.openedAt || null, winners: (d.winners || []).map(w => ({ name: w.name })),
        count: show ? d.count : null, amount: show ? d.amount : null, prize: show ? d.prize : null,
        hash: sha256(d.seed), proof: !!(d.opened && d.proof) };
    });
    res.json({
      today: todayDay(), totalPool: TOTAL_POOL, start: START, doors: DAYS, firstDoor: longDate(START), lastDoor: longDate(dateOfDoor(DAYS)), days,
      planned: plan ? Object.values(data.days).reduce((s, d) => s + (Number(d.amount) || 0) * (Number(d.count) || 1), 0) : undefined,
      totalTickets: list.reduce((s, e) => s + e.tickets, 0),
      // who has tickets is private: only the owner gets the list
      entrants: isAdmin ? list : [],
    });
  });

  // everything needed to check an opened door; the server seed is never shown before that
  app.get('/xmas/proof/:day', (req, res) => {
    const d = data.days[Number(req.params.day)];
    if (!d || !d.opened || !d.proof) return res.status(404).json({ error: 'No proof for that door yet' });
    // who has tickets is private, so everyone except the door's winners is shown as "Player N"
    const won = new Set();
    d.proof.rounds.forEach(r => r.draws.forEach(pos => won.add(r.tickets[r.order[pos]].name)));
    const alias = {};
    const mask = (name) => won.has(name) ? name : (alias[name] || (alias[name] = 'Player ' + (Object.keys(alias).length + 1)));
    const rounds = d.proof.rounds.map(r => {
      const out = Object.assign({}, r, { tickets: r.tickets.map(t => ({ name: mask(t.name), no: t.no })) });
      if (out.note) out.note = out.note.replace(/ \(.*\), whose/, ', whose');
      return out;
    });
    res.json({ day: Number(req.params.day), hash: sha256(d.seed), serverSeed: d.seed, clientSeed: d.proof.clientSeed, rounds });
  });

  // ticket-bot: tickets confirmed in a Discord ticket
  app.post('/xmas/entries/add', (req, res) => {
    if (!fromBot(req)) return res.status(403).json({ error: 'Forbidden' });
    const { discordId, name, reels, tickets, deposit, day } = req.body || {};
    const n = Math.floor(Number(tickets));
    if (!discordId || !Number.isFinite(n) || n < 1 || n > 1000) return res.status(400).json({ error: 'Bad request' });
    const e = data.entrants[discordId] || { name: name || 'Unknown', reels: '', tickets: 0, deposit: 0 };
    e.name = name || e.name;
    if (reels) e.reels = reels;
    e.tickets += n;
    e.deposit = (e.deposit || 0) + (Number(deposit) || 0);
    // the day the deposit was sent in counts towards the streak
    if (/^\d{4}-\d{2}-\d{2}$/.test(String(day)) && Number(deposit) >= DEPOSIT_PER_TICKET) {
      e.depositDays = e.depositDays || {};
      e.depositDays[day] = (e.depositDays[day] || 0) + Number(deposit);
    }
    data.entrants[discordId] = e;
    data.log.push({ at: Date.now(), type: 'add', discordId, name: e.name, tickets: n, deposit: Number(deposit) || 0, day: day || null });
    save();
    res.json({ ok: true, tickets: e.tickets });
  });

  // ticket-bot: how many tickets a deposit is worth for this member on that day (nothing is saved)
  app.get('/xmas/quote', (req, res) => {
    if (!fromBot(req)) return res.status(403).json({ error: 'Forbidden' });
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.day)) ? String(req.query.day) : danishDate();
    res.json(Object.assign({ day, today: danishDate(), started: dayMs(danishDate()) >= dayMs(START) }, ticketsFor(data.entrants[req.query.id], Number(req.query.amount), day)));
  });

  // ticket-bot: the whole list, for the owner's private channel
  app.get('/xmas/entrants', (req, res) => {
    if (!fromBot(req)) return res.status(403).json({ error: 'Forbidden' });
    const list = entrantList();
    res.json({ totalTickets: list.reduce((s, e) => s + e.tickets, 0), entrants: list });
  });

  // ticket-bot: one member's own ticket count
  app.get('/xmas/entrant/:id', (req, res) => {
    if (!fromBot(req)) return res.status(403).json({ error: 'Forbidden' });
    const e = data.entrants[req.params.id];
    res.json({ tickets: e ? (e.tickets || 0) : 0, totalTickets: entrantList().reduce((s, x) => s + x.tickets, 0) });
  });

  app.post('/admin/xmas/day', (req, res) => {
    if (!admin(req)) return res.status(403).json({ error: 'Forbidden' });
    const d = data.days[Number(req.body.day)];
    if (!d) return res.status(400).json({ error: 'Unknown day' });
    if (d.opened) return res.status(400).json({ error: 'That door is already open' });
    const amount = Number(req.body.amount), count = Math.floor(Number(req.body.count));
    if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: 'Bad amount' });
    if (!Number.isFinite(count) || count < 1 || count > MAX_WINNERS) return res.status(400).json({ error: `Winners must be 1 to ${MAX_WINNERS}` });
    d.amount = amount;
    d.count = count;
    d.prize = String(req.body.prize || '').slice(0, 60) || `$${amount} Tip`;
    save();
    res.json({ ok: true });
  });

  app.post('/admin/xmas/entrant', (req, res) => {
    if (!admin(req)) return res.status(403).json({ error: 'Forbidden' });
    const e = data.entrants[req.body.id];
    const n = Math.floor(Number(req.body.tickets));
    if (!e || !Number.isFinite(n) || n < 0) return res.status(400).json({ error: 'Bad request' });
    data.log.push({ at: Date.now(), type: 'set', discordId: req.body.id, name: e.name, from: e.tickets, to: n });
    e.tickets = n;
    save();
    res.json({ ok: true });
  });

  // open a door: only the owner, only today's door or an earlier one that was missed
  app.post('/admin/xmas/open', (req, res) => {
    if (!admin(req)) return res.status(403).json({ error: 'Forbidden' });
    if (req.body.test) {
      let demo = entrantList();
      if (!demo.length) demo = ['Ace', 'Bonus', 'Cherry', 'Diamond', 'Lucky', 'Seven'].map((name, i) => ({ id: 'demo' + i, name, tickets: [8, 5, 3, 2, 1, 1][i] }));
      // a test never shows what is behind the door: one winner and no prize, nothing saved or posted
      const td = data.days[Number(req.body.day)];
      const count = 1;
      const t = playRound(demo, count, crypto.randomBytes(32).toString('hex'), cleanSeed(req.body.clientSeed) || crypto.randomBytes(8).toString('hex'), 'test');
      return res.json({ ok: true, test: true, day: 0, testDay: td ? Number(req.body.day) : 0, prize: 'TEST SPIN', count, winners: t.winners.map(slim), wheel: t.wheel });
    }
    const day = Number(req.body.day);
    const d = data.days[day];
    if (!d) return res.status(400).json({ error: 'Unknown day' });
    if (day > todayDay()) return res.status(400).json({ error: 'That door cannot be opened yet' });
    const list = entrantList();

    // first step of opening: tell the owner what is behind the door. Nothing is drawn or saved yet.
    if (req.body.reveal) {
      if (d.opened) return res.status(400).json({ error: 'That door is already open' });
      if (!list.length) return res.status(400).json({ error: 'Nobody has tickets yet' });
      return res.json({ ok: true, reveal: true, day, prize: d.prize, count: d.count || 1, tickets: list.reduce((n, e) => n + e.tickets, 0) });
    }

    // redraw one winner of an open door; only the person being replaced is left out
    if (req.body.reroll) {
      const index = Number(req.body.index);
      if (!d.opened || !d.winners[index]) return res.status(400).json({ error: 'No such winner to redraw' });
      const pool = list.filter(e => e.id !== d.winners[index].id);
      if (!pool.length) return res.status(400).json({ error: 'Nobody else has tickets' });
      // a redraw is its own round with its own nonce, on the same seeds as the door
      if (!d.proof) d.proof = { clientSeed: cleanSeed(req.body.clientSeed) || crypto.randomBytes(8).toString('hex'), rounds: [] };
      const redraws = d.proof.rounds.filter(r => String(r.nonce).indexOf(':redraw:') > 0).length;
      const rr = playRound(pool, 1, d.seed, d.proof.clientSeed, day + ':redraw:' + (redraws + 1));
      const w = rr.winners[0];
      const old = d.winners[index];
      rr.round.note = 'Redraw of winner ' + (index + 1) + ' (' + old.name + '), whose tickets are left out';
      d.proof.rounds.push(rr.round);
      d.winners[index] = { id: w.id, name: w.name, reels: w.reels, tickets: w.tickets };
      data.log.push({ at: Date.now(), type: 'reroll', day, from: old.name, winner: w.name, discordId: w.id, prize: d.prize });
      useTickets([w], day); // the replaced winner's ticket stays used
      save();
      setTimeout(() => notifyBot('/winner', { day, prize: d.prize, winners: [slim(w)], reroll: true }), (SPIN_SECONDS + 2) * 1000);
      return res.json({ ok: true, day, prize: d.prize, count: 1, winners: [slim(w)], wheel: rr.wheel });
    }

    if (d.opened) return res.status(400).json({ error: 'That door is already open' });
    if (!list.length) return res.status(400).json({ error: 'Nobody has tickets yet' });
    const clientSeed = cleanSeed(req.body.clientSeed) || crypto.randomBytes(8).toString('hex');
    const played = playRound(list, d.count || 1, d.seed, clientSeed, String(day));
    const winners = played.winners;
    d.proof = { clientSeed, rounds: [played.round] };
    d.opened = true;
    d.openedAt = Date.now();
    d.winners = winners.map(w => ({ id: w.id, name: w.name, reels: w.reels, tickets: w.tickets }));
    data.log.push({ at: Date.now(), type: 'open', day, winners: winners.map(w => w.name), prize: d.prize });
    useTickets(winners, day);
    save();
    // the announcement waits for the wheel on the page to finish every spin
    setTimeout(() => notifyBot('/winner', { day, prize: d.prize, winners: winners.map(slim) }), (winners.length * (SPIN_SECONDS + 2) + 2) * 1000);
    res.json({ ok: true, day, prize: d.prize, count: d.count, winners: winners.map(slim), wheel: played.wheel });
  });
};
