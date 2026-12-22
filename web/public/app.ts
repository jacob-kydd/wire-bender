import { parse, compile, fromGcode, toGcode, warnings, bounds, maxBend, vec, DEFAULTS, RANGES } from './bend.ts';
import type { Config, Frame, Op, Point, Program, Vec } from './bend.ts';
import { Sim } from './sim.ts';
import { PRESETS, forMachine } from './presets.ts';
import type { Machine, ViewName } from './machine.ts';

// Elements that are used as more than a plain HTMLElement. Ids come from index.html.
interface Ids {
  link: HTMLSelectElement; speed: HTMLSelectElement;
  code: HTMLTextAreaElement; ask: HTMLTextAreaElement;
  cmd: HTMLInputElement; tweak: HTMLInputElement; size: HTMLInputElement; step: HTMLInputElement;
  rec: HTMLInputElement; mirror: HTMLInputElement; file: HTMLInputElement;
  thumb: HTMLImageElement; ref: HTMLImageElement; view: SVGSVGElement;
  run: HTMLButtonElement; conv: HTMLButtonElement; pause: HTMLButtonElement; make: HTMLButtonElement; again: HTMLButtonElement;
}
interface Shape { name: string; note: string; points: Point[]; size: number; step: number; program?: string }
// The simulator and the real bender take the same commands
interface Bot { run(text: string): Promise<string>; stop(): Promise<string>; status(): Promise<string> }

const $ = <K extends string>(id: K) => document.getElementById(id) as unknown as K extends keyof Ids ? Ids[K] : HTMLElement;
const all = <T extends HTMLElement = HTMLButtonElement>(s: string) => document.querySelectorAll<T>(s);
const why = (e: unknown) => e instanceof Error ? e.message : String(e);
const clicked = (e: Event) => e.target as HTMLElement;
const show = (el: HTMLElement, text?: string | false | null) => { el.hidden = !text; el.textContent = text || ''; };
const store = (k: string, v?: unknown) => { try { v === undefined ? 0 : localStorage.setItem('wb-' + k, JSON.stringify(v)); return JSON.parse(localStorage.getItem('wb-' + k) ?? 'null'); } catch { return v ?? null; } };
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

// server.ts only answers at these addresses. Anywhere else (GitHub Pages) the page is on its own: simulator only.
const hosted = !['localhost', '127.0.0.1'].includes(location.hostname);

