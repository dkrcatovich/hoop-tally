// Hoop Tally: screens, saving, and drag-to-sub. The stat math lives in stats.js,
// shared teams (Firebase) in cloud.js.
//
// How it fits together (Python analogy): there is a list of teams, each with its own roster
// and games, and each render*() function rebuilds part of the page from it, like a template
// re-render. A team is either kept on this device (json.dumps'd into localStorage) or shared
// (a live copy from Firestore). Every change goes through S(team), the matching "store" for
// where that team lives, so the screens don't care which kind it is.

const KEY = 'hoopTally.v1';
const FLOOR_MAX = 5;
const LEVEL_NAMES = { admin: 'Admin', scorer: 'Scorer', viewer: 'Viewer' };
const LEVEL_HELP = {
  admin: 'edits roster and coaches, logs stats',
  scorer: 'logs stats and starts games',
  viewer: 'sees games and box scores only',
};
const $ = (sel) => document.querySelector(sel);

let local = load();
let view = { screen: 'home', teamId: null, gameId: null, tab: 'court' };
let selected = null; // player picked by tapping (the no-drag way to sub)
let ftFor = null;    // player whose free-throw Make/Miss choice is open

// Device data: { teams: [{id, name, players}], games: [{..., teamId}] }
function load() {
  let d = null;
  try { d = JSON.parse(localStorage.getItem(KEY)); } catch (e) { /* start fresh */ }
  if (d && d.team && !d.teams) {
    // Older single-team format: turn it into a one-team list.
    const t = { id: uid(), name: d.team.name, players: d.team.players };
    const keep = t.players.length || d.games.length;
    d = { teams: keep ? [t] : [], games: d.games.map((g) => ({ ...g, teamId: t.id })) };
  }
  if (!d || !Array.isArray(d.teams)) d = { teams: [], games: [] };
  for (const g of d.games) for (const ev of g.events) if (!ev.id) ev.id = eid();
  return d;
}
function save() { localStorage.setItem(KEY, JSON.stringify(local)); }
function uid() { return Math.random().toString(36).slice(2, 9); }
function eid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

// ---------- Teams and where they live ----------

function deviceTeams() {
  return local.teams.map((t) => ({
    ...t, cloud: false, role: 'admin', games: local.games.filter((g) => g.teamId === t.id),
  }));
}
function allTeams() {
  return [...Cloud.teams, ...deviceTeams().sort((a, b) => a.name.localeCompare(b.name))];
}
function teamById(id) { return allTeams().find((t) => t.id === id); }
function team() { return teamById(view.teamId); }
function game() { const t = team(); return t && t.games.find((g) => g.id === view.gameId); }
const canScore = (t) => t && (t.role === 'admin' || t.role === 'scorer');
const isAdmin = (t) => t && t.role === 'admin';

// The on-device store for one team. Cloud.store(teamId) has the same functions for Firestore.
function deviceStore(tid) {
  const t = () => local.teams.find((x) => x.id === tid);
  const g = (id) => local.games.find((x) => x.id === id);
  return {
    setTeamName(name) { t().name = name; save(); },
    setPlayers(players) { t().players = players; save(); },
    addPlayer(p) { t().players.push(p); save(); },
    removePlayer(p) { t().players = t().players.filter((x) => x.id !== p.id); save(); },
    newGame(game) { local.games.push({ ...game, teamId: tid }); save(); },
    deleteGame(id) { local.games = local.games.filter((x) => x.id !== id); save(); },
    addEvent(game, ev) { g(game.id).events.push(ev); save(); },
    removeEvent(game, ev) { const x = g(game.id); x.events = x.events.filter((e) => e.id !== ev.id); save(); },
    setFloor(game, floor) { g(game.id).floor = floor; save(); },
    deleteTeam() {
      local.teams = local.teams.filter((x) => x.id !== tid);
      local.games = local.games.filter((x) => x.teamId !== tid);
      save();
    },
  };
}
const S = (t = team()) => (t.cloud ? Cloud.store(t.id) : deviceStore(t.id));

const evs = (g) => g.events || [];
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function player(g, pid) { return g.players.find((p) => p.id === pid); }
function byNumber(a, b) { return (parseInt(a.num, 10) || 999) - (parseInt(b.num, 10) || 999) || a.name.localeCompare(b.name); }
function pmText(n) { return n > 0 ? '+' + n : String(n); }
function go(screen, extra = {}) {
  view = { ...view, screen, ...extra };
  selected = null;
  const t = team();
  Cloud.watchGame(screen === 'game' && t && t.cloud ? t.id : null, view.gameId);
  render();
  window.scrollTo(0, 0);
}
// Score for game lists: shared games keep a running total so we needn't load every tap.
function scoreOf(g) {
  if (g.score && !g.events) return g.score;
  const b = boxScore(g);
  return { us: b.us, opp: b.opp };
}

// ---------- Rendering ----------

function render() {
  const app = $('#app');
  const kept = keepTyping(app);
  if (view.screen === 'account') app.innerHTML = accountHTML();
  else if (Cloud.state === 'loading' || (Cloud.user && !Cloud.teamsLoaded && view.screen !== 'home')) {
    app.innerHTML = '<p class="hint pad center">Loading teams…</p>';
  } else if (view.screen === 'team' && team()) app.innerHTML = teamHTML(team());
  else if (view.screen === 'game' && team()) app.innerHTML = game() ? gameHTML() : '<p class="hint pad center">Loading game…</p>';
  else { view.screen = 'home'; app.innerHTML = homeHTML(); }
  kept();
  showFlash();
}

