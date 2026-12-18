// Hoop Tally: screens, saving, and drag-to-sub. The stat math lives in stats.js,
// shared teams (Firebase) in cloud.js.
//
// How it fits together (Python analogy): D() returns one big dict {team, games}, and each
// render*() function rebuilds part of the page from it, like a template re-render.
// That dict is either this device's own data (json.dumps'd into localStorage), or, when
// signed in with a shared team picked, a live copy of the team in Firestore.
// Every change goes through S(), the matching "store" for whichever one is active,
// so the screens don't care where the data lives.

const KEY = 'hoopTally.v1';
const FLOOR_MAX = 5;
const $ = (sel) => document.querySelector(sel);

let local = load();
const D = () => Cloud.data || local;
const isCloud = () => !!Cloud.data;
let view = { screen: 'home', gameId: null, tab: 'court' };
let selected = null; // player picked by tapping (the no-drag way to sub)

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY));
    if (d && d.team && d.games) {
      for (const g of d.games) for (const ev of g.events) if (!ev.id) ev.id = eid();
      return d;
    }
  } catch (e) { /* fall through to a fresh start */ }
  return { team: { name: 'My Team', players: [] }, games: [] };
}
function save() { localStorage.setItem(KEY, JSON.stringify(local)); }
function uid() { return Math.random().toString(36).slice(2, 9); }
function eid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

// The on-device store. Cloud.store has the same functions but writes to Firestore.
const localStore = {
  setTeamName(name) { local.team.name = name; save(); },
  setPlayers(players) { local.team.players = players; save(); },
  newGame(g) { local.games.push(g); save(); },
  deleteGame(id) { local.games = local.games.filter((x) => x.id !== id); save(); },
  addEvent(g, ev) { g.events.push(ev); save(); },
  removeEvent(g, ev) { g.events = g.events.filter((e) => e.id !== ev.id); save(); },
  setFloor(g, floor) { g.floor = floor; save(); },
};
const S = () => (isCloud() ? Cloud.store : localStore);
const evs = (g) => g.events || [];
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function game() { return D().games.find((g) => g.id === view.gameId); }
function player(g, pid) { return g.players.find((p) => p.id === pid); }
function byNumber(a, b) { return (parseInt(a.num, 10) || 999) - (parseInt(b.num, 10) || 999) || a.name.localeCompare(b.name); }
function pmText(n) { return n > 0 ? '+' + n : String(n); }
function go(screen, extra = {}) {
  view = { ...view, screen, ...extra };
  selected = null;
  Cloud.watchGame(screen === 'game' ? view.gameId : null);
  render();
  window.scrollTo(0, 0);
}
// Score for the games list: shared games keep a running total so we needn't load every event.
function scoreOf(g) {
  if (g.score && !g.events) return g.score;
  const b = boxScore(g);
  return { us: b.us, opp: b.opp };
}

// ---------- Rendering ----------

function render() {
  const app = $('#app');
  if (view.screen === 'account') app.innerHTML = accountHTML();
  else if (Cloud.waiting || Cloud.state === 'loading') app.innerHTML = '<p class="hint pad center">Loading team…</p>';
  else if (view.screen === 'roster') app.innerHTML = rosterHTML();
  else if (view.screen === 'game' && game()) app.innerHTML = gameHTML();
  else { view.screen = 'home'; app.innerHTML = homeHTML(); }
  showFlash();
}

// Shared data can change at any moment (another coach). Re-render, except while you're
// typing in a box, which a re-render would wipe; then wait until you leave the box.
let pendingRender = false;
function remoteChanged() {
  const a = document.activeElement;
  if (a && a.matches('#app input') && view.screen !== 'game') { pendingRender = true; return; }
  render();
}
document.addEventListener('focusout', () => {
  if (pendingRender) { pendingRender = false; setTimeout(render, 250); }
});