// ---------- Machines. Both take the same commands and give the firmware's status text ----------
const call = async (path: string, body?: string) => {
  let r: Response;
  try { r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', body }); }
  catch { throw new Error('The page has lost its server. Is "npm start" still running?'); }
  const text = await r.text();
  if (!r.ok) throw new Error(text);
  return text;
};
const real: Bot = { run: t => call('run', t), stop: () => call('stop', '-'), status: () => call('status') };

const sim = new Sim();

// ---------- State ----------
let bot: Bot = sim, cfg: Config = { ...DEFAULTS }, busy = false, online = false, step = 0, sending = false;
let running: string | null = null;                        // the editor program now on the machine, or null
let shape: Shape | null = store('shape'), frame: Frame | null = store('frame'), photo: string | null = null, making = false;
let yaw = 35, pitch = 28, prog: Program = parse('');
let machine: Machine | null = null, view3d = false;       // the 3D machine, and whether it is showing instead of the shape
const mirror = () => $('mirror').checked;
sim.mirror = mirror;

// ---------- Preview ----------
const SVG = (t: string, a: Record<string, string | number>) => `<${t} ${Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ')}/>`;
function draw() {
  if (view3d) return;
  const W = $('stage').clientWidth, H = $('stage').clientHeight, pts = prog.pts, a = yaw * Math.PI / 180, b = pitch * Math.PI / 180;
  const { lo, hi } = bounds(pts), mid = lo.map((v, i) => (v + hi[i]) / 2);
  const radius = Math.max(10, ...pts.map(p => Math.hypot(...p.map((v, i) => v - mid[i]))));
  const s = Math.min(W * .84, H * .72) / 2 / radius;
  const at = (p: Vec) => {
    const [x, y, z] = p.map((v, i) => v - mid[i]), X = x * Math.cos(a) + z * Math.sin(a), Z = z * Math.cos(a) - x * Math.sin(a);
    return [(W / 2 + X * s).toFixed(1), (H / 2 + 10 - (y * Math.cos(b) - Z * Math.sin(b)) * s).toFixed(1)];
  };
  const q = pts.map(at), line = (l: string[][], color: string, w: number) => l.length > 1 ? SVG('polyline', { points: l.map(e => e.join()).join(' '), fill: 'none', stroke: color, 'stroke-width': w, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }) : '';
  const done = running && step > 1 ? prog.reach[Math.min(step - 1, prog.reach.length) - 1] : running ? 1 : 0;
  // Scale bar: a round number of millimetres
  const bar = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000].filter(v => v * s < W * .3).at(-1) ?? 1;
  // Floor under the shape, drawn to scale so it can be used as a ruler
  let out = '', grid = 0;
  if (pts.length > 1) {
    grid = [5, 10, 20, 50, 100, 200].find(v => v * 5 >= radius) ?? 500;
    const n = Math.ceil(radius * 1.3 / grid), cx = Math.round(mid[0] / grid), cz = Math.round(mid[2] / grid);
    let d = '';
    for (let i = -n; i <= n; i++) {
      d += `M${at([(cx + i) * grid, lo[1], (cz - n) * grid])}L${at([(cx + i) * grid, lo[1], (cz + n) * grid])}`;
      d += `M${at([(cx - n) * grid, lo[1], (cz + i) * grid])}L${at([(cx + n) * grid, lo[1], (cz + i) * grid])}`;
    }
    out += SVG('path', { d, stroke: '#7d8a96', 'stroke-opacity': .3, fill: 'none' });
  }
  const tint = running ? '#75503c' : '#e88f58';
  out += line(q, '#121518', 10);
  if (!running) out += `<g opacity=".18">${line(q, tint, 16)}</g>`;
  out += line(q, tint, 5);
  if (done) out += `<g opacity=".22">${line(q.slice(0, done), '#ffab74', 16)}</g>` + line(q.slice(0, done), '#ffab74', 5);
  if (pts.length > 1) out += SVG('circle', { cx: q[0][0], cy: q[0][1], r: 7, fill: '#fff' });
  out += SVG('path', { d: `M16 ${H - 22}v6h${(bar * s).toFixed(1)}v-6`, stroke: '#e3e6e8', 'stroke-width': 2, fill: 'none' }) + `<text x="16" y="${H - 30}" fill="#e3e6e8" font-size="14">${bar} mm${grid ? `, floor squares ${grid} mm` : ''}</text>`;
  $('view').setAttribute('viewBox', `0 0 ${W} ${H}`);
  $('view').innerHTML = out;
}

