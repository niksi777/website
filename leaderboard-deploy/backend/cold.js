// Cold.gg leaderboard: shows the race the owner runs on cold.gg (affiliate code NIKSI), read with their public API.
//
// Races are made on cold.gg itself; this file only reads them. A race is won by points (wager weighted by game),
// not by the amount wagered, and the API already sends the players in winning order, so they are never sorted here.
// Prize pools and rewards come in hundredths of a coin.
const API = 'https://cold.gg/api/public/v1/affiliate/races?participantCount=50&pageSize=20';
const POLL_MS = 2 * 60 * 1000; // the key allows 60 requests a minute; this uses one every two minutes
const maskName = (n) => { const s = String(n || 'Hidden'); return s.length <= 4 ? s[0] + '***' : s.slice(0, 4) + '****'; }; // as on the Reels board

// The race to show: the running one, else the next one, else the one that ended last. Cancelled races are never shown.
function pick(items) {
  const by = (status) => items.filter(r => r.status === status);
  const active = by('active').sort((a, b) => new Date(a.endDate) - new Date(b.endDate))[0];
  if (active) return active;
  const upcoming = by('upcoming').sort((a, b) => new Date(a.startDate) - new Date(b.startDate))[0];
  if (upcoming) return upcoming;
  return items.filter(r => r.status === 'settling' || r.status === 'finished').sort((a, b) => new Date(b.endDate) - new Date(a.endDate))[0] || null;
}

module.exports = function mountCold(app) {
  let shown = null;       // what /cold-leaderboard answers
  let lastUpdated = null;

  async function update() {
    try {
      if (!process.env.COLD_API_KEY) return;
      const r = await fetch(API, { headers: { Authorization: 'Bearer ' + process.env.COLD_API_KEY } });
      if (!r.ok) { console.log('COLD: api answered', r.status); return; }
      const j = await r.json();
      if (!j || !j.success || !j.data || !Array.isArray(j.data.items)) { console.log('COLD: unexpected response', JSON.stringify(j).slice(0, 200)); return; }
      const race = pick(j.data.items);
      lastUpdated = Date.now();
      if (!race) { shown = null; return; }
      const prizes = (race.payoutDistribution || []).slice().sort((a, b) => a.rank - b.rank).map(p => p.reward / 100);
      shown = {
        race: {
          name: race.name,
          start: new Date(race.startDate).getTime(),
          end: new Date(race.endDate).getTime(),
          status: race.status,
          prizePool: race.prizePool / 100,
          prizes,
        },
        leaderboard: (race.participants || []).slice(0, Math.max(prizes.length, 10)).map(p => ({
          position: p.rank,
          username: maskName(p.userDisplayName),
          avatar: p.userImage || null,
          points: p.points,
          prize: (p.reward || 0) / 100,
        })),
      };
    } catch (e) { console.log('COLD update error:', e.message); }
  }
  setInterval(update, POLL_MS).unref();
  update();

  app.get('/cold-leaderboard', (req, res) => {
    res.json(Object.assign({ race: null, leaderboard: [] }, shown, { lastUpdated }));
  });

  return { update, pick };
};
