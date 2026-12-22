// Geometry shared by the page, the simulator and the tests.
//   parse():   F/B/Z program -> 3D points for the preview, checked with the firmware's rules
//   compile(): 3D points     -> F/B/Z program the head can reach
// The rules here mirror loadProgram() in esp32_wire_bender.ino. Change both together.

export type Vec = [x: number, y: number, z: number];
export interface Point { x: number; y: number; z: number; curve: boolean }
// The wire's direction and the bend axis at the free end
export interface Frame { d: Vec; n: Vec }
export type Op = 'F' | 'B' | 'Z' | 'P' | 'R' | 'H';
// w is the word as written, v its number
export interface Cmd { op: Op; v: number; w: string }

export const DEFAULTS = { feed: 93, gain: 1.08, offset: 0, zgain: 1.05, gap: 43, home: 94.5, pinup: 40, pindown: 130 };
export type Config = typeof DEFAULTS;
export const RANGES: Record<keyof Config, [min: number, max: number]> = { feed: [10, 500], gain: [.8, 1.6], offset: [-10, 30], zgain: [.8, 1.5], gap: [10, 80], home: [20, 130], pinup: [0, 180], pindown: [0, 180] };
export const MAX_CMDS = 400, HEAD_MIN = -135, HEAD_MAX = 85, Z_LIMIT = 180;

export const each = (a: Vec, f: (v: number, i: number) => number): Vec => [f(a[0], 0), f(a[1], 1), f(a[2], 2)];
export const vec = (p: Point): Vec => [p.x, p.y, p.z];
const sub = (a: Vec, b: Vec) => each(a, (v, i) => v - b[i]);
const add = (a: Vec, b: Vec, s = 1) => each(a, (v, i) => v + b[i] * s);
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: Vec) => Math.hypot(...a);
const unit = (a: Vec) => { const l = len(a); return each(a, v => v / l); };
const DEG = 180 / Math.PI;
const angle = (a: Vec, b: Vec) => Math.atan2(len(cross(a, b)), dot(a, b)) * DEG;
const rot = (v: Vec, k: Vec, deg: number) => {
  const c = Math.cos(deg / DEG), s = Math.sin(deg / DEG), x = cross(k, v), d = dot(v, k);
  return each(v, (q, i) => q * c + x[i] * s + k[i] * d * (1 - c));
};
const r1 = (v: number) => Math.round(v * 10) / 10;

// Largest bend each way, from the head travel and the current calibration
export const maxBend = (cfg: Config = DEFAULTS) => ({
  pos: (-HEAD_MIN - cfg.offset) / cfg.gain,
  neg: (HEAD_MAX + cfg.gap - cfg.offset) / cfg.gain,
});

interface ParseOptions { cfg?: Config; mirror?: boolean; frame?: Frame | null; z?: number }
export type Program = ReturnType<typeof parse>;
export function parse(text: string, { cfg = DEFAULTS, mirror = false, frame, z = 0 }: ParseOptions = {}) {
  let p: Vec = [0, 0, 0], d: Vec = frame?.d ?? [1, 0, 0], n: Vec = frame?.n ?? [0, 0, 1];
  const cmds = [], pts = [p], reach = [];       // reach[i] = points formed once step i is done
  let wire = 0, bends = 0, secs = 0, shortest = Infinity, error = '';
  for (const w of text.trim().split(/\s+/).filter(Boolean)) {
    const op = w[0].toUpperCase() as Op, num = w.slice(1), v = num === '' ? 0 : Number(num);
    if (cmds.length >= MAX_CMDS) { error = `Too long: ${MAX_CMDS} steps at most`; break; }
    if ('RH'.includes(op) ? num !== '' : !('FBZP'.includes(op) && num !== '' && Number.isFinite(v))) { error = `I don't understand "${w}"`; break; }
    if (op === 'F') {
      if (v <= 0 || v > 1000) { error = `${w}: feed 0 to 1000 mm`; break; }
      p = add(p, d, v); pts.push(p); wire += v; secs += v / 20 + .3;
      if (bends) shortest = Math.min(shortest, v);
    }
    if (op === 'P') {
      if (v < 0 || v > 60000) { error = `${w}: pause 0 to 60000 ms`; break; }
      secs += v / 1000;
    }
    if (op === 'B' && v) {
      const head = cfg.gain * Math.abs(v) + cfg.offset;
      if (head <= 0 || (v > 0 ? -head < HEAD_MIN : head - cfg.gap > HEAD_MAX)) { error = `${w}: outside the head's travel`; break; }
      d = rot(d, n, v); bends++;
      secs += head / 45 + head / 80 + (v > 0 ? .9 : 1.5 + 2 * cfg.gap / 80);
    }
    if (op === 'Z') {
      z += v;
      if (Math.abs(z) > Z_LIMIT) { error = `${w}: Z would pass 180 degrees and wind the cables`; break; }
      n = rot(n, d, mirror ? -v : v); secs += Math.abs(v) / 30 + .3;
    }
    if (op === 'R') { n = rot(n, d, mirror ? z : -z); secs += Math.abs(z) / 30; z = 0; }
    if (op === 'H') secs += 6;
    cmds.push({ op, v, w }); reach.push(pts.length);
  }
  if (!error && !cmds.length) error = 'Nothing to run';
  return { cmds, pts, reach, error, wire, bends, secs, shortest, z };
}