const time = (s: number) => s < 60 ? `${Math.round(s)} s` : `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
function refresh() {
  const g = fromGcode($('code').value);
  prog = parse(g.text, { cfg, mirror: mirror(), frame });
  if (g.error) prog.error = g.error;
  const size = bounds(prog.pts).size.map(v => Math.round(v)), bad = prog.error && prog.error !== 'Nothing to run';
  $('stats').innerHTML = prog.pts.length > 1
    ? `<strong>${Math.round(prog.wire)} mm of wire</strong>${prog.bends} bend${prog.bends === 1 ? '' : 's'}, about ${time(prog.secs)}<br>${size.join(' × ')} mm` : '<strong>No wire yet</strong>';
  $('msg').className = 'gap ' + (bad ? 'err' : 'fine');
  $('msg').textContent = bad ? prog.error : warnings(prog).join(' ');
  store('code', $('code').value);
  buttons(); draw();
}
const isG = () => /(^|\s)G\d/i.test($('code').value);
function setProgram(text: string, f: Frame | null = null, view?: [turn: number, tilt: number]) {
  if (running) return;
  $('code').value = text; frame = f; store('frame', f);
  if (view) [yaw, pitch] = view;
  refresh();
}
function buttons() {
  const free = online && !busy && !sending;
  $('run').textContent = bot === sim ? 'Run in the simulator' : 'Run on the bender';
  $('run').disabled = !free || !!prog.error;
  $('conv').disabled = !!running || !!prog.error; $('conv').textContent = isG() ? 'Show as F/B/Z' : 'Show as G-code';
  $('pause').disabled = !sim.busy; ($('pause').firstChild as Text).data = sim.paused ? 'Resume' : 'Pause';
  for (const b of all('[data-jog],[data-send],.set button')) b.disabled = !free;
  $('code').readOnly = !!running;
  for (const id of ['make', 'again'] as const) $(id).disabled = making || !!running;
  for (const b of all('#presets button,#hand')) b.disabled = !!running;
  $('size').disabled = $('step').disabled = !!running;
}

// ---------- Talking to the machine ----------
const say: Record<Op, (v: number) => string> = { F: v => `feeding ${v} mm`, B: v => `bending ${v}°`, Z: v => `turning the head ${v}°`, R: () => 'returning the head to zero', P: v => `waiting ${v} ms`, H: () => 'homing' };
let link = 0;                              // changes with the machine, so late replies are ignored
async function poll() {
  const mine = link;
  try {
    const text = await bot.status();
    if (mine !== link) return;
    const [head, rest = ''] = text.split('\n'), m = /\((\d+)\/(\d+)\)\s*$/.exec(head);
    const was = JSON.stringify(cfg);
    online = true; busy = !!m; step = m ? +m[1] : 0;
    for (const [, k, v] of rest.matchAll(/(\w+)=(-?[\d.]+)/g)) if (k in cfg) cfg[k as keyof Config] = +v;
    $('state').textContent = head.replace(/\s*\(\d+\/\d+\)\s*$/, '') + (m && +m[1] ? `, step ${m[1]} of ${m[2]}` : '');
    if (!busy && running && !sending) running = null;
    if (was !== JSON.stringify(cfg)) { settings(); recompile(); refresh(); }
  } catch (e) {
    if (mine !== link) return;
    online = false; busy = false;
    $('state').textContent = why(e);
  }
  $('state').dataset.s = !online ? 'off' : busy ? 'busy' : /^(Done|Running)/.test($('state').textContent ?? '') ? 'ready' : 'idle';
  const c = running && step ? prog.cmds[step - 1] : null;
  $('now').textContent = c && !view3d ? `${c.w}: ${say[c.op](c.v)}` : '';
  show($('phase'), bot === sim && view3d && sim.phase ? (c ? c.w + ': ' : '') + sim.phase : '');
  const hit = bot === sim ? sim.hit : null;
  show($('hit'), hit ? `At step ${hit.step} the wire runs into ${hit.part} in this model. The real machine's clearance may differ.` : '');
  buttons(); draw();
}
(async () => { for (;;) { await poll(); await sleep(bot === sim ? 120 : 700); } })();

async function send(text: string, fromEditor = false) {
  if (busy || sending) { print('busy: wait for the machine to finish, or type stop', 1); return false; }
  print('$ ' + text);
  sending = true; buttons(); show($('alarm'), '');
  if (fromEditor) { running = text; if (bot === sim) sim.cut(); }
  try { await bot.run(text); print('ok'); await poll(); return true; }
  catch (e) { running = null; print(why(e), 1); show($('alarm'), `Not sent: ${why(e)}`); return false; }
  finally { sending = false; buttons(); }
}
async function stop() {
  release();                               // a held key must not start the next move
  show($('alarm'), ''); print('$ stop');
  try { await bot.stop(); }
  catch (e) { show($('alarm'), `STOP did not reach the bender. Use the emergency stop button on the machine. (${why(e)})`); }
}
$('stop').onclick = stop;
addEventListener('keydown', e => { if (e.key === 'Escape' && !e.repeat) stop(); });
$('run').onclick = () => send(prog.cmds.map(c => c.w).join(' '), true);
$('conv').onclick = () => { $('code').value = isG() ? prog.cmds.map(c => c.w).join(' ') : toGcode(prog.cmds); refresh(); };
$('copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('code').value); $('copy').textContent = 'Copied'; setTimeout(() => $('copy').textContent = 'Copy', 1500); }
  catch { $('code').select(); }
};
$('link').onchange = () => {
  if (busy) { $('link').value = bot === sim ? 'sim' : 'real'; show($('alarm'), 'Stop the machine before switching.'); return; }
  bot = $('link').value === 'sim' ? sim : real;
  link++; online = busy = false; running = null; $('state').textContent = 'Connecting'; $('state').dataset.s = 'idle';
  store('link', $('link').value); show($('alarm'), ''); settings(); buttons(); pickView(); poll();
};

