// A stand-in for the bender. It makes the same moves in the same order as the firmware,
// and keeps the position of every axis and of the bent wire for the 3D model.
//
// Machine frame, mm: the wire travels along +x, y is up, and wire is bent at the origin.
// pos.head: bender gear in degrees, 0 at rest, positive towards the home switch
// pos.z:    head rotation in program degrees     pos.pin: 0 down, 1 up     pos.feed: total mm fed
// wire:     points of the bent wire, free end first. It always continues to the origin.
import { parse, each, DEFAULTS, RANGES } from './bend.ts';
import type { Cmd, Config, Op, Vec } from './bend.ts';

const RAD = Math.PI / 180;
const FEED = 20, BEND = 45, RETURN = 80, TURN = 30, HOME = 30, PIN = 1 / .3;   // speeds in the firmware

// Solid parts the bent wire could run into: [name, min corner, max corner]
type Part = [name: string, lo: Vec, hi: Vec];
export const HEAD_PARTS: Part[] = [
  ['the bender plate', [-90, -72, -88], [45, -64, 62]],
  ['the bender motor', [-69, -64, 15], [-27, -24, 57]],
  ['the shaft clamp', [-88, -64, -11], [-74, 13, 11]],
];
export const GEAR = { r: 40, top: -4, bottom: -14 };
export const FIXED_PARTS: Part[] = [
  ['the bench', [-600, -70, -90], [-110, -58, 90]],
  ['the base', [-640, -170, -90], [-100, -130, 90]],
];

const spinX = ([x, y, z]: Vec, deg: number): Vec => { const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD); return [x, y * c - z * s, y * s + z * c]; };
const spinY = ([x, y, z]: Vec, deg: number): Vec => { const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD); return [x * c + z * s, y, z * c - x * s]; };
const inside = (p: Vec, [, lo, hi]: Part) => p.every((v, i) => v > lo[i] && v < hi[i]);

const PHASE: Partial<Record<Op, string>> = { F: 'Feeder gear pushes the wire out', Z: 'X motor turns the hollow shaft and the whole head', R: 'Head turns back to zero', P: 'Waiting' };

export class Sim {
  cfg: Config = { ...DEFAULTS }; pos = { feed: 0, head: -25, z: 0, pin: 0 }; wire: Vec[] = [[0, 0, 0]];
  state = 'Not homed'; homed = false; step = 0; total = 0; busy = false; halt = false; hit: { part: string; step: number } | null = null;
  rate = 1; paused = false; instant = false; phase = ''; mirror = (): boolean => false;
  done: Promise<void> = Promise.resolve();   // settles when the program ends

  // Rotation of the whole head about the wire, in the 3D model's direction
  get roll() { return this.mirror() ? this.pos.z : -this.pos.z; }

  async run(text: string) {
    this.paused = false;
    if (this.busy) throw new Error('Busy');
    const m = /^\s*set\s+(\S+)\s+(\S+)/i.exec(text);
    if (m) {
      const k = m[1].toLowerCase() as keyof Config, v = Number(m[2]), r = Object.hasOwn(RANGES, k) && RANGES[k];
      if (!r) throw new Error(`No setting called ${m[1]}`);
      if (!(v >= r[0] && v <= r[1])) throw new Error(`${k} must be ${r[0]} to ${r[1]}`);
      if (k === 'zgain' && this.pos.z) throw new Error('Send R first: zgain can only change at Z zero');
      this.cfg[k] = v; if (k === 'home') this.homed = false;
      return 'OK';
    }
    const p = parse(text, { cfg: this.cfg, z: this.pos.z });
    if (p.error) throw new Error(p.error);
    Object.assign(this, { busy: true, halt: false, step: 0, total: p.cmds.length, hit: null });
    this.done = this.play(p.cmds);
    return 'OK';
  }
  async stop() { this.halt = true; this.paused = false; return 'Stopping'; }
  async status() {
    return this.state + (this.busy ? ` (${this.step}/${this.total})` : '') + '\n' + Object.entries(this.cfg).map(([k, v]) => `${k}=${v.toFixed(3)}`).join('  ');
  }
  cut() { if (!this.busy) { this.wire = [[0, 0, 0]]; this.hit = null; } }

