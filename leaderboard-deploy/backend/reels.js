// Reels leaderboard: a bi-weekly wager race on the creator API.
//
// The API only counts whole days (London time) and answers with rank, a 16 character id and the wager of each
// player, nothing else. A race that starts in the middle of a day therefore keeps a baseline: what every player
// had wagered that day when the race started, which is taken off again. The API's numbers move about once an
// hour, so start and end are exact to within that hour: nothing the API reports after the end time is counted.
const fs = require('fs');
const path = require('path');

const API = 'https://cryptox-crm.up.railway.app/api/v1/creator-api/wager';
const PERIOD_PATH = process.env.REELS_PERIOD_PATH || path.join(__dirname, '../../reels-period.json');
const POLL_MS = 5 * 60 * 1000;
// Finished races, shown under "Previous leaderboards": [{ start, end, pool, prizes, players: [{ id, wager }] }]
const HISTORY_PATH = process.env.REELS_HISTORY_PATH || path.join(__dirname, '../../reels-history.json');
const history = () => { try { const h = JSON.parse(fs.readFileSync(HISTORY_PATH, 'utf8')); return Array.isArray(h) ? h : []; } catch (e) { return []; } };
const POOL = 1250;
// race 3 (28 Dec 2026 - 16 Jan 2027): the owner asked for $1,250 over 8 places with half to first place;
// the split below the first place is a proposal he can change. Earlier races: 500, 210, 100, 65, 50, 25, 20, 15, 10, 5.
const PRIZES = [625, 250, 125, 90, 65, 45, 30, 20];
const PLACES = PRIZES.length;
if (PRIZES.reduce((s, p) => s + p, 0) !== POOL) throw new Error('Reels prizes do not add up to the pool');

const londonDate = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const maskId = (id) => String(id).slice(0, 4) + '****';
// Names the owner has given to players he knows, { id: name }. The API has no names, so everyone else shows as a masked id.
// Read on every request, so a change to the file shows at once.
const NAMES_PATH = process.env.REELS_NAMES_PATH || path.join(__dirname, '../../reels-names.json');
const nameOf = (id) => { try { const n = JSON.parse(fs.readFileSync(NAMES_PATH, 'utf8'))[id]; if (n) return maskId(n); } catch (e) {} return maskId(id); }; // names are masked like the ids: first four characters

module.exports = function mountReels(app) {
  // { start, end, baseline: { updatedAt, players: { id: wager } }, current: { updatedAt, players: [{ id, wager }] }, final: bool }
  let period = null;
  try { period = JSON.parse(fs.readFileSync(PERIOD_PATH, 'utf8')); } catch (e) {}
  const save = () => fs.writeFileSync(PERIOD_PATH, JSON.stringify(period, null, 2));
  // keeps the result of a finished race, once
  function archive() {
    try {
      if (!period || !period.final || !period.current) return;
      const h = history();
      if (h.some(r => r.start === period.start)) return;
      h.push({ start: period.start, end: period.end, pool: POOL, prizes: PRIZES, players: period.current.players.slice(0, PLACES) });
      fs.writeFileSync(HISTORY_PATH, JSON.stringify(h, null, 2));
      console.log('REELS: race added to the history');
    } catch (e) { console.log('REELS archive error:', e.message); }
  }
  archive();

  async function update() {
    try {
      if (!process.env.REELS_API_KEY || !period || !period.start || period.final || Date.now() < period.start) return;
      const r = await fetch(`${API}?from=${londonDate(period.start)}&to=${londonDate(period.end)}`, { headers: { Authorization: 'Bearer ' + process.env.REELS_API_KEY } });
      if (!r.ok) { console.log('REELS: api answered', r.status); return; }
      const j = await r.json();
      if (!j || !Array.isArray(j.players)) { console.log('REELS: unexpected response', JSON.stringify(j).slice(0, 200)); return; }
      const at = new Date(j.updatedAt).getTime() || Date.now();
      if (at >= period.end) { // these numbers are from after the end: the standings before them are the result
        period.final = true; save(); archive();
        console.log('REELS: race ended, final standings kept');
        return;
      }
      const base = (period.baseline && period.baseline.players) || {};
      const players = j.players
        .map(p => ({ id: p.id, wager: Math.round((Number(p.wager) - (Number(base[p.id]) || 0)) * 100) / 100 }))
        .filter(p => p.wager > 0)
        .sort((a, b) => b.wager - a.wager);
      period.current = { updatedAt: at, players };
      save();
    } catch (e) { console.log('REELS update error:', e.message); }
  }
  setInterval(update, POLL_MS).unref();
  update();

  app.get('/reels-leaderboard', (req, res) => {
    const players = (period && period.current && period.current.players) || [];
    res.json({ leaderboard: players.slice(0, PLACES).map((p, i) => ({ position: i + 1, username: nameOf(p.id), wager: p.wager, prize: PRIZES[i] })) });
  });

  // finished races, newest first; the race on the board itself is left out
  app.get('/reels-history', (req, res) => {
    res.json(history()
      .filter(r => !period || r.start !== period.start)
      .sort((a, b) => b.end - a.end)
      .map(r => ({ start: r.start, end: r.end, pool: r.pool,
        players: r.players.slice(0, r.prizes.length).map((p, i) => ({ position: i + 1, username: nameOf(p.id), wager: p.wager, prize: r.prizes[i] })) })));
  });

  app.get('/reels-meta', (req, res) => {
    const on = !!(period && period.start && period.end);
    res.json({
      start: on ? period.start : null,
      end: on ? period.end : null,
      active: on,
      ended: on && (!!period.final || Date.now() >= period.end),
      totalPool: POOL,
      prizes: PRIZES,
      lastUpdated: (period && period.current && period.current.updatedAt) || null,
    });
  });

  return { update };
};
