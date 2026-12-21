// Stat definitions and box-score math. No screen code here, so it can be tested
// with plain Node (see tools/check.js). Think of it like a Python module of pure functions.

// Every button press becomes an "event" in the game's list. `type` is one of these keys.
const STATS = {
  paint_make: { label: 'Paint', kind: 'make', pts: 2, shot: 'paint' },
  paint_miss: { label: 'Paint', kind: 'miss', shot: 'paint' },
  out_make:   { label: 'Outside', kind: 'make', pts: 2, shot: 'out' },
  out_miss:   { label: 'Outside', kind: 'miss', shot: 'out' },
  three_make: { label: '3PT', kind: 'make', pts: 3, shot: 'three' },
  three_miss: { label: '3PT', kind: 'miss', shot: 'three' },
  ft_make:    { label: 'FT', kind: 'make', pts: 1, shot: 'ft' },
  ft_miss:    { label: 'FT', kind: 'miss', shot: 'ft' },
  reb:        { label: 'Rebound', short: 'REB', kind: 'count' },
  ast:        { label: 'Assist', short: 'AST', kind: 'count' },
  tieup:      { label: 'Tie-up', short: 'TIE', kind: 'count' },
  to:         { label: 'Turnover', short: 'TO', kind: 'count' },
  tof:        { label: 'TO forced', short: 'TOF', kind: 'count' },
};

// Order of buttons on each player card (two rows of six). 'ft' is one button that
// opens a Make / Miss choice, since free throws aren't a rush.
const BUTTONS = [
  'paint_make', 'paint_miss', 'out_make', 'out_miss', 'three_make', 'three_miss',
  'ft', 'reb', 'ast', 'tieup', 'to', 'tof',
];

function emptyLine() {
  return {
    pts: 0,
    paint: [0, 0], out: [0, 0], three: [0, 0], ft: [0, 0], // [made, attempted]
    reb: 0, ast: 0, tieup: 0, to: 0, tof: 0,
    pm: 0, // plus/minus
    streak: 0, // made field goals in a row (free throws don't count or break it)
  };
}

// Points an event is worth: positive for us, negative for the opponent, 0 otherwise.
function eventPoints(ev) {
  if (ev.type === 'opp') return -ev.pts;
  const s = STATS[ev.type];
  return s && s.pts ? s.pts : 0;
}

// Add one stat event to a player's line.
function applyStat(line, type) {
  const s = STATS[type];
  if (!s) return;
  if (s.shot) {
    const pair = line[s.shot];
    pair[1] += 1;
    if (s.kind === 'make') { pair[0] += 1; line.pts += s.pts; }
    if (s.shot !== 'ft') line.streak = s.kind === 'make' ? line.streak + 1 : 0;
    // "Outside" means every shot outside the paint, so 3-pointers count there too.
    if (s.shot === 'three') {
      line.out[1] += 1;
      if (s.kind === 'make') line.out[0] += 1;
    }
  } else {
    line[type] += 1;
  }
}

// Build the box score for a game. Like a Python function returning a dict:
// { lines: {playerId: line}, team: line, us, opp, oppReb }
function boxScore(game) {
  const lines = {};
  for (const p of game.players) lines[p.id] = emptyLine();
  const team = emptyLine();
  let us = 0, opp = 0, oppReb = 0;
  for (const ev of game.events || []) {
    if (ev.type === 'sub') continue;
    if (ev.type === 'opp_reb') { oppReb += 1; continue; }
    const swing = eventPoints(ev);
    if (swing > 0) us += swing;
    if (swing < 0) opp -= swing;
    // Plus/minus: everyone on the floor when points were scored shares the swing.
    if (swing !== 0) {
      for (const pid of ev.floor || []) if (lines[pid]) lines[pid].pm += swing;
    }
    if (ev.type !== 'opp' && lines[ev.pid]) {
      applyStat(lines[ev.pid], ev.type);
      applyStat(team, ev.type);
    }
  }
  team.pm = us - opp;
  return { lines, team, us, opp, oppReb };
}

// Running score after each event, for the play-by-play log.
function runningScores(game) {
  let us = 0, opp = 0;
  return (game.events || []).map((ev) => {
    const swing = eventPoints(ev);
    if (swing > 0) us += swing;
    if (swing < 0) opp -= swing;
    return [us, opp];
  });
}

// "On fire": three or more made field goals in a row, until the next miss.
const FIRE_STREAK = 3;
function onFire(line) { return line.streak >= FIRE_STREAK; }

function pct(pair) {
  return pair[1] ? Math.round((100 * pair[0]) / pair[1]) + '%' : '';
}

if (typeof module !== 'undefined') {
  module.exports = { STATS, BUTTONS, boxScore, runningScores, eventPoints, emptyLine, pct, onFire };
}