// G-code to F/B/Z words. X feeds, Y bends, Z rotates the head, in the order written. Moves are always relative.
// Lines without G-code pass through unchanged, so both styles can be mixed.
export function fromGcode(text: string): { text: string; error: string } {
  const out: string[] = [];
  for (const raw of text.split(/\n/)) {
    const line = raw.replace(/;.*$/, '').replace(/\([^)]*\)/g, ' ').trim();
    if (!/(^|[\s\d])[GMXY]\s*[-+.\d]/i.test(line)) { if (line) out.push(line); continue; }
    if (line.replace(/[A-Z]\s*[-+]?(\d+\.?\d*|\.\d+)|\bZ\b|\s/gi, '')) return { text: '', error: `I don't understand "${raw.trim()}"` };
    let mode: number | null = 1, zOnly = false;
    for (const [, letter, num] of line.matchAll(/([A-Z])\s*([-+]?(?:\d+\.?\d*|\.\d+))?/gi)) {
      const c = letter.toUpperCase(), v = Number(num ?? 0), code = c + v;
      if (c === 'G' || c === 'M') {
        mode = null;
        if (code === 'G0' || code === 'G1') mode = 1;
        else if (code === 'G4') mode = 4;
        else if (code === 'G28') { mode = 28; out.push('H'); }
        else if (code === 'G90') return { text: '', error: 'G90: absolute moves are not possible here, because fed wire cannot be taken back. Use G91.' };
        else if (code === 'G20') return { text: '', error: 'G20: inches are not supported. Use millimetres.' };
        else if (!['G21', 'G91', 'M2', 'M17', 'M18', 'M30', 'M84'].includes(code)) return { text: '', error: `${c}${num ?? ''} is not supported. Use G0, G1, G4, G21, G28 or G91.` };
      } else if (c === 'N') continue;
      else if (mode === 28 && c === 'Z') { if (!zOnly) out.pop(); zOnly = true; out.push('R'); }
      else if (mode === 4 && (c === 'P' || c === 'S')) out.push('P' + (c === 'S' ? v * 1000 : v));
      else if (mode === 1 && 'XYZ'.includes(c)) { if (v) out.push((c === 'X' ? 'F' : c === 'Y' ? 'B' : 'Z') + v); }
      else if (!(mode === 1 && c === 'F')) return { text: '', error: `${c}${num ?? ''} doesn't belong in "${raw.trim()}"` };
    }
  }
  return { text: out.join(' '), error: '' };
}
export const toGcode = (cmds: Cmd[]) => ['G21 ; millimetres', 'G91 ; relative moves', ...cmds.map(({ op, v }) =>
  ({ F: `G1 X${v}`, B: `G1 Y${v}`, Z: `G1 Z${v}`, P: `G4 P${v}`, R: 'G28 Z', H: 'G28' })[op])].join('\n');

export const bounds = (pts: Vec[]) => {
  const lo = each([0, 1, 2], i => Math.min(...pts.map(p => p[i]))), hi = each([0, 1, 2], i => Math.max(...pts.map(p => p[i])));
  return { lo, hi, size: sub(hi, lo) };
};