// Shared data can change at any moment (another coach), which re-renders the page.
// So that doesn't wipe what you're typing, remember every text box that differs from what
// the page drew (and which one has the cursor), then put it back after the re-render.
function keepTyping(app) {
  const key = (el) => {
    const form = el.closest('[data-form]');
    if (form && el.name) return `${form.dataset.form}|${el.name}`;
    const row = el.closest('[data-id]');
    if (el.dataset.field) return `${row ? row.dataset.id : ''}|${el.dataset.field}`;
    return null;
  };
  const saved = [];
  let focus = null;
  app.querySelectorAll('input:not([type=checkbox]):not([type=file]):not([type=hidden])').forEach((el) => {
    const k = key(el);
    if (!k) return;
    const active = el === document.activeElement;
    if (active || el.value !== el.defaultValue) saved.push([k, el.value]);
    if (active) focus = { k, start: el.selectionStart, end: el.selectionEnd };
  });
  return () => {
    if (!saved.length) return;
    const byKey = new Map();
    app.querySelectorAll('input').forEach((el) => { const k = key(el); if (k) byKey.set(k, el); });
    for (const [k, v] of saved) { const el = byKey.get(k); if (el) el.value = v; }
    const el = focus && byKey.get(focus.k);
    if (el) { el.focus(); try { el.setSelectionRange(focus.start, focus.end); } catch (e) { /* number fields */ } }
  };
}
const remoteChanged = () => render();

function where(t) {
  return t.cloud ? `<span class="badge shared">Shared · ${LEVEL_NAMES[t.role]}</span>` : '<span class="badge">This device</span>';
}

function gameRow(t, g, showTeam) {
  const b = scoreOf(g);
  const res = b.us > b.opp ? 'W' : b.us < b.opp ? 'L' : 'T';
  return `<li class="gamerow">
    <button class="open" data-act="open" data-team="${t.id}" data-id="${g.id}">
      <span class="vs">${showTeam ? `${esc(t.name)} ` : ''}vs ${esc(g.opponent)}</span>
      <span class="when">${esc(g.date)}</span>
      <span class="res res-${res}">${b.us}–${b.opp} ${b.us || b.opp ? res : ''}</span>
    </button>
    ${isAdmin(t) ? `<button class="del" data-act="delgame" data-team="${t.id}" data-id="${g.id}" title="Delete game">✕</button>` : ''}
  </li>`;
}