function homeHTML() {
  const data = D();
  const n = data.team.players.length;
  const games = [...data.games].sort((a, b) => b.created - a.created);
  const rows = games.map((g) => {
    const b = scoreOf(g);
    const res = b.us > b.opp ? 'W' : b.us < b.opp ? 'L' : 'T';
    return `<li class="gamerow">
      <button class="open" data-act="open" data-id="${g.id}">
        <span class="vs">vs ${esc(g.opponent)}</span>
        <span class="when">${esc(g.date)}</span>
        <span class="res res-${res}">${b.us}–${b.opp} ${b.us || b.opp ? res : ''}</span>
      </button>
      <button class="del" data-act="delgame" data-id="${g.id}" title="Delete game">✕</button>
    </li>`;
  }).join('');
  return `<section class="home">
    <h1>Hoop Tally</h1>
    <p class="team">${esc(data.team.name)}</p>
    <button class="acct" data-act="account">${isCloud()
      ? `<span class="dot on"></span>Shared team · ${esc(Cloud.email)}`
      : '<span class="dot"></span>This device only · <u>Share with coaches</u>'}</button>
    <button class="big" data-act="roster">Roster (${n} player${n === 1 ? '' : 's'})</button>
    <form class="newgame" data-form="newgame">
      <input name="opp" placeholder="Opponent" autocomplete="off" maxlength="30">
      <button class="big primary" ${n ? '' : 'disabled'}>New game</button>
    </form>
    ${n ? '' : '<p class="hint">Add your players to the roster first.</p>'}
    ${rows ? `<h2>Games</h2><ul class="games">${rows}</ul>` : ''}
    <div class="backup" ${isCloud() ? 'hidden' : ''}>
      <button class="link" data-act="export">Back up all data</button>
      <label class="link">Restore from backup<input type="file" accept=".json,application/json" data-act="import" hidden></label>
    </div>
  </section>`;
}

function rosterHTML() {
  const data = D();
  const rows = [...data.team.players].sort(byNumber).map((p) => `
    <li class="rrow" data-id="${p.id}">
      <input class="num" data-field="num" value="${esc(p.num)}" inputmode="numeric" maxlength="3" placeholder="#">
      <input class="nm" data-field="name" value="${esc(p.name)}" maxlength="24" placeholder="Name">
      <button class="del" data-act="delplayer" data-id="${p.id}" title="Remove">✕</button>
    </li>`).join('');
  return `<section class="roster">
    <header class="bar"><button class="back" data-act="home">‹ Done</button><h2>Roster</h2></header>
    <label class="teamname">Team name <input data-field="teamname" value="${esc(data.team.name)}" maxlength="30"></label>
    <ul class="rlist">${rows}</ul>
    <form class="addp" data-form="addplayer">
      <input name="num" class="num" inputmode="numeric" maxlength="3" placeholder="#">
      <input name="name" class="nm" maxlength="24" placeholder="Player name" autocomplete="off">
      <button class="primary">Add</button>
    </form>
    <p class="hint">Changes here apply to new games. Games already started keep their own list.</p>
    ${isCloud() ? coachesHTML() : ''}
  </section>`;
}

function coachesHTML() {
  const t = D().team;
  const owner = Cloud.isOwner();
  const rows = t.coaches.map((e) => `<li><span>${esc(e)}</span>${e === Cloud.email ? '<em>you</em>' : ''}${owner && e !== Cloud.email
    ? `<button class="del" data-act="delcoach" data-email="${esc(e)}" title="Remove">✕</button>` : ''}</li>`).join('');
  return `<h2 class="sect">Coaches</h2>
    <p class="hint">Everyone here can log stats and see every game of this team. They sign in with this email (Google or an email link).</p>
    <ul class="coaches">${rows}</ul>
    ${owner ? `<form class="addp" data-form="addcoach">
      <input name="email" type="email" class="nm" placeholder="coach@example.com" autocomplete="off" autocapitalize="off">
      <button class="primary">Add coach</button></form>` : '<p class="hint">Only the team\'s creator can change this list.</p>'}`;
}