// ---------- Manual ----------
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
for (const c of all<HTMLElement>('[data-for]')) {
  c.innerHTML = c.dataset.v!.split(' ').map(v => `<button>${v}</button>`).join('');
  c.onclick = e => { if (clicked(e).tagName === 'BUTTON') field(c.dataset.for!).value = clicked(e).textContent ?? ''; };
}
const sent: string[] = [];
async function manual(text: string) {
  const g = fromGcode(text), word = g.text;
  if (g.error || !word) { print('$ ' + text); print(g.error || 'nothing to do', 1); return false; }
  if (!await send(word)) return false;
  sent.push(word); $('log').textContent = 'Sent: ' + sent.slice(-30).join(' ');
  if ($('rec').checked && word !== 'H') setProgram(($('code').value.trim() + ' ' + word).trim());
  return true;
}
for (const b of all('[data-jog]')) b.onclick = () => { jog(b); };
function jog(b: HTMLElement) {
  const [op, minus] = b.dataset.jog!, input = field('j' + op.toLowerCase()), v = Math.abs(Number(input.value));
  if (!v) { input.focus(); return false; }
  return manual(op + (minus ? -v : v));
}
for (const b of all('[data-send]')) b.onclick = () => manual(b.dataset.send!);
$('rec').onchange = () => { if ($('rec').checked) setProgram('', null, [35, 28]); };

// ---------- Keyboard and PS5 controller, for the Manual tab ----------
// act: [key, key label, controller button number, controller label]. Numbers are the browser's standard layout.
type Bind = [key: string, keyLabel: string, button: number, buttonLabel: string];
const BINDS = {
  feed: ['w', 'W', 12, '↑'], 'bend-': ['a', 'A', 14, '←'], 'bend+': ['d', 'D', 15, '→'],
  'turn-': ['q', 'Q', 4, 'L1'], 'turn+': ['e', 'E', 5, 'R1'], zero: ['r', 'R', 2, '□'], home: ['h', 'H', 3, '△'],
  step: ['s', 'S', 0, '✕'], pause: ['p', 'P', 9, 'Options'], stop: [' ', 'Space', 1, '○'],
} satisfies Record<string, Bind>;
type Act = keyof typeof BINDS;
const ACTS = Object.keys(BINDS) as Act[];
const actFor = (e: KeyboardEvent) => pad ? undefined : ACTS.find(k => BINDS[k][0] === e.key.toLowerCase());
const STEPS: [name: string, feed: number, bend: number, turn: number][] = [['fine', 1, 5, 5], ['normal', 10, 45, 15], ['coarse', 40, 90, 90]];
let pad = store('pad') === true, held: Act | null = null, stepSize = 1, padWas: boolean[] | null = null, padId: string | undefined;
for (const b of all('[data-act]')) b.append(document.createElement('kbd'));
const btn = (act: Act) => document.querySelector<HTMLButtonElement>(`[data-act="${act}"]`)!;
const onManual = () => !$('p-manual').hidden;

function labels() {
  $('binds').classList.toggle('pad', pad); $('mode').setAttribute('aria-checked', String(pad));
  for (const act of ACTS) {
    const b = BINDS[act], k = btn(act).querySelector('kbd')!;
    k.textContent = act === 'stop' && !pad && !onManual() ? 'Esc' : b[pad ? 3 : 1];
    k.hidden = act !== 'stop' && !onManual(); k.className = pad ? 'pad' : '';
  }
  $('bindnote').textContent = pad ? 'Arrows are the D-pad. Hold ↑ to keep feeding. Right stick turns the 3D view.' : 'Hold W to keep feeding.';
  $('padmsg').hidden = !pad;
}
function light(act: Act, on: boolean) { btn(act).classList.toggle('hit', on); }
const release = () => { held = null; for (const b of all('.hit')) b.classList.remove('hit'); };