// Points marked curve are joined by a smooth line, which is then cut into equal chords
function smooth(points: Point[], step: number) {
  const P = points.map(vec), curved = (i: number) => points[i].curve, N = P.length;
  const closed = curved(0) && curved(N - 1) && len(sub(P[0], P[N - 1])) < 1e-6 && N > 3;
  const near = (i: number, j: number, k: number) => {                    // neighbour k of the span i-j, or a stand-in past a corner
    if (k >= 0 && k < N && curved(i)) return P[k];
    if (closed && k < 0) return P[N - 2];
    if (closed && k >= N) return P[1];
    return add(P[i], sub(P[i], P[j]));
  };
  const at = (a: Vec, b: Vec, c: Vec, d: Vec, u: number) => {                // centripetal Catmull-Rom: no loops or overshoot
    const t0 = 0, t1 = Math.sqrt(len(sub(b, a))) || 1e-3, t2 = t1 + Math.sqrt(len(sub(c, b))), t3 = t2 + (Math.sqrt(len(sub(d, c))) || 1e-3);
    const t = t1 + (t2 - t1) * u, mix = (p: Vec, q: Vec, s: number, e: number) => each(p, (v, i) => (v * (e - t) + q[i] * (t - s)) / (e - s));
    const A = mix(a, b, t0, t1), B = mix(b, c, t1, t2), C = mix(c, d, t2, t3);
    return mix(mix(A, B, t0, t2), mix(B, C, t1, t3), t1, t2);
  };
  const out = [P[0]];
  let run: Vec[] | null = null;
  const flush = () => {
    if (!run) return;
    const cum = [0];
    for (let i = 1; i < run.length; i++) cum.push(cum[i - 1] + len(sub(run[i], run[i - 1])));
    const L = cum[cum.length - 1], n = Math.max(2, Math.round(L / step));
    for (let k = 1, i = 1; k <= n; k++) {
      const s = L * k / n;
      while (i < run.length - 1 && cum[i] < s) i++;
      const f = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1);
      out.push(add(run[i - 1], sub(run[i], run[i - 1]), f));
    }
    run = null;
  };
  for (let i = 0; i < N - 1; i++) {
    if (!curved(i) && !curved(i + 1)) { flush(); out.push(P[i + 1]); continue; }
    run ??= [P[i]];
    const a = near(i, i + 1, i - 1), d = near(i + 1, i, i + 2);
    for (let k = 1; k <= 40; k++) run.push(at(a, P[i], P[i + 1], d, k / 40));
    if (!curved(i + 1)) flush();
  }
  flush();
  return out;
}

// Drops points that sit within tol of a straight line, so near-straight stretches get no tiny bends
function simplify(P: Vec[], tol: number): Vec[] {
  if (P.length < 3) return P;
  const a = P[0], end = P[P.length - 1], ab = sub(end, a), L2 = dot(ab, ab) || 1;
  let far = 0, at = 0;
  for (let i = 1; i < P.length - 1; i++) {
    const v = sub(P[i], a), u = Math.max(0, Math.min(1, dot(v, ab) / L2)), e = len(add(v, ab, -u));
    if (e > far) { far = e; at = i; }
  }
  return far <= tol ? [a, end] : [...simplify(P.slice(0, at + 1), tol).slice(0, -1), ...simplify(P.slice(at), tol)];
}