  async play(cmds: Cmd[]) {
    let ok = this.homed || await this.home();
    for (let i = 0; ok && i < cmds.length; i++) { this.step = i + 1; this.state = 'Running'; ok = await this.command(cmds[i]); }
    if (!ok) { this.homed = false; this.pos.pin = 0; }
    this.state = ok ? 'Done' : 'Stopped: will home before the next run';
    this.busy = false; this.phase = '';
  }
  async command({ op, v }: Cmd): Promise<boolean> {
    this.phase = PHASE[op] ?? '';
    if (op === 'F') return await this.move('feed', this.pos.feed + v, FEED, d => this.wire.forEach(p => { p[0] += d; })) && this.wait(.1);
    if (op === 'B') return !v || this.bend(v);
    if (op === 'Z') return await this.move('z', Math.round((this.pos.z + v) * 1e6) / 1e6, TURN) && this.wait(.1);
    if (op === 'R') return this.move('z', 0, TURN);
    if (op === 'P') return this.wait(v / 1000);
    return this.home();
  }
  async home() {
    this.state = 'Homing'; this.homed = false;
    this.phase = 'Pin drops, then the gear looks for the home switch';
    if (!(await this.move('pin', 0, PIN) && await this.move('head', this.cfg.home, HOME))) return false;
    this.phase = 'Switch found: gear backs off to its rest position';
    return this.homed = await this.move('head', 0, HOME);
  }
  async bend(v: number) {
    const side = v > 0 ? -1 : 1, from = v > 0 ? 0 : -this.cfg.gap, want = Math.abs(v), travel = this.cfg.gain * want + this.cfg.offset;
    if (from) this.phase = 'Pin stays down and ducks under the wire to the other side';
    if (from && !(await this.move('pin', 0, PIN) && await this.move('head', from, RETURN))) return false;
    this.phase = 'Servo turns its pinion: the rack lifts the pin beside the wire';
    if (!await this.move('pin', 1, PIN)) return false;
    this.wire.push([0, 0, 0]);
    // The wire follows the pin out, then springs back to the angle that was asked for
    const peak = Math.max(want, travel); let bent = 0;
    const follow = (angle: number) => { this.turn(side * (angle - bent)); bent = angle; };
    const out = () => Math.abs(this.pos.head - from);
    this.phase = `E motor turns the gear: the pin pushes the wire to ${peak.toFixed(0)}°`;
    if (!(await this.move('head', from + side * travel, BEND, () => follow(peak * out() / travel)) && await this.wait(.1))) return false;
    this.phase = peak - want > .5 ? `Pin backs away and the wire springs back to ${+want.toFixed(1)}°` : 'Pin backs away from the wire';
    if (!await this.move('head', from, RETURN, () => follow(Math.min(bent, Math.max(want, peak * out() / travel))))) return false;
    this.phase = 'Pin drops clear of the wire';
    return await this.move('pin', 0, PIN) && await this.move('head', 0, RETURN);
  }
  turn(deg: number) { this.wire = this.wire.map(p => spinX(spinY(spinX(p, -this.roll), deg), this.roll)); }

  async move(axis: keyof Sim['pos'], target: number, speed: number, moved?: (by: number) => void) {
    const way = Math.sign(target - this.pos[axis]);
    while (this.pos[axis] !== target) {
      const dt = await this.tick();
      if (this.halt) return false;
      const was = this.pos[axis], next = was + way * speed * dt;
      this.pos[axis] = (target - next) * way <= 0 ? target : next;
      moved?.(this.pos[axis] - was); this.look();
    }
    return !this.halt;
  }
  async wait(secs: number) { while (secs > 0 && !this.halt) secs -= await this.tick(); return !this.halt; }
  async tick(): Promise<number> {
    if (this.instant) return 1e9;
    const t = performance.now(); await new Promise(r => setTimeout(r, 10));
    return this.paused ? 0 : (performance.now() - t) / 1000 * this.rate;
  }

  // Remembers the first time the bent wire passes through a part
  look() {
    if (this.hit) return;
    const pts: Vec[] = [...this.wire, [0, 0, 0]];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i], n = Math.max(1, Math.ceil(Math.hypot(...a.map((v, k) => v - b[k])) / 2));
      for (let k = 0; k <= n; k++) {
        const p = each(a, (v, j) => v + (b[j] - v) * k / n), h = spinX(p, -this.roll);
        const part = h[1] < GEAR.top && h[1] > GEAR.bottom && Math.hypot(h[0], h[2]) < GEAR.r ? 'the big gear'
          : h[0] < -43 && h[0] > -300 && Math.hypot(h[1], h[2]) < 8.1 ? 'the hollow shaft'
          : h[0] < -5 && h[0] >= -43 && Math.hypot(h[1], h[2]) < 2.4 + (-5 - h[0]) * .1105 ? 'the nozzle'
          : (HEAD_PARTS.find(q => inside(h, q)) ?? FIXED_PARTS.find(q => inside(p, q)))?.[0];
        if (part) { this.hit = { part, step: this.step }; return; }
      }
    }
  }
}