// One press is one move. Only feeding repeats while held, because repeating a bend would fold the wire on one spot.
async function press(act: Act) {
  if (act === 'stop') { release(); return stop(); }
  if (!onManual()) return;
  light(act, true);
  if (act === 'step') {
    stepSize = (stepSize + 1) % STEPS.length;
    const [name, ...v] = STEPS[stepSize];
    ['jf', 'jb', 'jz'].forEach((id, i) => { field(id).value = String(v[i]); });
    $('stepper').firstElementChild!.textContent = 'Step size: ' + name;
  } else if (btn(act).disabled) return;
  else if (act === 'pause') $('pause').click();
  else if (act === 'feed') {
    held = act;
    while (held === act && onManual()) {
      if (!btn(act).disabled && !await jog(btn(act))) { held = null; break; }
      await sleep(30);
    }
  } else if (btn(act).dataset.jog) jog(btn(act));
  else manual(btn(act).dataset.send!);
}
function lift(act: Act) { light(act, false); if (held === act) held = null; }

// The target can be the document, which has no matches()
const on = (e: Event, s: string) => e.target instanceof Element && e.target.matches(s);
const typing = (e: Event) => on(e, 'textarea,#cmd,#tweak');
addEventListener('keydown', e => {
  if (e.ctrlKey || e.altKey || e.metaKey || !onManual() || typing(e)) return;
  // Space always stops here, even when a button has focus. Enter still presses buttons.
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) press('stop'); return; }
  if (on(e, 'input[type=number]')) { if (e.key === 'Enter') clicked(e).blur(); return; }
  if (e.target === $('rec') && e.key === 'Enter') return $('rec').click();
  const act = actFor(e);
  if (act) { e.preventDefault(); if (!e.repeat) press(act); }
});
addEventListener('keyup', e => {
  if (e.key === ' ' && onManual() && !typing(e)) e.preventDefault();
  const act = actFor(e);
  if (act) lift(act);
});
addEventListener('blur', release);
document.addEventListener('visibilitychange', release);

$('stepper').onclick = () => { press('step'); lift('step'); };
$('mode').onclick = () => { release(); pad = !pad; store('pad', pad); padWas = null; padId = undefined; labels(); if (pad) requestAnimationFrame(readPad); };
function readPad() {
  if (!pad) return;
  requestAnimationFrame(readPad);
  const g = [...navigator.getGamepads()].find(p => p?.connected) ?? null, usable = g?.mapping === 'standard';
  const id = g ? g.id + usable : '';
  if (id !== padId) {
    padId = id; padWas = null; release();
    $('padmsg').className = g && !usable ? 'err' : 'fine';
    $('padmsg').textContent = !g ? 'No controller found yet. Connect it by USB or Bluetooth, then press any button.'
      : usable ? 'Controller connected. Keep this page in front: the browser stops reading the controller when it is hidden.'
      : 'This browser does not know this controller\'s button layout, so it is switched off. Try Chrome or Edge.';
  }
  if (!g || !usable) return;
  const now = g.buttons.map(b => b.pressed);
  // The first reading only notes what is already down, so the press that wakes the controller moves nothing
  if (padWas) for (const act of ACTS) {
    const n = BINDS[act][2];
    if (now[n] && !padWas[n] && (act === 'stop' || document.hasFocus())) press(act);
    if (!now[n] && padWas[n]) lift(act);
  }
  padWas = now;
  const [x, y] = [g.axes[2] ?? 0, g.axes[3] ?? 0].map(v => Math.abs(v) < .15 ? 0 : v);
  if ((x || y) && view3d) machine?.spin(x * .04, y * .03);
}

