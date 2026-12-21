// Tests for the box-score math. Run: node tools/check.js
const assert = require('assert');
const { boxScore, runningScores } = require('../stats.js');

const players = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, num: String(i + 1), name: id }));
const five = ['a', 'b', 'c', 'd', 'e'];
const g = {
  players,
  events: [
    { type: 'paint_make', pid: 'a', floor: five },   // us 2
    { type: 'three_make', pid: 'b', floor: five },   // us 5
    { type: 'out_miss', pid: 'b', floor: five },
    { type: 'opp', pts: 2, floor: five },            // 5-2
    { type: 'sub', in: ['f'], out: ['a'], prev: five },
    { type: 'ft_make', pid: 'f', floor: ['f', 'b', 'c', 'd', 'e'] }, // 6-2
    { type: 'ft_miss', pid: 'f', floor: ['f', 'b', 'c', 'd', 'e'] },
    { type: 'opp', pts: 3, floor: ['f', 'b', 'c', 'd', 'e'] },       // 6-5
    { type: 'reb', pid: 'c', floor: ['f', 'b', 'c', 'd', 'e'] },
    { type: 'ast', pid: 'c', floor: ['f', 'b', 'c', 'd', 'e'] },
    { type: 'tof', pid: 'c', floor: ['f', 'b', 'c', 'd', 'e'] },
    { type: 'to', pid: 'd', floor: ['f', 'b', 'c', 'd', 'e'] },
    { type: 'tieup', pid: 'e', floor: ['f', 'b', 'c', 'd', 'e'] },
  ],
};
const b = boxScore(g);
assert.strictEqual(b.us, 6);
assert.strictEqual(b.opp, 5);
assert.strictEqual(b.lines.a.pts, 2);
assert.deepStrictEqual(b.lines.a.paint, [1, 1]);
assert.deepStrictEqual(b.lines.b.three, [1, 1]);
assert.deepStrictEqual(b.lines.b.out, [1, 2], 'outside includes threes');
assert.deepStrictEqual(b.lines.f.ft, [1, 2]);
assert.strictEqual(b.lines.a.pm, 5 - 2, 'a was on for 5-2');
assert.strictEqual(b.lines.f.pm, 1 - 3, 'f was on for 1-3');
assert.strictEqual(b.lines.b.pm, 6 - 5);
assert.strictEqual(b.lines.c.reb, 1);
assert.strictEqual(b.lines.c.ast, 1);
assert.strictEqual(b.team.ast, 1);
assert.strictEqual(b.lines.c.tof, 1);
assert.strictEqual(b.lines.d.to, 1);
assert.strictEqual(b.lines.e.tieup, 1);
assert.strictEqual(b.team.pts, 6);
assert.strictEqual(b.team.pm, 1);
const withOppReb = boxScore({ players, events: [...g.events, { type: 'opp_reb', floor: five }] });
assert.strictEqual(withOppReb.oppReb, 1);
assert.strictEqual(withOppReb.opp, 5, 'opponent rebound adds no points');
assert.strictEqual(withOppReb.team.reb, 1, 'our rebounds unchanged');
assert.deepStrictEqual(runningScores(g).at(-1), [6, 5]);
// On fire: 3 made field goals in a row; FTs neither count nor break it; a miss ends it.
const fireGame = (types) => ({ players, events: types.map((type) => ({ type, pid: 'a', floor: five })) });
const fire = (types) => require('../stats.js').onFire(boxScore(fireGame(types)).lines.a);
assert.strictEqual(fire(['paint_make', 'out_make']), false);
assert.strictEqual(fire(['paint_make', 'out_make', 'three_make']), true);
assert.strictEqual(fire(['paint_make', 'ft_miss', 'out_make', 'ft_make', 'three_make']), true);
assert.strictEqual(fire(['paint_make', 'out_make', 'three_make', 'paint_miss']), false);
assert.strictEqual(fire(['paint_miss', 'paint_make', 'paint_make', 'paint_make', 'reb']), true);
assert.strictEqual(b.lines.b.streak, 0, 'miss after make resets');
console.log('All box-score checks passed.');
