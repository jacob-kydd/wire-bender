import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, compile, fromGcode, toGcode, each } from './public/bend.ts';
import type { Point, Vec, CompileOptions, Compiled } from './public/bend.ts';

const c = (x: number, y: number, z = 0, curve = false): Point => ({ x, y, z, curve });
const dist = (a: Vec, b: Vec) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// Farthest any target point is from the wire that the program really makes
const miss = (target: Vec[], pts: Vec[]) => Math.max(...target.map(t => Math.min(...pts.slice(1).map((b, i) => {
  const a = pts[i], ab = each(b, (v, j) => v - a[j]), L = ab.reduce((s, v) => s + v * v, 0) || 1;
  const u = Math.max(0, Math.min(1, ab.reduce((s, v, j) => s + v * (t[j] - a[j]), 0) / L));
  return dist(t, each(a, (v, j) => v + ab[j] * u));
}))));
// Compiles a shape that is expected to work
const made = (points: Point[], opts: CompileOptions = {}): Compiled => {
  const r = compile(points, opts);
  if (r.error !== undefined) assert.fail(r.error);
  return r;
};
const roundTrip = (points: Point[], opts: CompileOptions = {}, tol = .5) => {
  const r = made(points, opts);
  const back = parse(r.program, { mirror: opts.mirror, cfg: opts.cfg, frame: { ...r.frame } });
  assert.equal(back.error, '');
  const moved = back.pts.map(p => each(p, (v, i) => v + r.target[0][i]));
  assert.ok(miss(r.target, moved) < tol, `off by ${miss(r.target, moved)} mm: ${r.program}`);
  return r;
};

test('square is the obvious program', () => {
  assert.equal(made([c(0, 0), c(40, 0), c(40, 40), c(0, 40), c(0, 0)]).program, 'F40 B90 F40 B90 F40 B90 F40');
});
test('flat zigzag never turns the head', () => {
  const r = roundTrip([c(0, 0), c(30, 0), c(30, 30), c(60, 30), c(60, 0), c(90, 0)]);
  assert.doesNotMatch(r.program, /Z/);
});
test('3D cube path, both hands', () => {
  const cube = [c(0, 0, 0), c(40, 0, 0), c(40, 40, 0), c(0, 40, 0), c(0, 0, 0), c(0, 0, 40), c(40, 0, 40), c(40, 40, 40), c(0, 40, 40), c(0, 0, 40)];
  roundTrip(cube); roundTrip(cube, { mirror: true });
});
test('helix stays inside the cable limit', () => {
  const pts = Array.from({ length: 49 }, (_, i) => c(15 * Math.cos(i * Math.PI / 6), 15 * Math.sin(i * Math.PI / 6), i * 1.5, true));
  roundTrip(pts, { step: 6 }, 1);
});
test('closed circle keeps its size', () => {
  const pts = Array.from({ length: 13 }, (_, i) => c(30 * Math.cos(i * Math.PI / 6), 30 * Math.sin(i * Math.PI / 6), 0, true));
  pts[12] = { ...pts[0] };
  const r = roundTrip(pts, { step: 8 });
  assert.ok(Math.abs(parse(r.program).wire - 2 * Math.PI * 30) < 3);
});
test('resize sets the longest side', () => {
  assert.equal(made([c(0, 0), c(10, 0), c(10, 5)], { size: 100 }).program, 'F100 B90 F50');
});
test('a pentagram corner is split, a reversal is refused', () => {
  const star = [0, 2, 4, 1, 3, 0].map(i => c(50 * Math.sin(i * 1.2566370614), 50 * Math.cos(i * 1.2566370614)));
  assert.match(roundTrip(star).notes[0], /too sharp/);
  assert.match(compile([c(0, 0), c(50, 0), c(1, 0)]).error ?? '', /doubles/);
});
test('random 3D paths round-trip', () => {
  let s = 7; const rnd = () => (s = s * 16807 % 2147483647) / 2147483647;
  let done = 0;
  for (let k = 0; k < 300; k++) {
    const pts = Array.from({ length: 12 }, () => c(rnd() * 100, rnd() * 100, rnd() * 100));
    if (!compile(pts).error) { roundTrip(pts, { mirror: k % 2 === 1 }, 1); done++; }
  }
  assert.ok(done > 100, `only ${done} usable`);
});
test('refuses what the firmware refuses', () => {
  for (const [p, m] of [['B126', /travel/], ['B-119', /travel/], ['F0', /feed/], ['Z100 Z100', /180/], ['G1', /understand/], ['R5', /understand/], ['', /Nothing/], ['P-1', /pause/]] as [string, RegExp][])
    assert.match(parse(p).error, m);
  assert.equal(parse('F40 B125 Z180 R Z-180 P500 H').error, '');
});
test('G-code becomes the same program', () => {
  const words = 'F40 B90 Z-12.5 F30 B-45 R P500 H';
  assert.equal(fromGcode(toGcode(parse(words).cmds)).text, words);
  assert.equal(fromGcode('N10 g1x40y90 f1200 ; first side\n(turn) G0 Z15\nX5\nG4 S.5\nM30').text, 'F40 B90 Z15 F5 P500');
  assert.equal(fromGcode('F40 B90\nZ90 R').text, 'F40 B90\nZ90 R'.replace('\n', ' '));
  for (const [g, m] of [['G2 X5 Y5', /not supported/], ['G90', /absolute/], ['G1 E5', /belong/], ['G1 X', /understand/], ['G1 X1.2.3', /understand|belong/]] as [string, RegExp][]) assert.match(fromGcode(g).error, m);
});