// points: [{x, y, z, curve}] in mm. size: longest side in mm, or 0 to keep the size given.
export interface CompileOptions { size?: number; step?: number; cfg?: Config; mirror?: boolean }
export interface Compiled { error?: undefined; program: string; notes: string[]; frame: Frame; target: Vec[] }
export function compile(points: Point[], { size = 0, step = 8, cfg = DEFAULTS, mirror = false }: CompileOptions = {}): Compiled | { error: string } {
  const notes: string[] = [];
  let src = points.filter((p, i) => !i || len(sub(vec(p), vec(points[i - 1]))) > 1e-6);
  if (src.length < 2) return { error: 'The shape needs at least two different points' };
  const k = size ? size / Math.max(...bounds(src.map(vec)).size) : 1;
  src = src.map(p => ({ x: p.x * k, y: p.y * k, z: p.z * k, curve: p.curve }));
  let P = simplify(smooth(src, step), .25);

  // Corners sharper than the head can reach become two gentler bends
  const lim = maxBend(cfg), most = Math.max(lim.pos, lim.neg) - .5;
  let blunted = 0;
  const Q = [P[0]];
  for (let i = 1; i < P.length - 1; i++) {
    const a = sub(P[i], P[i - 1]), b = sub(P[i + 1], P[i]), t = angle(a, b);
    if (t <= most) { Q.push(P[i]); continue; }
    if (t > 165) return { error: 'The wire doubles straight back on itself, which the head cannot bend. Open that corner up or make it a curve.' };
    const h = Math.min(4 / Math.cos(t / 2 / DEG), .4 * len(a), .4 * len(b));
    Q.push(add(P[i], unit(a), -h), add(P[i], unit(b), h)); blunted++;
  }
  if (P.length > 1) Q.push(P[P.length - 1]);
  P = Q;
  if (blunted) notes.push(`${blunted} corner${blunted > 1 ? 's were' : ' was'} too sharp for the head, so each is split into two bends.`);

  // Walk the shape. Aiming from where rounding actually left us stops errors building up.
  const words: string[] = [];
  let p = P[0], d = unit(sub(P[1], P[0])), n: Vec | null = null, z = 0, feed = 0;
  let first: Vec | null = null;
  const flushFeed = () => {
    for (let f = r1(feed); f > 0; f = r1(f - 1000)) words.push('F' + Math.min(f, 1000));
    feed = 0;
  };
  for (let i = 1; i < P.length; i++) {
    let to = sub(P[i], p), L = len(to);
    if (L < .05) continue;
    const t = r1(angle(d, to));
    if (t >= .5) {
      const axis = unit(cross(d, to));
      if (!n) { n = axis; first = axis; }
      const turn = Math.atan2(dot(cross(n, axis), d), dot(n, axis)) * DEG * (mirror ? -1 : 1);
      let best: { cost: number; dz: number; b: number } | null = null;
      for (const [sign, max] of [[1, lim.pos], [-1, lim.neg]]) for (const w of [-540, -360, -180, 0, 180, 360, 540]) {
        if ((sign < 0) !== (Math.abs(w) % 360 === 180) || t > max) continue;
        const dz = r1(turn + w);
        if (Math.abs(z + dz) > Z_LIMIT) continue;
        const cost = Math.abs(dz) + (sign < 0 ? .3 : 0);
        if (!best || cost < best.cost) best = { cost, dz, b: sign * t };
      }
      if (!best) return { error: 'One corner is too sharp for the head with this calibration.' };
      flushFeed();
      if (Math.abs(best.dz) >= .5) { words.push('Z' + best.dz); z = r1(z + best.dz); n = rot(n, d, mirror ? -best.dz : best.dz); }
      words.push('B' + best.b);
      d = unit(rot(d, n, best.b));
      n = unit(add(n, d, -dot(n, d)));
      L = Math.max(0, dot(to, d));
    }
    L = r1(L);
    feed += L; p = add(p, d, L);
  }
  flushFeed();
  if (words.length > MAX_CMDS) return { error: `This needs ${words.length} steps and the bender takes ${MAX_CMDS}. Use longer curve pieces or a simpler shape.` };
  if (!first) first = unit(cross(d, Math.abs(d[2]) < .9 ? [0, 0, 1] : [0, 1, 0]));
  return { program: words.join(' '), notes, frame: { d: unit(sub(P[1], P[0])), n: first }, target: P };
}

// Advice that the firmware does not enforce
export function warnings(r: Program) {
  const out: string[] = [], feeds = r.cmds.filter(c => c.op === 'F');
  if (r.error || !r.bends) return out;
  if (r.cmds[0].op !== 'F' || feeds[0].v < 20) out.push('The first length is under 20 mm, so the pin has little to push on.');
  if (r.cmds[r.cmds.length - 1].op !== 'F' || feeds[feeds.length - 1].v < 20) out.push('The last length is under 20 mm, which leaves little room to cut.');
  if (r.shortest < 5) out.push(`The shortest piece between bends is ${r1(r.shortest)} mm. Pieces that short may bend again at the previous corner.`);
  return out;
}