// ---------- Setup ----------
const NAMES: Record<keyof Config, [name: string, help: string]> = {
  feed: ['Feed', 'Steps per mm'], gain: ['Bend gain', 'Raise if bends come out too small'], offset: ['Bend offset', 'Degrees added to every bend'],
  zgain: ['Rotation gain', 'Raise if 3D shapes look twisted'], gap: ['Pin gap', 'Degrees from one side of the wire to the other'], home: ['Home angle', 'Degrees from the switch to rest'],
  pinup: ['Pin up', 'Servo angle'], pindown: ['Pin down', 'Servo angle'],
};
function settings() {
  $('setnote').textContent = bot === sim ? 'These are the simulator\'s own settings. The real bender keeps its own.' : 'Saved in the bender, and kept when it is switched off.';
  const m = maxBend(cfg), lim = [m.pos, m.neg].map(v => Math.floor(v));
  $('blim').textContent = `Limits with these settings: +${lim[0]}° and −${lim[1]}°.`;
  if ($('sets').contains(document.activeElement)) return;
  $('sets').innerHTML = (Object.keys(NAMES) as (keyof Config)[]).map(k => { const [n, d] = NAMES[k]; return `<div class="set"><label for="s-${k}">${n}<small>${d}</small></label><input id="s-${k}" type="number" step="any" min="${RANGES[k][0]}" max="${RANGES[k][1]}" value="${+cfg[k].toFixed(3)}"><button data-k="${k}" aria-label="Save ${n}">Save</button></div>`; }).join('');
}
$('sets').onclick = async e => {
  const b = clicked(e), k = b.dataset.k, v = k && field('s-' + k).value;
  if (!v) return;
  if (await send(`SET ${k} ${v}`)) { b.textContent = 'Saved'; setTimeout(() => { b.textContent = 'Save'; }, 1500); }
};
$('mirror').checked = !!store('mirror');
$('mirror').onchange = () => { store('mirror', mirror()); recompile(); refresh(); };
$('hand').onclick = () => { closeShape(); setProgram('F30 B90 F30 Z90 B90 F30', null, [35, 28]); };

// ---------- Shapes ----------
$('presets').innerHTML = Object.keys(PRESETS).map(k => `<button>${k}</button>`).join('');
$('presets').onclick = e => {
  const p = PRESETS[clicked(e).textContent ?? ''];
  if (p) { closeShape(); setProgram(forMachine(p.program, mirror()), p.frame, [...p.view]); }
};
function closeShape() { $('rec').checked = false; shape = null; store('shape', null); $('result').hidden = true; $('ref').hidden = true; }

function showShape() {
  $('result').hidden = !shape;
  if (!shape) return;
  $('rname').textContent = shape.name; $('rnote').textContent = shape.note;
  $('size').value = String(shape.size); $('step').value = String(shape.step);
}
// Turns the saved shape back into a program after a size, curve or calibration change.
// Skipped once the program has been edited by hand, so edits are never lost.
function recompile(force = false) {
  if (!shape || running || (!force && $('code').value !== shape.program)) return;
  const c = compile(shape.points, { size: shape.size, step: shape.step, cfg, mirror: mirror() });
  $('rfix').className = c.error ? 'err' : 'fine'; $('rfix').textContent = c.error !== undefined ? c.error : c.notes.join(' ');
  if (c.error !== undefined) return;
  shape.program = c.program; store('shape', shape);
  setProgram(c.program, c.frame);
}
for (const id of ['size', 'step'] as const) $(id).onchange = () => {
  if (!shape) return;
  const el = $(id), v = Math.min(+el.max, Math.max(+el.min, Number(el.value) || shape[id]));
  shape[id] = v; el.value = String(v); recompile(true);
};