function accountHTML() {
  const st = Cloud.state;
  let body;
  if (st === 'loading') body = '<p class="hint">Connecting…</p>';
  else if (st === 'need-email') {
    body = `<p>To finish signing in, type the email address the link was sent to.</p>
      <form class="addp" data-form="finishlink"><input name="email" type="email" class="nm" placeholder="you@example.com" autocapitalize="off"><button class="primary">Sign in</button></form>`;
  } else if (!Cloud.user) {
    body = `<p>Sign in to keep a team in the cloud. Every coach you add can log stats and see all the games, live, from their own phone. Without signing in, Hoop Tally keeps everything on this device only.</p>
      <button class="big primary" data-act="google">Sign in with Google</button>
      <p class="hint center">or get a sign-in link by email</p>
      <form class="addp" data-form="emaillink"><input name="email" type="email" class="nm" placeholder="you@example.com" autocapitalize="off"><button>Email me a link</button></form>`;
  } else {
    const teams = Cloud.teams.map((t) => `<li><button class="teamopt ${Cloud.teamId === t.id ? 'on' : ''}" data-act="pickteam" data-id="${t.id}">
        <b>${esc(t.name)}</b><span>${t.owner === Cloud.myUid() ? 'yours' : 'coach'} · ${t.players.length} players · ${t.coaches.length} coach${t.coaches.length === 1 ? '' : 'es'}</span></button></li>`).join('');
    const lp = local.team.players.length, lg = local.games.length;
    body = `<p>Signed in as <b>${esc(Cloud.email)}</b> <button class="link" data-act="signout">Sign out</button></p>
      <h2 class="sect">Your teams</h2>
      <ul class="teams">${teams || (!Cloud.teamsLoaded ? '<li class="hint">Loading your teams…</li>' : '') || '<li class="hint">No shared teams yet. Create one below, or ask a team\'s creator to add your email as a coach.</li>'}
        <li><button class="teamopt ${!Cloud.teamId ? 'on' : ''}" data-act="pickteam" data-id=""><b>This device only</b><span>not shared · ${lp} players · ${lg} games</span></button></li></ul>
      <h2 class="sect">Create a shared team</h2>
      <form data-form="createteam" class="createteam">
        <input name="name" placeholder="Team name" value="${esc(local.team.name)}" maxlength="30">
        ${lp ? `<label class="chk"><input type="checkbox" name="copy" checked> Copy this device's ${lp} players${lg ? ` and ${lg} game${lg === 1 ? '' : 's'}` : ''}</label>` : ''}
        <button class="big primary">Create team</button>
      </form>`;
  }
  const err = Cloud.lastError === 'denied'
    ? (Cloud.user ? `<p class="err">Your email (${esc(Cloud.email)}) isn't approved to create teams yet. Ask the app's owner to approve it, or ask a team's creator to add you as a coach.</p>` : '')
    : Cloud.lastError ? `<p class="err">${esc(Cloud.lastError)}</p>` : '';
  return `<section class="roster account">
    <header class="bar"><button class="back" data-act="home">‹ Done</button><h2>Coaches & sign-in</h2></header>
    ${err}${body}
  </section>`;
}

function gameHTML() {
  const g = game();
  const b = boxScore(g);
  const tabs = ['court', 'box', 'log'].map((t) =>
    `<button class="tab ${view.tab === t ? 'on' : ''}" data-act="tab" data-tab="${t}">${{ court: 'Court', box: 'Box score', log: 'Log' }[t]}</button>`).join('');
  let body = '';
  if (view.tab === 'court') body = courtHTML(g, b);
  else if (view.tab === 'box') body = boxHTML(g, b);
  else body = logHTML(g);
  return `<section class="game">
    <div class="top">
      <header class="scorebar">
        <button class="back" data-act="home" title="All games">‹</button>
        <div class="side us"><span class="tname">${esc(D().team.name)}</span><b>${b.us}</b></div>
        <div class="side them"><b>${b.opp}</b><span class="tname">${esc(g.opponent)}</span></div>
        <button class="undo" data-act="undo" ${myEvents(g).length ? '' : 'disabled'} title="Undo your last tap">↶</button>
      </header>
      <div class="oppbar"><span>${esc(g.opponent)} scored</span>
        <button data-act="opp" data-pts="1">+1</button><button data-act="opp" data-pts="2">+2</button><button data-act="opp" data-pts="3">+3</button>
      </div>
      <nav class="tabs">${tabs}</nav>
      ${view.tab === 'court' ? benchHTML(g, b) : ''}
    </div>
    ${body}
  </section>`;
}

function chip(p, b, where) {
  const l = b.lines[p.id];
  return `<div class="chip ${selected === p.id ? 'sel' : ''}" data-drag="${p.id}" data-pid="${p.id}" data-where="${where}">
    <span class="num">${esc(p.num)}</span><span class="nm">${esc(p.name)}</span>${onFire(l) ? '<span class="mini">🔥</span>' : ''}${l.pts ? `<span class="mini">${l.pts}</span>` : ''}
  </div>`;
}

function benchHTML(g, b) {
  const bench = g.players.filter((p) => !g.floor.includes(p.id)).sort(byNumber);
  return `<div class="bench zone" data-zone="bench">
    <div class="zlabel">Bench <span>drag onto the floor, or tap one then tap a floor player</span></div>
    <div class="chips">${bench.map((p) => chip(p, b, 'bench')).join('') || '<span class="empty">Everyone is on the floor</span>'}</div>
  </div>`;
}

function courtHTML(g, b) {
  const cards = g.floor.map((pid) => {
    const p = player(g, pid);
    const l = b.lines[pid];
    const btns = BUTTONS.map((t) => {
      const s = STATS[t];
      const sub = s.kind === 'make' ? 'Make' : s.kind === 'miss' ? 'Miss' : '';
      const label = s.short || s.label;
      return `<button class="st ${s.kind}" data-act="stat" data-type="${t}" data-pid="${pid}">${label}${sub ? `<small>${sub}</small>` : ''}</button>`;
    }).join('');
    const bits = [`${l.pts} pts`];
    if (l.reb) bits.push(`${l.reb} reb`);
    if (l.tof) bits.push(`${l.tof} tof`);
    if (l.to) bits.push(`${l.to} to`);
    const hot = onFire(l);
    return `<div class="pcard ${hot ? 'fire' : ''}" data-pid="${pid}">
      ${hot ? '<div class="flames" aria-hidden="true"></div>' : ''}
      <div class="phead ${selected === pid ? 'sel' : ''}" data-drag="${pid}" data-where="floor">
        <span class="grip">⠿</span><span class="num">${esc(p.num)}</span><span class="nm">${esc(p.name)}${hot ? ` <span class="hot" title="${l.streak} straight makes">🔥${l.streak}</span>` : ''}</span>
        <span class="line">${bits.join(' · ')}</span><span class="pm ${l.pm > 0 ? 'pos' : l.pm < 0 ? 'neg' : ''}">${pmText(l.pm)}</span>
      </div>
      <div class="btns">${btns}</div>
      <div class="flash" data-flash="${pid}" aria-live="polite"></div>
    </div>`;
  }).join('');
  const slots = Array.from({ length: FLOOR_MAX - g.floor.length }, () =>
    '<div class="slot">Drag a player here</div>').join('');
  return `<div class="floor zone" data-zone="floor">
    <div class="zlabel">On the floor <b class="cnt">${g.floor.length}/${FLOOR_MAX}</b><span>drag a name back to the bench to sub out</span></div>
    <div class="cards">${cards}${slots}</div>
  </div>`;
}

function boxHTML(g, b) {
  const head = ['#', 'Player', 'PTS', 'Paint', 'Out', '3PT', 'FT', 'REB', 'TIE', 'TO', 'TOF', '+/-'];
  const cells = (l) => [l.pts, `${l.paint[0]}-${l.paint[1]}`, `${l.out[0]}-${l.out[1]}`, `${l.three[0]}-${l.three[1]}`,
    `${l.ft[0]}-${l.ft[1]}`, l.reb, l.tieup, l.to, l.tof];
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
        <tr class="pctrow"><td></td><td class="pn">FG%</td><td></td><td>${pct(t.paint)}</td><td>${pct(t.out)}</td><td>${pct(t.three)}</td><td>${pct(t.ft)}</td><td colspan="5"></td></tr>
        <tr><td></td><td class="pn">${esc(g.opponent)}</td><td>${b.opp}</td><td colspan="9"></td></tr>
      </tfoot>
    </table>
    <p class="hint">Out = every shot outside the paint, 3s included. +/- = points scored minus points allowed while the player was on the floor. Players on the floor now are highlighted.</p>
    <button class="big" data-act="share">Share box score</button>
  </div>`;
}

function logHTML(g) {
  if (!evs(g).length) return '<p class="hint pad">Nothing yet. Stats you add show up here, newest first.</p>';
  const scores = runningScores(g);
  const name = (pid) => { const p = player(g, pid); return p ? `#${esc(p.num)} ${esc(p.name)}` : '?'; };
  const items = evs(g).map((ev, i) => {
    let text;
    let canDelete = true;
    if (ev.type === 'opp') text = `${esc(g.opponent)} +${ev.pts}`;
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
    const who = isCloud() && ev.by && ev.by !== Cloud.email ? `<span class="by">${esc(ev.by.split('@')[0])}</span>` : '';
    return `<li class="${ev.type === 'opp' ? 'oppev' : ''}"><span class="sc">${scores[i][0]}–${scores[i][1]}</span><span class="tx">${text}${who}</span>${canDelete ? `<button class="del" data-act="delevent" data-id="${ev.id}" title="Delete">✕</button>` : ''}</li>`;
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
  return isCloud() ? evs(g).filter((e) => e.by === Cloud.email) : evs(g);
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
  const lines = [`${D().team.name} ${b.us}, ${g.opponent} ${b.opp} (${g.date})`, ''];
  lines.push('# Player: PTS | Paint | Out | 3PT | FT | REB TIE TO TOF | +/-');
  for (const p of [...g.players].sort(byNumber)) {
    const l = b.lines[p.id];
    lines.push(`${p.num} ${p.name}: ${l.pts} | ${l.paint.join('-')} | ${l.out.join('-')} | ${l.three.join('-')} | ${l.ft.join('-')} | ${l.reb} ${l.tieup} ${l.to} ${l.tof} | ${pmText(l.pm)}`);
  }
  const t = b.team;
  lines.push(`Team: ${t.pts} | ${t.paint.join('-')} | ${t.out.join('-')} | ${t.three.join('-')} | ${t.ft.join('-')} | ${t.reb} ${t.tieup} ${t.to} ${t.tof}`);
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
    if (!d.team || !Array.isArray(d.games)) throw new Error('bad');
    local = d; save(); render(); toast('Restored');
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
  const g = game();
  switch (act) {
    case 'home': return go('home');
    case 'roster': return go('roster');
    case 'account': Cloud.clearError(); return go('account');
    case 'google':
      Cloud.signInWithGoogle().catch((err) => { if (err.code !== 'auth/popup-closed-by-user') toast('Sign-in failed: ' + (err.code || err)); });
      return;
    case 'signout': Cloud.signOut(); return render();
    case 'pickteam': Cloud.selectTeam(btn.dataset.id || null); return go('home');
    case 'delcoach':
      Cloud.store.setCoaches(D().team.coaches.filter((e) => e !== btn.dataset.email)); return;
    case 'open': return go('game', { gameId: btn.dataset.id, tab: 'court' });
    case 'tab': view.tab = btn.dataset.tab; selected = null; return render();
    case 'delgame':
      if (!confirmTap('g' + btn.dataset.id, btn)) return;
      Promise.resolve(S().deleteGame(btn.dataset.id)).catch((err) => toast('Could not delete: ' + (err.code || err)));
      return render();
    case 'delplayer':
      S().setPlayers(D().team.players.filter((p) => p.id !== btn.dataset.id)); return render();
    case 'stat': {
      const { type, pid } = btn.dataset;
      addEvent({ type, pid });
      render();
      const s = STATS[type];
      flash(pid, s.kind === 'make' ? `+${s.pts} ${s.label}` : s.kind === 'miss' ? `${s.label} miss` : s.label, s.kind);
      return;
    }
    case 'opp': addEvent({ type: 'opp', pts: +btn.dataset.pts }); return render();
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

document.addEventListener('change', (e) => {
  if (e.target.dataset.act === 'import' && e.target.files[0]) importData(e.target.files[0]);
});

// Roster edits save when you leave the box (or press Enter).
document.addEventListener('change', (e) => {
  const f = e.target.dataset.field;
  if (!f) return;
  if (f === 'teamname') S().setTeamName(e.target.value);
  else {
    const id = e.target.closest('.rrow').dataset.id;
    S().setPlayers(D().team.players.map((p) => (p.id === id ? { ...p, [f]: e.target.value } : p)));
  }
});

document.addEventListener('submit', (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.form === 'addplayer') {
    const name = form.name.value.trim();
    if (!name) return form.name.focus();
    S().setPlayers([...D().team.players, { id: uid(), num: form.num.value.trim(), name }]);
    render();
    $('.addp .num').focus();
  } else if (form.dataset.form === 'newgame') {
    const opponent = form.opp.value.trim() || 'Opponent';
    const date = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
    const g = {
      id: uid(), created: Date.now(), date, opponent,
      players: D().team.players.map((p) => ({ ...p })), // this game's own copy of the roster
      floor: [], events: [],
    };
    S().newGame(g);
    go('game', { gameId: g.id, tab: 'court' });
  } else if (form.dataset.form === 'addcoach') {
    const addr = form.email.value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(addr)) return toast('That doesn\'t look like an email address');
    if (!D().team.coaches.includes(addr)) Cloud.store.setCoaches([...D().team.coaches, addr]);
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
  } else if (form.dataset.form === 'createteam') {
    const name = form.name.value.trim() || 'My Team';
    const copy = form.copy && form.copy.checked;
    const btn = form.querySelector('button');
    btn.disabled = true; btn.textContent = 'Creating…';
    Cloud.createTeam(name, copy ? local.team.players : [], copy ? local.games : [])
      .then(() => { toast('Team created'); go('roster'); })
      .catch((err) => {
        btn.disabled = false; btn.textContent = 'Create team';
        toast(err.code === 'permission-denied' ? 'Your email isn\'t approved to create teams yet' : 'Could not create: ' + (err.code || err));
      });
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