function homeHTML() {
  const teams = allTeams();
  const scorable = teams.filter((t) => canScore(t) && t.players.length);
  const lastTeam = localStorage.getItem('hoop-tally-last-team');
  const teamRows = teams.map((t) => `<li><button class="teamopt" data-act="team" data-id="${t.id}">
      <b>${esc(t.name)}</b><span>${where(t)} ${t.players.length} player${t.players.length === 1 ? '' : 's'} · ${t.games.length} game${t.games.length === 1 ? '' : 's'}</span></button></li>`).join('');
  const games = teams.flatMap((t) => t.games.map((g) => ({ t, g }))).sort((a, b) => b.g.created - a.g.created);
  const loadingTeams = Cloud.user && !Cloud.teamsLoaded;
  return `<section class="home">
    <h1>Hoop Tally</h1>
    <button class="acct" data-act="account">${Cloud.user
      ? `<span class="dot on"></span>Signed in · ${esc(Cloud.email)}`
      : '<span class="dot"></span>Not signed in · <u>Share teams with coaches</u>'}</button>

    <h2 class="sect">Teams</h2>
    <ul class="teams">${teamRows}${loadingTeams ? '<li class="hint">Loading shared teams…</li>' : ''}</ul>
    <form class="addteam" data-form="addteam">
      <input name="name" placeholder="New team name" maxlength="30" autocomplete="off">
      ${Cloud.user ? '<label class="chk"><input type="checkbox" name="shared" checked> Share with coaches</label>' : ''}
      <button class="primary">Add team</button>
    </form>
    ${teams.length || loadingTeams ? '' : '<p class="hint">Start by adding a team, then its players.</p>'}

    ${scorable.length ? `<h2 class="sect">New game</h2>
    <form class="newgame" data-form="newgame">
      ${scorable.length > 1 ? `<select name="team">${scorable.map((t) => `<option value="${t.id}" ${t.id === lastTeam ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select>`
        : `<input type="hidden" name="team" value="${scorable[0].id}"><span class="for">${esc(scorable[0].name)}</span>`}
      <input name="opp" placeholder="Opponent" autocomplete="off" maxlength="30">
      <button class="primary">Start</button>
    </form>` : ''}

    ${games.length ? `<h2 class="sect">Games</h2><ul class="games">${games.map(({ t, g }) => gameRow(t, g, teams.length > 1)).join('')}</ul>` : ''}
    <div class="backup">
      <button class="link" data-act="export">Back up this device's teams</button>
      <label class="link">Restore from backup<input type="file" accept=".json,application/json" data-act="import" hidden></label>
    </div>
  </section>`;
}

function teamHTML(t) {
  const admin = isAdmin(t);
  const rows = [...t.players].sort(byNumber).map((p) => admin ? `
    <li class="rrow" data-id="${p.id}">
      <input class="num" data-field="num" value="${esc(p.num)}" inputmode="numeric" maxlength="3" placeholder="#">
      <input class="nm" data-field="name" value="${esc(p.name)}" maxlength="24" placeholder="Name">
      <button class="del" data-act="delplayer" data-id="${p.id}" title="Remove">✕</button>
    </li>` : `<li class="rrow ro"><span class="num">${esc(p.num)}</span><span class="nm">${esc(p.name)}</span></li>`).join('');
  const games = [...t.games].sort((a, b) => b.created - a.created);
  const canDeleteTeam = t.cloud ? t.owner === Cloud.uid : true;
  return `<section class="roster">
    <header class="bar"><button class="back" data-act="home">‹ Teams</button><h2>${esc(t.name)}</h2></header>
    <p>${where(t)}</p>
    ${admin ? `<label class="teamname">Team name <input data-field="teamname" value="${esc(t.name)}" maxlength="30"></label>` : ''}
    <h2 class="sect">Roster</h2>
    <ul class="rlist">${rows || '<li class="hint">No players yet.</li>'}</ul>
    ${admin ? `<form class="addp" data-form="addplayer">
      <input name="num" class="num" inputmode="numeric" maxlength="3" placeholder="#">
      <input name="name" class="nm" maxlength="24" placeholder="Player name" autocomplete="off">
      <button class="primary">Add</button>
    </form>
    <p class="hint">Changes here apply to new games. Games already started keep their own list.</p>` : ''}
    ${t.cloud ? coachesHTML(t) : shareHTML(t)}
    ${games.length ? `<h2 class="sect">Games</h2><ul class="games">${games.map((g) => gameRow(t, g, false)).join('')}</ul>` : ''}
    ${canDeleteTeam ? `<div class="danger"><button class="link" data-act="delteam">Delete this team${t.cloud ? ' for everyone' : ''}</button></div>` : ''}
  </section>`;
}

function shareHTML(t) {
  if (!Cloud.user) {
    return `<h2 class="sect">Coaches</h2><p class="hint">This team is only on this device. <button class="link" data-act="account">Sign in</button> to share it, so other coaches can log stats and see its games.</p>`;
  }
  return `<h2 class="sect">Coaches</h2><p class="hint">This team is only on this device. Share it to add coaches; its players and ${t.games.length} game${t.games.length === 1 ? '' : 's'} move to the cloud.</p>
    <button class="big primary" data-act="shareteam">Share this team</button>`;
}

function levelSelect(name, value, disabled) {
  return `<select ${name} ${disabled ? 'disabled' : ''}>${Cloud.LEVELS.map((l) => `<option value="${l}" ${l === value ? 'selected' : ''}>${LEVEL_NAMES[l]}</option>`).join('')}</select>`;
}

function coachesHTML(t) {
  const admin = isAdmin(t);
  const roles = t.roles || {};
  const rows = Object.keys(roles).sort().map((e) => {
    const isOwner = e === t.ownerEmail;
    const me = e === Cloud.email;
    return `<li><span>${esc(e)}${me ? ' <em>you</em>' : ''}${isOwner ? ' <em>creator</em>' : ''}</span>
      ${admin && !isOwner ? levelSelect(`data-role="${esc(e)}"`, roles[e]) : `<b class="lvl">${LEVEL_NAMES[roles[e]]}</b>`}
      ${admin && !isOwner ? `<button class="del" data-act="delcoach" data-email="${esc(e)}" title="Remove">✕</button>` : ''}</li>`;
  }).join('');
  return `<h2 class="sect">Coaches</h2>
    <p class="hint">Each coach signs in with this email (Google or an email link). ${Cloud.LEVELS.map((l) => `<b>${LEVEL_NAMES[l]}</b> ${LEVEL_HELP[l]}`).join('. ')}.</p>
    <ul class="coaches">${rows}</ul>
    ${admin ? `<form class="addcoach" data-form="addcoach">
      <input name="email" type="email" placeholder="coach@example.com" autocomplete="off" autocapitalize="off">
      ${levelSelect('name="level"', 'scorer')}
      <button class="primary">Add</button></form>` : ''}`;
}

function accountHTML() {
  const st = Cloud.state;
  let body;
  if (st === 'loading') body = '<p class="hint">Connecting…</p>';
  else if (st === 'need-email') {
    body = `<p>To finish signing in, type the email address the link was sent to.</p>
      <form class="addp" data-form="finishlink"><input name="email" type="email" class="nm" placeholder="you@example.com" autocapitalize="off"><button class="primary">Sign in</button></form>`;
  } else if (!Cloud.user) {
    body = `<p>Sign in to share teams. Every coach you add to a team can log stats and see its games, live, from their own phone. Teams you don't share stay on this device only.</p>
      <button class="big primary" data-act="google">Sign in with Google</button>
      <p class="hint center">or get a sign-in link by email</p>
      <form class="addp" data-form="emaillink"><input name="email" type="email" class="nm" placeholder="you@example.com" autocapitalize="off"><button>Email me a link</button></form>`;
  } else {
    const shared = Cloud.teams;
    body = `<p>Signed in as <b>${esc(Cloud.email)}</b>.</p>
      <p class="hint">${shared.length ? `You're on ${shared.length} shared team${shared.length === 1 ? '' : 's'}: ${shared.map((t) => `${esc(t.name)} (${LEVEL_NAMES[t.role]})`).join(', ')}.`
        : 'You\'re not on any shared teams yet. Share one of your teams, or ask a team\'s admin to add your email.'}</p>
      <button class="big" data-act="signout">Sign out</button>`;
  }
  const err = Cloud.lastError && Cloud.lastError !== 'denied' ? `<p class="err">${esc(Cloud.lastError)}</p>` : '';
  return `<section class="roster account">
    <header class="bar"><button class="back" data-act="home">‹ Done</button><h2>Sign-in</h2></header>
    ${err}${body}
  </section>`;
}

function gameHTML() {
  const t = team();
  const g = game();
  const b = boxScore(g);
  const score = canScore(t);
  const tabs = ['court', 'box', 'log'].map((t) =>
    `<button class="tab ${view.tab === t ? 'on' : ''}" data-act="tab" data-tab="${t}">${{ court: 'Court', box: 'Box score', log: 'Log' }[t]}</button>`).join('');
  let body = '';
  if (view.tab === 'court') body = courtHTML(g, b, score);
  else if (view.tab === 'box') body = boxHTML(g, b);
  else body = logHTML(g);
  return `<section class="game">
    <div class="top">
      <header class="scorebar">
        <button class="back" data-act="home" title="All games">‹</button>
        <div class="side us"><span class="tname">${esc(t.name)}</span><b>${b.us}</b></div>
        <div class="side them"><b>${b.opp}</b><span class="tname">${esc(g.opponent)}</span></div>
        ${score ? `<button class="undo" data-act="undo" ${myEvents(g).length ? '' : 'disabled'} title="Undo your last tap">↶</button>` : '<span class="viewonly">View only</span>'}
      </header>
      ${score ? `<div class="oppbar"><span>${esc(g.opponent)}</span>
        <button data-act="opp" data-pts="1">+1</button><button data-act="opp" data-pts="2">+2</button><button data-act="opp" data-pts="3">+3</button><button class="oppreb" data-act="oppreb" title="Opponent rebound">REB${b.oppReb ? ` <small>${b.oppReb}</small>` : ''}</button>
      </div>` : ''}
      <nav class="tabs">${tabs}</nav>
      ${view.tab === 'court' ? benchHTML(g, b, score) : ''}
    </div>
    ${body}
  </section>`;
}

function chip(p, b, where, score) {
  const l = b.lines[p.id];
  return `<div class="chip ${selected === p.id ? 'sel' : ''}" ${score ? `data-drag="${p.id}"` : ''} data-pid="${p.id}" data-where="${where}">
    <span class="num">${esc(p.num)}</span><span class="nm">${esc(p.name)}</span>${onFire(l) ? '<span class="mini">🔥</span>' : ''}${l.pts ? `<span class="mini">${l.pts}</span>` : ''}
  </div>`;
}

function benchHTML(g, b, score) {
  const bench = g.players.filter((p) => !g.floor.includes(p.id)).sort(byNumber);
  return `<div class="bench zone" data-zone="bench">
    <div class="zlabel">Bench ${score ? '<span>drag onto the floor, or tap one then tap a floor player</span>' : ''}</div>
    <div class="chips">${bench.map((p) => chip(p, b, 'bench', score)).join('') || '<span class="empty">Everyone is on the floor</span>'}</div>
  </div>`;
}

function courtHTML(g, b, score) {
  const cards = g.floor.map((pid) => {
    const p = player(g, pid);
    const l = b.lines[pid];
    const btns = BUTTONS.map((t) => {
      if (t === 'ft') return `<button class="st ft" data-act="ftpick" data-pid="${pid}">FT<small>Make/Miss</small></button>`;
      const s = STATS[t];
      const sub = s.kind === 'make' ? 'Make' : s.kind === 'miss' ? 'Miss' : '';
      const label = s.short || s.label;
      return `<button class="st ${s.kind}" data-act="stat" data-type="${t}" data-pid="${pid}">${label}${sub ? `<small>${sub}</small>` : ''}</button>`;
    }).join('');
    const bits = [`${l.pts} pts`];
    if (l.reb) bits.push(`${l.reb} reb`);
    if (l.ast) bits.push(`${l.ast} ast`);
    if (l.tof) bits.push(`${l.tof} tof`);
    if (l.to) bits.push(`${l.to} to`);
    const hot = onFire(l);
    return `<div class="pcard ${hot ? 'fire' : ''}" data-pid="${pid}">
      ${hot ? '<div class="flames" aria-hidden="true"></div>' : ''}
      <div class="phead ${selected === pid ? 'sel' : ''}" ${score ? `data-drag="${pid}"` : ''} data-where="floor">
        ${score ? '<span class="grip">⠿</span>' : ''}<span class="num">${esc(p.num)}</span><span class="nm">${esc(p.name)}${hot ? ` <span class="hot" title="${l.streak} straight makes">🔥${l.streak}</span>` : ''}</span>
        <span class="line">${bits.join(' · ')}</span><span class="pm ${l.pm > 0 ? 'pos' : l.pm < 0 ? 'neg' : ''}">${pmText(l.pm)}</span>
      </div>
      ${score ? `<div class="btns">${btns}</div>` : ''}
      ${score && ftFor === pid ? `<div class="ftpop">
        <span>Free throw</span>
        <button class="st make" data-act="stat" data-type="ft_make" data-pid="${pid}">Make<small>+1</small></button>
        <button class="st miss" data-act="stat" data-type="ft_miss" data-pid="${pid}">Miss</button>
        <button class="del" data-act="ftcancel" title="Cancel">✕</button>
      </div>` : ''}
      <div class="flash" data-flash="${pid}" aria-live="polite"></div>
    </div>`;
  }).join('');
  const slots = score ? Array.from({ length: FLOOR_MAX - g.floor.length }, () =>
    '<div class="slot">Drag a player here</div>').join('') : '';
  return `<div class="floor zone" data-zone="floor">
    <div class="zlabel">On the floor <b class="cnt">${g.floor.length}/${FLOOR_MAX}</b>${score ? '<span>drag a name back to the bench to sub out</span>' : ''}</div>
    <div class="cards">${cards}${slots}</div>
  </div>`;
}

function boxHTML(g, b) {
  const head = ['#', 'Player', 'PTS', 'Paint', 'Out', '3PT', 'FT', 'REB', 'AST', 'TIE', 'TO', 'TOF', '+/-'];
  const cells = (l) => [l.pts, `${l.paint[0]}-${l.paint[1]}`, `${l.out[0]}-${l.out[1]}`, `${l.three[0]}-${l.three[1]}`,
    `${l.ft[0]}-${l.ft[1]}`, l.reb, l.ast, l.tieup, l.to, l.tof];
  const rows = [...g.players].sort(byNumber).map((p) => {
    const l = b.lines[p.id];
    const onFloor = g.floor.includes(p.id);
    return `<tr class="${onFloor ? 'on' : ''}"><td>${esc(p.num)}</td><td class="pn">${esc(p.name)}</td>${cells(l).map((c) => `<td>${c}</td>`).join('')}<td class="${l.pm > 0 ? 'pos' : l.pm < 0 ? 'neg' : ''}">${pmText(l.pm)}</td></tr>`;
  }).join('');
  const t = b.team;
  return `<div class="boxwrap">
    <table class="box">
      <thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead>
      <tbody>${rows}</tbody>
      <tfoot>
        <tr><td></td><td class="pn">Team</td>${cells(t).map((c) => `<td>${c}</td>`).join('')}<td>${pmText(t.pm)}</td></tr>
        <tr class="pctrow"><td></td><td class="pn">FG%</td><td></td><td>${pct(t.paint)}</td><td>${pct(t.out)}</td><td>${pct(t.three)}</td><td>${pct(t.ft)}</td><td colspan="6"></td></tr>
        <tr><td></td><td class="pn">${esc(g.opponent)}</td><td>${b.opp}</td><td colspan="4"></td><td>${b.oppReb}</td><td colspan="5"></td></tr>
      </tfoot>
    </table>
    <p class="hint">Out = every shot outside the paint, 3s included. +/- = points scored minus points allowed while the player was on the floor. Players on the floor now are highlighted.</p>
    <button class="big" data-act="share">Share box score</button>
  </div>`;
}

function logHTML(g) {
  const t = team();
  if (!evs(g).length) return '<p class="hint pad">Nothing yet. Stats you add show up here, newest first.</p>';
  const scores = runningScores(g);
  const name = (pid) => { const p = player(g, pid); return p ? `#${esc(p.num)} ${esc(p.name)}` : '?'; };
  const items = evs(g).map((ev, i) => {
    let text;
    let canDelete = true;
    if (ev.type === 'opp') text = `${esc(g.opponent)} +${ev.pts}`;
    else if (ev.type === 'opp_reb') text = `${esc(g.opponent)} rebound`;
    else if (ev.type === 'sub') {
      canDelete = false;
      const ins = ev.in.map(name).join(', ');
      const outs = ev.out.map(name).join(', ');
      text = `<span class="subtxt">${ins ? 'In: ' + ins : ''}${ins && outs ? ' · ' : ''}${outs ? 'Out: ' + outs : ''}</span>`;
    } else {
      const s = STATS[ev.type];
      const what = s.kind === 'count' ? s.label : `${s.label} ${s.kind}${s.kind === 'make' ? ` +${s.pts}` : ''}`;
      text = `${name(ev.pid)} · ${what}`;
    }
    if (!canScore(t)) canDelete = false;
    const who = t.cloud && ev.by && ev.by !== Cloud.email ? `<span class="by">${esc(ev.by.split('@')[0])}</span>` : '';
    return `<li class="${ev.type === 'opp' || ev.type === 'opp_reb' ? 'oppev' : ''}"><span class="sc">${scores[i][0]}–${scores[i][1]}</span><span class="tx">${text}${who}</span>${canDelete ? `<button class="del" data-act="delevent" data-id="${ev.id}" title="Delete">✕</button>` : ''}</li>`;
  }).reverse().join('');
  return `<ul class="log">${items}</ul>`;
}

// ---------- Actions ----------

function addEvent(ev) {
  const g = game();
  S().addEvent(g, { ...ev, id: eid(), floor: [...g.floor], t: Date.now() });
  if (navigator.vibrate) navigator.vibrate(12);
}

// The "+2 Paint" bubble on a player card. Kept in a variable so a re-render
// (for example another coach's tap arriving) doesn't wipe it.
let flashing = null;
function flash(pid, text, kind) {
  flashing = { pid, text, kind, until: Date.now() + 700 };
  showFlash();
  setTimeout(showFlash, 720);
}
function showFlash() {
  document.querySelectorAll('.flash.show').forEach((el) => { el.className = 'flash'; });
  if (!flashing || Date.now() > flashing.until) return;
  const el = document.querySelector(`[data-flash="${flashing.pid}"]`);
  if (!el) return;
  el.textContent = flashing.text;
  el.className = `flash show ${flashing.kind}`;
}

// Undo takes back your own last tap (in a shared game, not another coach's).
function myEvents(g) {
  return team().cloud ? evs(g).filter((e) => e.by === Cloud.email) : evs(g);
}

// Move players between bench and floor. `ins` go onto the floor, `outs` come off.
function substitute(ins, outs) {
  const g = game();
  const prev = [...g.floor];
  let floor = g.floor.filter((pid) => !outs.includes(pid));
  for (const pid of ins) if (!floor.includes(pid)) floor.push(pid);
  if (floor.length > FLOOR_MAX) { toast('Only 5 on the floor. Drop onto a player to swap.'); return; }
  // Keep the swapped-in player in the same spot as the one leaving, so cards don't jump around.
  if (ins.length === 1 && outs.length === 1) {
    floor = prev.map((pid) => (pid === outs[0] ? ins[0] : pid));
  }
  S().setFloor(g, floor);
  S().addEvent(g, { type: 'sub', in: ins, out: outs, prev, id: eid(), t: Date.now() });
}

// What happens when a player is dropped (or tapped) onto something.
function dropPlayer(pid, targetEl) {
  const g = game();
  const fromFloor = g.floor.includes(pid);
  const target = targetEl && targetEl.closest('[data-pid]');
  const targetPid = target && target.dataset.pid;
  const zoneEl = targetEl && targetEl.closest('[data-zone]');
  const zone = zoneEl && zoneEl.dataset.zone;
  if (targetPid && targetPid !== pid && g.floor.includes(targetPid) !== fromFloor) {
    // Dropped on a player in the other zone: swap them.
    if (fromFloor) substitute([targetPid], [pid]); else substitute([pid], [targetPid]);
  } else if (zone === 'floor' && !fromFloor) {
    substitute([pid], []);
  } else if (zone === 'bench' && fromFloor) {
    substitute([], [pid]);
  } else {
    return false;
  }
  return true;
}

function undo() {
  const g = game();
  const ev = myEvents(g).at(-1);
  if (!ev) return;
  S().removeEvent(g, ev);
  if (ev.type === 'sub') S().setFloor(g, ev.prev);
  toast('Undid: ' + describe(g, ev));
}

function describe(g, ev) {
  if (ev.type === 'opp') return `${g.opponent} +${ev.pts}`;
  if (ev.type === 'opp_reb') return `${g.opponent} rebound`;
  if (ev.type === 'sub') return 'substitution';
  const p = player(g, ev.pid);
  const s = STATS[ev.type];
  return `${p ? p.name : ''} ${s.label}${s.kind === 'count' ? '' : ' ' + s.kind}`;
}

function toast(msg) {
  let t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('show'), 1800);
}

