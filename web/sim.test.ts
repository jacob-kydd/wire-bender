import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, each } from './public/bend.ts';
import type { Vec } from './public/bend.ts';
import { Sim } from './public/sim.ts';
import { PRESETS, forMachine } from './public/presets.ts';

const go = async (program: string, mirror = false) => {
  const s = new Sim(); s.instant = true; s.mirror = () => mirror;
  await s.run(program); await s.done; return s;
};
const d = (a: Vec, b: Vec) => Math.hypot(...a.map((v, i) => v - b[i]));
const vol = ([a, b, c, e]: Vec[]) => { const [u, v, w] = [b, c, e].map(p => each(p, (q, i) => q - a[i])); return u[0] * (v[1] * w[2] - v[2] * w[1]) - u[1] * (v[0] * w[2] - v[2] * w[0]) + u[2] * (v[0] * w[1] - v[1] * w[0]); };

test('the simulated machine bends the same shape as the preview, and not its mirror image', async () => {
  for (const p of ['F40 B90 F40 B90 F40 B90 Z90 F40 B90 F40 B90 Z90 F40 B-90 F40 B-90 F40', 'F30 B90 F30 Z90 B90 F30', 'F20 B-48 Z-30 F25 B110 Z77 F31 B-20 R F22 B60 F20'])
    for (const mirror of [false, true]) {
      const s = await go(p, mirror), a: Vec[] = [...s.wire, [0, 0, 0]], b = parse(p, { mirror }).pts;
      const plain = b.filter((q, i) => !i || d(q, b[i - 1]) > 1e-9);
      assert.equal(s.state, 'Done'); assert.equal(a.length, plain.length);
      for (let i = 0; i < a.length; i++) for (let j = 0; j < i; j++) assert.ok(Math.abs(d(a[i], a[j]) - d(plain[i], plain[j])) < 1e-6);
      for (let i = 3; i < a.length; i++) assert.ok(Math.abs(vol(a.slice(i - 3, i + 1)) - vol(plain.slice(i - 3, i + 1))) < 1e-3);
    }
});
test('every bend ends with the pin down and the head at rest', async () => {
  const { pos, homed } = await go('F20 B45 F20 B-45 F20');
  assert.deepEqual([pos.head, pos.pin, pos.feed, homed], [0, 0, 60, true]);
});
test('stop holds the axes and forces a new homing', async () => {
  const s = new Sim(); s.rate = 20; await s.run('F500'); await new Promise(r => setTimeout(r, 900)); await s.stop(); await s.done;
  assert.ok(s.pos.feed > 0 && s.pos.feed < 500); assert.equal(s.homed, false); assert.match(await s.status(), /^Stopped/);
});
test('notices the wire running into a part', async () => {
  assert.equal((await go('F40 B90 F40')).hit, null);
  assert.ok((await go('F60 B90 F20 Z-90 F1')).hit || (await go('F60 B90 F20 Z90 F1')).hit);
});
// Steps of 0.02 s, so the wire is checked all the way through each sweep and not only where it ends
for (const name of ['Heart', 'Crown', 'Phone stand']) test(`${name} clears the machine, with soft and springy wire`, async () => {
  for (const mirror of [false, true]) for (const gain of [1, 1.08, 1.25]) {
    const s = new Sim(); s.tick = async () => .02; s.mirror = () => mirror; s.cfg.gain = gain;
    await s.run(forMachine(PRESETS[name].program, mirror)); await s.done;
    assert.equal(s.state, 'Done'); assert.equal(s.hit, null);
  }
});