async function ask(body: { text: string; image: string | null; previous?: Pick<Shape, 'name' | 'note' | 'points'> }) {
  if (making) return false;
  making = true; buttons(); show($('askerr'), '');
  const t0 = Date.now(), tick = () => show($('wait'), `Claude is drawing the wire path, ${Math.round((Date.now() - t0) / 1000)} s`);
  tick(); const timer = setInterval(tick, 1000);
  try {
    const s: Pick<Shape, 'name' | 'note' | 'points'> = JSON.parse(await call('shape', JSON.stringify(body)));
    const { size } = bounds(s.points.map(vec)), longest = Math.max(...size);
    shape = { ...s, size: Math.round(longest * 10) / 10, step: +$('step').value || 8 };
    $('rec').checked = false;
    showShape();
    const flat = size[2] < longest * .15;
    [yaw, pitch] = flat ? [0, 0] : [35, 28];
    recompile(true);
    $('ref').hidden = !photo; if (photo) $('ref').src = photo;
    draw();
    return true;
  } catch (e) { show($('askerr'), why(e)); return false; }
  finally { clearInterval(timer); show($('wait'), ''); making = false; buttons(); }
}
$('make').onclick = () => {
  const text = $('ask').value.trim();
  if (!text && !photo) { show($('askerr'), 'Describe a shape or add a photo first.'); return $('ask').focus(); }
  ask({ text, image: photo });
};
$('again').onclick = async () => {
  const text = $('tweak').value.trim();
  if (!text || !shape) return $('tweak').focus();
  // Send the shape at the size now on screen, so a change in millimetres means what it says
  const { size } = bounds(shape.points.map(vec)), k = shape.size / Math.max(...size), mm = (v: number) => Math.round(v * k * 100) / 100;
  const previous = { name: shape.name, note: shape.note, points: shape.points.map(p => ({ x: mm(p.x), y: mm(p.y), z: mm(p.z), curve: p.curve })) };
  if (await ask({ text, image: photo, previous })) $('tweak').value = '';
};
$('tweak').onkeydown = e => { if (e.key === 'Enter') $('again').click(); };

async function takePhoto(f?: File) {
  if (hosted || !f?.type.startsWith('image/')) return;
  try {
    const img = await createImageBitmap(f), k = Math.min(1, 1500 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const g = c.getContext('2d')!; g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
    photo = c.toDataURL('image/jpeg', .88);
    $('thumb').src = photo; $('thumb').hidden = $('unpick').hidden = false; $('pick').textContent = 'Change photo'; show($('askerr'), '');
  } catch { show($('askerr'), 'That photo could not be opened. Use a JPEG or PNG.'); }
}
$('pick').onclick = () => $('file').click();
$('file').onchange = () => { takePhoto($('file').files?.[0]); $('file').value = ''; };
$('unpick').onclick = () => { photo = null; $('thumb').hidden = $('unpick').hidden = $('ref').hidden = true; $('pick').textContent = 'Add a photo'; };
addEventListener('paste', e => { const f = e.clipboardData?.files[0]; if (f) { e.preventDefault(); tab('shape'); takePhoto(f); } });
addEventListener('dragover', e => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('over'); const f = e.dataTransfer?.files[0]; if (f) { tab('shape'); takePhoto(f); } });

// ---------- Tabs and view ----------
const TABS = ['shape', 'manual', 'setup'];
function tab(name: string, focus = false) {
  for (const t of TABS) { const on = t === name; $('t-' + t).setAttribute('aria-selected', String(on)); $('t-' + t).tabIndex = on ? 0 : -1; $('p-' + t).hidden = !on; }
  release(); labels();
  if (focus) $('t-' + name).focus();
  store('tab', name);
}
for (const t of TABS) {
  $('t-' + t).onclick = () => tab(t);
  $('t-' + t).onkeydown = e => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? 2 : 0; if (d) tab(TABS[(TABS.indexOf(t) + d) % 3], true); };
}
let grab: [x: number, y: number, yaw: number, pitch: number] | null = null;
$('view').onpointerdown = e => { grab = [e.clientX, e.clientY, yaw, pitch]; $('view').setPointerCapture(e.pointerId); };
$('view').onpointermove = e => { if (grab) { yaw = grab[2] + (e.clientX - grab[0]) * .5; pitch = Math.max(-90, Math.min(90, grab[3] + (e.clientY - grab[1]) * .5)); draw(); } };
$('view').onpointerup = $('view').onpointercancel = () => { grab = null; };
$('views').onclick = e => {
  const { v, cam } = clicked(e).dataset;
  if (!cam) return;
  if (view3d) machine?.view(cam as ViewName); else if (v) { [yaw, pitch] = v.split(',').map(Number); draw(); }
};