function shareText(g) {
  const b = boxScore(g);
  const lines = [`${team().name} ${b.us}, ${g.opponent} ${b.opp} (${g.date})`, ''];
  lines.push('# Player: PTS | Paint | Out | 3PT | FT | REB AST TIE TO TOF | +/-');
  for (const p of [...g.players].sort(byNumber)) {
    const l = b.lines[p.id];
    lines.push(`${p.num} ${p.name}: ${l.pts} | ${l.paint.join('-')} | ${l.out.join('-')} | ${l.three.join('-')} | ${l.ft.join('-')} | ${l.reb} ${l.ast} ${l.tieup} ${l.to} ${l.tof} | ${pmText(l.pm)}`);
  }
  const t = b.team;
  lines.push(`Team: ${t.pts} | ${t.paint.join('-')} | ${t.out.join('-')} | ${t.three.join('-')} | ${t.ft.join('-')} | ${t.reb} ${t.ast} ${t.tieup} ${t.to} ${t.tof}`);
  lines.push(`${g.opponent}: ${b.opp} pts, ${b.oppReb} reb`);
  return lines.join('\n');
}

async function share() {
  const text = shareText(game());
  try {
    if (navigator.share) { await navigator.share({ title: 'Box score', text }); return; }
    await navigator.clipboard.writeText(text);
    toast('Box score copied');
  } catch (e) { if (e.name !== 'AbortError') toast('Could not share'); }
}

function exportData() {
  const blob = new Blob([JSON.stringify(local, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `hoop-tally-backup-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function importData(file) {
  file.text().then((txt) => {
    const d = JSON.parse(txt);
    if (!(d.team || Array.isArray(d.teams)) || !Array.isArray(d.games)) throw new Error('bad');
    localStorage.setItem(KEY, txt);
    local = load(); save(); go('home'); toast('Restored');
  }).catch(() => toast('That file is not a Hoop Tally backup'));
}

let armedDelete = null; // two taps to delete, so a stray tap can't lose a game
function confirmTap(key, btn) {
  if (armedDelete === key) { armedDelete = null; return true; }
  armedDelete = key;
  btn.textContent = 'Delete?';
  btn.classList.add('armed');
  setTimeout(() => { if (armedDelete === key) { armedDelete = null; render(); } }, 2500);
  return false;
}

// ---------- Event wiring ----------
// One listener on the whole app (event delegation): buttons say what they do with data-act.

document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  if (!btn || btn.tagName === 'INPUT') return;
  const act = btn.dataset.act;
  const t = team();
  const g = game();
  switch (act) {
    case 'home': return go('home');
    case 'team': return go('team', { teamId: btn.dataset.id });
    case 'account': Cloud.clearError(); return go('account');
    case 'google':
      Cloud.signInWithGoogle().catch((err) => { if (err.code !== 'auth/popup-closed-by-user') toast('Sign-in failed: ' + (err.code || err)); });
      return;
    case 'signout': Cloud.signOut(); return go('home');
    case 'open': return go('game', { teamId: btn.dataset.team, gameId: btn.dataset.id, tab: 'court' });
    case 'tab': view.tab = btn.dataset.tab; selected = null; return render();
    case 'delgame': {
      if (!confirmTap('g' + btn.dataset.id, btn)) return;
      const gt = teamById(btn.dataset.team);
      Promise.resolve(S(gt).deleteGame(btn.dataset.id)).catch((err) => toast('Could not delete: ' + (err.code || err)));
      return render();
    }
    case 'delteam': {
      if (!confirmTap('t' + t.id, btn)) return;
      Promise.resolve(S(t).deleteTeam()).then(() => toast('Team deleted'))
        .catch((err) => toast('Could not delete: ' + (err.code || err)));
      return go('home');
    }
    case 'shareteam': return shareTeam(t, btn);
    case 'delplayer':
      S().removePlayer(t.players.find((p) => p.id === btn.dataset.id)); return render();
    case 'delcoach': {
      const roles = { ...t.roles };
      delete roles[btn.dataset.email];
      S().setRoles(roles);
      return;
    }
    case 'ftpick': ftFor = ftFor === btn.dataset.pid ? null : btn.dataset.pid; return render();
    case 'ftcancel': ftFor = null; return render();
    case 'stat': {
      const { type, pid } = btn.dataset;
      ftFor = null;
      addEvent({ type, pid });
      render();
      const s = STATS[type];
      flash(pid, s.kind === 'make' ? `+${s.pts} ${s.label}` : s.kind === 'miss' ? `${s.label} miss` : s.label, s.kind);
      return;
    }
    case 'opp': addEvent({ type: 'opp', pts: +btn.dataset.pts }); return render();
    case 'oppreb': addEvent({ type: 'opp_reb' }); toast(`${g.opponent} rebound`); return render();
    case 'undo': undo(); return render();
    case 'delevent': {
      if (!confirmTap('e' + btn.dataset.id, btn)) return;
      const ev = evs(g).find((x) => x.id === btn.dataset.id);
      if (ev) S().removeEvent(g, ev);
      return render();
    }
    case 'share': return share();
    case 'export': return exportData();
  }
});

// Move a device team (roster and games) into the cloud so coaches can be added.
function shareTeam(t, btn) {
  btn.disabled = true; btn.textContent = 'Sharing…';
  const games = local.games.filter((g) => g.teamId === t.id);
  Cloud.createTeam(t.name, t.players, games)
    .then((id) => {
      deviceStore(t.id).deleteTeam();
      toast('Shared. Add coaches below.');
      go('team', { teamId: id });
    })
    .catch((err) => {
      btn.disabled = false; btn.textContent = 'Share this team';
      toast(err.code === 'permission-denied' ? 'Your email isn\'t approved to share teams yet. Ask the app\'s owner.' : 'Could not share: ' + (err.code || err));
    });
}

document.addEventListener('change', (e) => {
  if (e.target.dataset.act === 'import' && e.target.files[0]) importData(e.target.files[0]);
});

// Roster and coach-level edits save when you leave the box (or press Enter).
document.addEventListener('change', (e) => {
  const t = team();
  if (!t || view.screen !== 'team') return;
  if (e.target.dataset.role) {
    S().setRoles({ ...t.roles, [e.target.dataset.role]: e.target.value });
    return;
  }
  const f = e.target.dataset.field;
  if (!f) return;
  if (f === 'teamname') S().setTeamName(e.target.value.trim() || t.name);
  else {
    const id = e.target.closest('.rrow').dataset.id;
    S().setPlayers(t.players.map((p) => (p.id === id ? { ...p, [f]: e.target.value } : p)));
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  const t = team();
  if (form.dataset.form === 'addplayer') {
    const name = form.name.value.trim();
    if (!name) return form.name.focus();
    S().addPlayer({ id: uid(), num: form.num.value.trim(), name });
    form.reset();
    render();
    $('.addp .num').focus();
  } else if (form.dataset.form === 'addteam') {
    const name = form.name.value.trim();
    if (!name) return form.name.focus();
    if (form.shared && form.shared.checked) {
      const btn = form.querySelector('button');
      btn.disabled = true; btn.textContent = 'Adding…';
      Cloud.createTeam(name)
        .then((id) => go('team', { teamId: id }))
        .catch((err) => {
          btn.disabled = false; btn.textContent = 'Add team';
          toast(err.code === 'permission-denied' ? 'Your email isn\'t approved to create shared teams yet. Untick "Share" to keep it on this device.' : 'Could not add: ' + (err.code || err));
        });
    } else {
      const id = uid();
      local.teams.push({ id, name, players: [] }); save();
      go('team', { teamId: id });
    }
  } else if (form.dataset.form === 'newgame') {
    const gt = teamById(form.team.value);
    if (!gt) return;
    localStorage.setItem('hoop-tally-last-team', gt.id);
    const opponent = form.opp.value.trim() || 'Opponent';
    const date = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const g = {
      id: uid(), created: Date.now(), date, opponent,
      players: gt.players.map((p) => ({ ...p })), // this game's own copy of the roster
      floor: [], events: [],
    };
    S(gt).newGame(g);
    go('game', { teamId: gt.id, gameId: g.id, tab: 'court' });
  } else if (form.dataset.form === 'addcoach') {
    const addr = form.email.value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) return toast('That doesn\'t look like an email address');
    S().setRoles({ ...t.roles, [addr]: form.level.value });
    form.reset();
  } else if (form.dataset.form === 'emaillink') {
    const addr = form.email.value.trim();
    if (!addr) return;
    Cloud.sendEmailLink(addr)
      .then(() => toast('Check your email for the sign-in link'))
      .catch((err) => toast('Could not send: ' + (err.code || err)));
  } else if (form.dataset.form === 'finishlink') {
    Cloud.finishEmailLink(form.email.value.trim()).then(render)
      .catch((err) => toast('Could not sign in: ' + (err.code || err)));
  }
});

// ---------- Drag to substitute ----------
// Pointer events cover mouse, finger and pen with one set of handlers.
// A press that moves more than a few pixels is a drag; otherwise it's a tap (select, then tap a target).

let drag = null;

document.addEventListener('pointerdown', (e) => {
  const h = e.target.closest('[data-drag]');
  if (!h || view.screen !== 'game') return;
  drag = { pid: h.dataset.drag, x0: e.clientX, y0: e.clientY, started: false, ghost: null };
});

window.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (!drag.started) {
    if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 8) return;
    drag.started = true;
    const g = game(); const p = player(g, drag.pid);
    const ghost = document.createElement('div');
    ghost.className = 'chip ghost';
    ghost.innerHTML = `<span class="num">${esc(p.num)}</span><span class="nm">${esc(p.name)}</span>`;
    document.body.appendChild(ghost);
    drag.ghost = ghost;
    document.body.classList.add('dragging', g.floor.includes(drag.pid) ? 'from-floor' : 'from-bench');
  }
  drag.ghost.style.transform = `translate(${e.clientX - 40}px, ${e.clientY - 22}px)`;
  drag.y = e.clientY;
  if (!drag.scroller) drag.scroller = setInterval(edgeScroll, 30);
  document.querySelectorAll('.hover').forEach((el) => el.classList.remove('hover'));
  const over = document.elementFromPoint(e.clientX, e.clientY);
  const t = over && (over.closest('.chip[data-pid], .pcard') || over.closest('.zone'));
  if (t) t.classList.add('hover');
});

// While dragging near the bottom of the screen (or just under the sticky header),
// scroll the page so off-screen floor spots can be reached.
function edgeScroll() {
  if (!drag) return;
  const top = $('.top') ? $('.top').getBoundingClientRect().bottom : 0;
  if (drag.y > innerHeight - 70) window.scrollBy(0, 14);
  else if (drag.y < top + 50 && drag.y > top - 10) window.scrollBy(0, -14);
}

function endDrag(e, cancelled) {
  if (!drag) return;
  const d = drag; drag = null;
  clearInterval(d.scroller);
  document.body.classList.remove('dragging', 'from-floor', 'from-bench');
  document.querySelectorAll('.hover').forEach((el) => el.classList.remove('hover'));
  if (d.ghost) d.ghost.remove();
  if (cancelled) return;
  if (d.started) {
    const over = document.elementFromPoint(e.clientX, e.clientY);
    if (dropPlayer(d.pid, over)) render();
    return;
  }
  // A tap: pick a player, then tap someone in the other zone (or the empty zone) to move them.
  if (selected && selected !== d.pid) {
    const target = document.querySelector(`[data-drag="${d.pid}"]`);
    const moved = dropPlayer(selected, target);
    selected = moved ? null : d.pid;
  } else {
    selected = selected === d.pid ? null : d.pid;
  }
  render();
}
window.addEventListener('pointerup', (e) => endDrag(e, false));
window.addEventListener('pointercancel', (e) => endDrag(e, true));

// Tapping an empty floor slot or the bench area finishes a tap-to-sub.
document.addEventListener('click', (e) => {
  if (!selected || e.target.closest('[data-drag], [data-act]')) return;
  const zone = e.target.closest('[data-zone]');
  if (zone && dropPlayer(selected, e.target)) { selected = null; render(); }
});

Cloud.init(remoteChanged);
render();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js');
}