// ---------- Machine or shape in the big window ----------
const names = (): boolean => store('names') ?? innerWidth > 1100;
async function pickView() {
  const want = bot === sim && store('view') !== 'shape';
  if (want && !machine) {
    try { machine = (await import('./machine.ts')).createMachine($('stage'), sim); }
    catch (e) { console.error(e); store('view', 'shape'); print('The 3D machine could not start in this browser. Showing the shape instead.', 1); }
  }
  view3d = !!machine && bot === sim && store('view') !== 'shape';
  machine?.show(view3d);
  $('view').style.display = view3d ? 'none' : '';
  $('v-machine').hidden = $('simbar').hidden = bot !== sim;
  $('v-machine').setAttribute('aria-pressed', String(view3d)); $('v-shape').setAttribute('aria-pressed', String(!view3d)); $('v-names').setAttribute('aria-pressed', String(names()));
  $('c-head').hidden = $('v-names').hidden = !view3d;
  machine?.label(view3d && names());
  draw();
}
$('v-machine').onclick = () => { store('view', 'machine'); pickView(); };
$('v-shape').onclick = () => { store('view', 'shape'); pickView(); };
$('v-names').onclick = () => { store('names', !names()); pickView(); };
$('pause').onclick = () => { if (sim.busy) sim.paused = !sim.paused; buttons(); };
$('speed').onchange = () => { sim.rate = +$('speed').value; store('speed', $('speed').value); };
$('cut').onclick = () => { if (sim.busy) print('busy: stop the machine before cutting', 1); else { print('$ cut'); sim.cut(); } };

// ---------- Command line ----------
const past: string[] = []; let at = 0;
function print(text: string, bad?: 1) {
  const l = document.createElement('div'); l.textContent = text; if (bad) l.className = 'err';
  $('out').append(l); while ($('out').childElementCount > 200) $('out').firstChild!.remove();
  $('out').scrollTop = $('out').scrollHeight;
}
const HELP = `G1 X40    feed 40 mm (G-code works too: X feeds, Y bends, Z rotates)
F40       feed 40 mm
B90 B-90  bend 90 degrees either way
Z90 Z-90  rotate the head
R         head back to zero
H         home       P500  pause 500 ms
SET gain 1.1   change a setting
run       run the program box
stop      stop now (Esc works too)
pause     pause or resume (simulator)
cut       cut the wire (simulator)
status    position and settings
clear     clear this window`;
const WORDS: Record<string, () => unknown> = {
  pause: () => bot === sim && sim.busy ? $('pause').click() : print('nothing to pause', 1),
  help: () => print(HELP), clear: () => $('out').replaceChildren(), stop, cut: () => bot === sim ? $('cut').click() : print('cut only works in the simulator', 1),
  run: () => $('run').disabled ? print(prog.error || 'busy or not connected', 1) : $('run').click(),
  status: async () => {
    try { print((await bot.status()).trim()); } catch (e) { print(why(e), 1); }
    if (bot === sim) print(`head ${sim.pos.head.toFixed(1)}  z ${sim.pos.z.toFixed(1)}  fed ${sim.pos.feed.toFixed(1)} mm  pin ${sim.pos.pin > .5 ? 'up' : 'down'}`);
  },
};
$('cmd').onkeydown = e => {
  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); at = Math.max(0, Math.min(past.length, at + (e.key === 'ArrowUp' ? -1 : 1))); $('cmd').value = past[at] ?? ''; }
  if (e.key !== 'Enter') return;
  const text = $('cmd').value.trim(), word = text.toLowerCase();
  if (!text) return;
  past.push(text); at = past.length; $('cmd').value = '';
  if (Object.hasOwn(WORDS, word)) { if (!['run', 'stop', 'cut', 'clear'].includes(word)) print('$ ' + text); WORDS[word](); }
  else if (/^set\b/i.test(text)) send(text); else manual(text);
};
$('code').oninput = refresh;

$('code').value = store('code') ?? PRESETS.Heart.program;
$('hosted').hidden = !hosted; $('claude').hidden = $('link').hidden = hosted;
if (!hosted && store('link') === 'real') { $('link').value = 'real'; bot = real; link++; }
tab(TABS.includes(store('tab')) ? store('tab') : 'shape');
if ([...$('speed').options].some(o => o.value === store('speed'))) $('speed').value = store('speed');
sim.rate = +$('speed').value;
settings(); showShape(); refresh(); pickView(); labels(); if (pad) readPad();
print('Wire bender ready. Type help for commands.');
new ResizeObserver(draw).observe($('stage'));
