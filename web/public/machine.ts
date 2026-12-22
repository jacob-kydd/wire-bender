// The 3D machine. Reads positions from the simulator and draws them; it never moves anything itself.
// Gear sizes and centre distances are the build guide's. Everything else is laid out to look right, not to be built from.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { each } from './bend.ts';
import type { Vec } from './bend.ts';
import { HEAD_PARTS, FIXED_PARTS, GEAR } from './sim.ts';
import type { Sim } from './sim.ts';

const RAD = Math.PI / 180, PIN_R = 12.5, PIN_AT = 21.5;
type Axis = 'x' | 'y' | 'z';
export type ViewName = '3d' | 'front' | 'top' | 'head';
export type Machine = ReturnType<typeof createMachine>;
const VIEWS: Record<ViewName, [camera: Vec, target: Vec]> = { '3d': [[190, 190, 330], [-130, -30, 0]], front: [[-270, 0, 800], [-270, -45, 0]], top: [[-200, 680, 1], [-200, 0, 0]], head: [[105, 105, 135], [-8, -8, 0]] };

export function createMachine(stage: HTMLElement, sim: Sim) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  const canvas = renderer.domElement;
  canvas.id = 'machine'; canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '3D model of the wire bender. Drag to turn it, scroll to zoom.');
  stage.prepend(canvas);

  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 1, 5, 5000), orbit = new OrbitControls(camera, canvas);
  orbit.maxPolarAngle = Math.PI * .95; orbit.minDistance = 60; orbit.maxDistance = 1800;
  renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  // Soft studio reflections, plus one lamp that casts the shadows
  const studio = new THREE.PMREMGenerator(renderer); scene.environment = studio.fromScene(new RoomEnvironment(), .04).texture; scene.environmentIntensity = .55; studio.dispose();
  const key = new THREE.DirectionalLight(0xfff4e6, 2.6); key.position.set(40, 520, 330); key.target.position.set(-280, -60, 0); scene.add(key, key.target);
  key.castShadow = true; key.shadow.mapSize.set(2048, 2048); key.shadow.bias = -.0006; key.shadow.normalBias = .6; key.shadow.radius = 4;
  Object.assign(key.shadow.camera, { left: -470, right: 470, top: 330, bottom: -330, near: 100, far: 1200 });

  const mat = (color: number, metalness = .1, roughness = .55, more?: THREE.MeshStandardMaterialParameters) => new THREE.MeshStandardMaterial({ color, metalness, roughness, ...more });
  const M = {
    frame: mat(0x24272b, .75, .42), ply: mat(0xa67f52, 0, .75), black: mat(0x17191c, .35, .5), steel: mat(0xc4c9ce, .95, .3), copper: mat(0xb87045, .95, .35), tube: mat(0xc77b4c, .7, .3, { transparent: true, opacity: .45, depthWrite: false }),
    print: mat(0x949ba1, 0, .6), pinion: mat(0x3d7f9c, 0, .6), servo: mat(0x202327, .1, .5), white: mat(0xe6e6e1, 0, .5), pcb: mat(0x14573d, .1, .5), mark: mat(0x0a0b0c, .2, .7),
    wire: mat(0xe8834a, .8, .28, { emissive: 0x9a4312, emissiveIntensity: .35 }), stock: mat(0xe8834a, .8, .28, { emissive: 0x9a4312, emissiveIntensity: .35 }), pin: mat(0xdfe4e8, 1, .18),
  };
  const put = <M extends THREE.Material>(parent: THREE.Object3D, geo: THREE.BufferGeometry, m: M, x = 0, y = 0, z = 0) => { const o = new THREE.Mesh(geo, m); o.position.set(x, y, z); o.castShadow = o.receiveShadow = true; parent.add(o); return o; };
  const block = (size: Vec) => new RoundedBoxGeometry(...size, 2, Math.min(1.4, Math.min(...size) * .2));
  const box = (parent: THREE.Object3D, m: THREE.Material, lo: Vec, hi: Vec) => put(parent, block(each(hi, (v, i) => v - lo[i])), m, ...each(hi, (v, i) => (v + lo[i]) / 2));
  // Cylinder of radius r along an axis, centred at x, y, z
  const rod = (parent: THREE.Object3D, m: THREE.Material, axis: Axis, r: number, l: number, x: number, y: number, z: number, seg = 28) => { const o = put(parent, new THREE.CylinderGeometry(r, r, l, seg), m, x, y, z); if (axis === 'x') o.rotation.z = Math.PI / 2; if (axis === 'z') o.rotation.x = Math.PI / 2; return o; };
  const group = (parent: THREE.Object3D) => { const g = new THREE.Group(); parent.add(g); return g; };
  const motor = (parent: THREE.Object3D, axis: Axis, l: number, x: number, y: number, z: number) => {
    const cap: Vec = axis === 'y' ? [42, 7, 42] : axis === 'x' ? [7, 42, 42] : [42, 42, 7], mid: Vec = axis === 'y' ? [41, l - 14, 41] : axis === 'x' ? [l - 14, 41, 41] : [41, 41, l - 14];
    const at = (d: number) => each([x, y, z], (v, i) => v + ('xyz'[i] === axis ? d : 0));
    put(parent, block(mid), M.black, ...at(0));
    for (const d of [-1, 1]) put(parent, block(cap), M.steel, ...at(d * (l - 7) / 2));
    // Raised ring and four screws on the shaft side, as on a NEMA 17
    rod(parent, M.steel, axis, 11, 2, ...at(l / 2 + 1));
    for (const u of [-15.5, 15.5]) for (const w of [-15.5, 15.5]) { const p = at(l / 2 + .8), [i, j] = axis === 'x' ? [1, 2] : axis === 'y' ? [0, 2] : [0, 1]; p[i] += u; p[j] += w; rod(parent, M.black, axis, 2.7, 1.6, ...p, 12); }
  };
  // Spur gear in the xy plane, tooth 0 pointing along +x, thickness along z
  const gear = (module: number, teeth: number, thick: number, bore: number) => {
    const s = new THREE.Shape(), r = module * teeth / 2, step = 2 * Math.PI / teeth;
    for (let i = 0; i < teeth; i++) for (const [a, d] of [[-.31, -1.2], [-.13, .95], [.13, .95], [.31, -1.2]]) {
      const q = r + d * module, t = (i + a) * step;
      s[i || a !== -.31 ? 'lineTo' : 'moveTo'](q * Math.cos(t), q * Math.sin(t));
    }
    s.closePath(); s.holes.push(new THREE.Path().absarc(0, 0, bore, 0, 2 * Math.PI, true));
    return new THREE.ExtrudeGeometry(s, { depth: thick - .8, bevelThickness: .4, bevelSize: .4, bevelOffset: -.4, bevelSegments: 1, curveSegments: 24 }).translate(0, 0, .4);
  };
  // Angle of an 18-tooth pinion that keeps it meshed with a 30-tooth gear at angle a; dir points from gear to pinion
  const mesh = (dir: number, a: number) => (dir + 180 - 10 + 20 * (dir - a) / 12) * RAD;

  // ---- Frame, bench and electronics
  const bench = FIXED_PARTS[0], base = FIXED_PARTS[1];
  box(scene, M.ply, bench[1], bench[2]);
  for (const z of [-70, 70]) {
    box(scene, M.frame, [base[1][0], base[1][1], z - 20], [base[2][0], base[2][1], z + 20]);
    for (const y of [-160, -140]) box(scene, M.mark, [base[1][0] - .5, y - 3, z - 20.5], [base[2][0] + .5, y + 3, z + 20.5]);
    for (const x of [-560, -150]) box(scene, M.frame, [x - 20, -130, z - 10], [x + 20, -70, z + 10]);
  }
  for (const x of [-620, -120]) box(scene, M.frame, [x - 20, -170, -50], [x + 20, -130, 50]);
  box(scene, M.steel, [-520, -130, -50], [-310, -80, 50]);
  for (let i = 0; i < 9; i++) box(scene, M.mark, [-500 + i * 20, -115, 50], [-490 + i * 20, -95, 50.6]);
  box(scene, M.pcb, [-280, -128, -30], [-190, -125, 45]);
  for (const x of [-268, -243, -218]) { box(scene, M.mark, [x, -125, -20], [x + 16, -118, 0]); box(scene, M.steel, [x + 2, -118, -18], [x + 14, -110, -2]); }
  box(scene, M.black, [-262, -125, 12], [-212, -121, 38]); box(scene, M.steel, [-246, -121, 17], [-228, -118, 33]);
  const led = put(scene, new THREE.BoxGeometry(5, 4, 5), new THREE.MeshBasicMaterial({ color: 0x2ee6ff }), -218, -119, 25);

  // ---- Wire stock, straightener and feeder
  rod(scene, M.stock, 'x', 1.1, 660, -330, 0, 0, 10);
  const rollers: [part: THREE.Object3D, radius: number, side: number][] = [];
  box(scene, M.ply, [-580, -58, -20], [-440, 32, -12]);
  for (const [x, up] of [[-566, 1], [-538, -1], [-510, 1], [-482, -1], [-454, 1]]) {
    const g = group(scene); g.position.set(x, up * 12.6, 0); rollers.push([g, 11.5, up]);
    rod(g, M.print, 'z', 14, 3, 0, 0, -4.5); rod(g, M.print, 'z', 14, 3, 0, 0, 4.5); rod(g, M.print, 'z', 11.5, 6, 0, 0, 0); rod(g, M.steel, 'z', 5, 16, 0, 0, 0, 6); rod(g, M.white, 'z', 1.6, .6, 8.5, 0, 6.1);
  }
  box(scene, M.ply, [-408, -58, -22], [-352, 27, -14]); motor(scene, 'z', 34, -380, -6.6, -39);
  const hob = group(scene); hob.position.set(-380, -6.6, 0); rod(hob, M.steel, 'z', 2.5, 24, 0, 0, 0);
  const teeth = put(hob, gear(.5, 22, 9, 2.4), M.copper, 0, 0, -4.5); teeth.userData.keep = 1; rollers.push([hob, 5.5, -1]);
  const idler = group(scene); idler.position.set(-380, 9.1, 0); rod(idler, M.steel, 'z', 8, 5, 0, 0, 0); rod(idler, M.mark, 'z', 1.4, .6, 5, 0, 2.6); rollers.push([idler, 8, 1]);
  box(scene, M.black, [-412, 18, -10], [-366, 25, 8]); rod(scene, M.black, 'z', 3, 18, -380, 9.1, -4); box(scene, M.black, [-384, 9, 4], [-376, 24, 8]);
  rod(scene, M.steel, 'y', 4, 16, -406, 10, -2, 12);
  for (const [x, l] of [[-424, 28], [-334, 66]]) rod(scene, M.white, 'x', 2.4, l, x, 0, 0, 14);

  // ---- Bearings, and the motor that turns the head
  for (const x of [-270, -130]) {
    box(scene, M.print, [x - 8.5, -58, -26], [x + 8.5, 0, 26]);
    const ring = new THREE.Shape().absarc(0, 0, 26, 0, 2 * Math.PI); ring.holes.push(new THREE.Path().absarc(0, 0, 17.5, 0, 2 * Math.PI, true));
    put(scene, new THREE.ExtrudeGeometry(ring, { depth: 17, bevelEnabled: false, curveSegments: 40 }), M.print, x - 8.5, 0, 0).rotation.y = Math.PI / 2;
    rod(scene, M.steel, 'x', 17.4, 11, x + 3.5, 0, 0);
  }
  const about = (parent: THREE.Object3D, axis: Axis, x: number, y: number, z: number) => { const o = group(parent); o.position.set(x, y, z); if (axis === 'x') o.rotation.y = Math.PI / 2; else o.rotation.x = -Math.PI / 2; return group(o); };
  motor(scene, 'x', 34, -227, 0, -36); rod(scene, M.steel, 'x', 2.5, 24, -200, 0, -36); box(scene, M.ply, [-210, -58, -58], [-207, 22, -22]);
  const zPinion = about(scene, 'x', -200, 0, -36); put(zPinion, gear(1.5, 18, 12, 2.5), M.pinion);

  // ---- Everything that rolls with the hollow shaft
  const head = group(scene);
  rod(head, M.tube, 'x', 7.5, 256, -172, 0, 0);
  const zGear = about(head, 'x', -200, 0, 0); put(zGear, gear(1.5, 30, 12, 7.5), M.print);
  put(head, new THREE.CylinderGeometry(1.8, 6, 38, 24), M.steel, -24, 0, 0).rotation.z = -Math.PI / 2;
  const [plate, , clamp] = HEAD_PARTS;
  box(head, M.ply, plate[1], plate[2]); box(head, M.print, clamp[1], clamp[2]);
  motor(head, 'y', 40, -48, -44, 36); rod(head, M.steel, 'y', 2.5, 24, -48, -14, 36);
  rod(head, M.steel, 'y', 4, 58, 0, -36, 0); rod(head, M.steel, 'y', 11, 7, 0, -18, 0);
  const pinion = about(head, 'y', -48, GEAR.bottom, 36); put(pinion, gear(2.5, 18, 10, 2.5), M.pinion);
  const switchPart = group(head);
  box(switchPart, M.black, [62, -20, -5], [74, -6, 4]); box(switchPart, M.ply, [64, -64, -4], [72, -20, 4]); const lever = box(switchPart, M.steel, [60, -14, 4], [72, -7, 5.5]);

  const wheel = about(head, 'y', 0, GEAR.bottom, 0); put(wheel, gear(2.5, 30, GEAR.top - GEAR.bottom, 4), M.print);
  box(wheel, M.white, [35, -3, 2], [65, 3, 7]);
  const carrier = group(wheel); carrier.rotation.z = PIN_AT * RAD;
  // Servo on its side, with a pinion that drives the rack under the pin
  box(carrier, M.servo, [15.5, 7, -45], [35.5, 43, -5]); box(carrier, M.servo, [15.5, 15, -52], [35.5, 18, 0]); rod(carrier, M.white, 'y', 3, 6, 25.5, 6, -25);
  box(carrier, M.print, [16, 8, -6], [36, 30, 0]);
  const lift = about(carrier, 'y', 25.5, -4, -25); put(lift, gear(1, 18, 8, 2), M.pinion);
  rod(carrier, M.black, 'z', 5.5, 10.4, PIN_R, 0, 5);
  const pin = group(carrier); rod(pin, M.pin, 'z', 4, 26, PIN_R, 0, 0); box(pin, M.print, [PIN_R - 4, -4, -36], [PIN_R + 2.8, 4, -12]);
  for (let z = -17 + Math.PI / 2 - 6 * Math.PI; z < -12; z += Math.PI) if (z > -35) box(pin, M.print, [PIN_R + 2.8, -4, z - .75], [PIN_R + 4.8, 4, z + .75]);

  // ---- Bent wire
  const MAX = 420, up = new THREE.Vector3(0, 1, 0), A = new THREE.Vector3(), B = new THREE.Vector3(), Q = new THREE.Quaternion(), X = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1);
  const tubes = new THREE.InstancedMesh(new THREE.CylinderGeometry(1.2, 1.2, 1, 12), M.wire, MAX), joints = new THREE.InstancedMesh(new THREE.SphereGeometry(1.2, 12, 8), M.wire, MAX);
  for (const o of [tubes, joints]) { o.frustumCulled = false; o.castShadow = o.receiveShadow = true; scene.add(o); }

  const grid = new THREE.GridHelper(2400, 48, 0x59636c, 0x343b42); grid.position.set(-300, -170.6, 0); scene.add(grid);
  const floor = put(scene, new THREE.PlaneGeometry(6000, 6000), mat(0x1c1f23, 0, .95, { envMapIntensity: .4 }), -300, -171, 0); floor.rotation.x = -Math.PI / 2; floor.castShadow = false;
  scene.background = new THREE.Color(0x15181b); scene.fog = new THREE.Fog(0x15181b, 900, 2400);

  // ---- Part names, kept clear of each other, with a line to the part
  const PARTS: [text: string, part: THREE.Object3D, ...at: Vec][] = [
    ['Straightener rollers (printed)', scene, -510, 26, 0], ['Ender extruder + feeder motor', scene, -390, 25, -10], ['Bearing block (printed)', scene, -270, 26, 0],
    ['Head rotation motor', scene, -227, 21, -36], ['Hollow shaft, wire inside', scene, -160, 7, 0], ['30-tooth gear (printed)', scene, -194, -20, 12],
    ['Ender frame', scene, -400, -150, 90], ['24 V supply', scene, -420, -105, 50], ['ESP32 and drivers', scene, -237, -118, 40],
    ['Bender motor', head, -48, -44, 57], ['Pinion, 18 teeth', head, -52, -4, 50], ['Bender gear, 30 teeth', head, 18, -4, 28],
    ['Servo lifts the pin', carrier, 25, 40, -20], ['Bending pin', pin, PIN_R, 0, 13], ['Home switch', switchPart, 68, -8, 0], ['Nozzle', head, -30, 3, 0],
  ];
  // x and y are where the part is on the screen, w is the tag's width once it is known
  const NAMES = PARTS.map(([text, part, ...p]) => ({ text, part, p: new THREE.Vector3(...p), el: document.createElement('span'), x: 0, y: 0, w: 0, on: false }));
  const layer = document.createElement('div'), lines = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  layer.id = 'names'; layer.setAttribute('aria-hidden', 'true'); layer.append(lines); canvas.after(layer);
  for (const n of NAMES) { n.el.textContent = n.text; layer.append(n.el); }
  const V = new THREE.Vector3(); let named = false;
  function names() {
    const top = 12, out: string[] = [], s = stage.getBoundingClientRect();
    // Tags keep off the readouts and buttons, and fade while the machine moves
    const placed: { x: number; y: number; w: number; h?: number }[] = ['stats', 'v-machine', 'v-shape', 'v-names', 'views', 'simbar'].map(id => { const r = document.getElementById(id)!.getBoundingClientRect(); return { x: r.x - s.x, y: r.y - s.y, w: r.width, h: r.height }; }).filter(r => r.w);
    layer.style.opacity = W < 640 ? '0' : sim.busy && !sim.paused ? '.3' : '1';
    for (const n of NAMES) { n.part.localToWorld(V.copy(n.p)).project(camera); n.x = (V.x + 1) / 2 * W; n.y = (1 - V.y) / 2 * H; n.on = V.z < 1 && n.x > 0 && n.x < W && n.y > 0 && n.y < H; }
    for (const n of [...NAMES].sort((a, b) => a.y - b.y)) {
      n.el.style.display = n.on ? '' : 'none';
      if (!n.on) continue;
      n.w ||= n.el.offsetWidth;
      const h = 24, x = Math.max(4, Math.min(W - n.w - 4, n.x - n.w / 2)), clash = (y: number) => y < top || y > H - h - 4 || placed.some(q => x < q.x + q.w + 6 && x + n.w + 6 > q.x && y < q.y + (q.h ?? h) + 2 && y + h + 2 > q.y);
      let y = n.y - 46;
      for (let k = 1; k < 30 && clash(y); k++) y = n.y - 46 + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * 13;
      if (clash(y)) { n.el.style.display = 'none'; continue; }
      placed.push({ x, y, w: n.w }); n.el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px)`;
      out.push(`M${(x + n.w / 2).toFixed(1)} ${(y < n.y ? y + h : y).toFixed(1)}L${n.x.toFixed(1)} ${n.y.toFixed(1)}`);
    }
    lines.setAttribute('viewBox', `0 0 ${W} ${H}`); lines.innerHTML = `<path d="${out.join('')}" stroke="#e3e6e8" stroke-opacity=".55"/>`;
  }

  function pose() {
    const { feed, head: h, pin: up1 } = sim.pos, roll = sim.roll;
    head.rotation.x = roll * RAD; zPinion.rotation.z = mesh(0, roll);
    wheel.rotation.z = h * RAD; pinion.rotation.z = mesh(Math.atan2(-36, -48) / RAD, h);
    pin.position.z = up1 * 14 - 8; lift.rotation.z = up1 * 14 / 9;
    // The switch sits where the gear's white tab arrives at the home angle
    switchPart.rotation.y = (sim.cfg.home + 11) * RAD;
    lever.rotation.x = h > sim.cfg.home - 2 ? .25 : 0;
    for (const [g, r, side] of rollers) g.rotation.z = side * feed / r;
    led.material.color.set(sim.busy ? 0xffb52e : sim.homed ? 0x39ff6a : 0xff3b57);
    M.wire.color.set(sim.hit ? 0xff3b57 : 0xe8834a); M.wire.emissive.set(sim.hit ? 0xc01030 : 0x9a4312);
    const pts: Vec[] = [...sim.wire.slice(-MAX + 1), [0, 0, 0]]; let n = 0;
    for (let i = 0; i < pts.length; i++) {
      B.fromArray(pts[i]); joints.setMatrixAt(i, X.compose(B, Q.identity(), one));
      if (i) {
        const l = A.distanceTo(B);
        if (l > .001) tubes.setMatrixAt(n++, X.compose(A.clone().add(B).multiplyScalar(.5), Q.setFromUnitVectors(up, B.clone().sub(A).divideScalar(l)), new THREE.Vector3(1, l, 1)));
      }
      A.copy(B);
    }
    tubes.count = n; joints.count = pts.length; tubes.instanceMatrix.needsUpdate = joints.instanceMatrix.needsUpdate = true;
  }

  let on = false, dirty = true, last = '', W = 0, H = 0;
  orbit.addEventListener('change', () => dirty = true);
  function frame() {
    if (!on) return;
    requestAnimationFrame(frame);
    if (stage.clientWidth !== W || stage.clientHeight !== H) {
      W = stage.clientWidth; H = stage.clientHeight; renderer.setSize(W, H, false);
      camera.aspect = W / H; camera.fov = W / H < 1.4 ? 38 * Math.min(1.6, 1.4 / (W / H)) : 38; camera.updateProjectionMatrix(); dirty = true;
    }
    const now = JSON.stringify([sim.pos, sim.busy, sim.paused, sim.homed, sim.hit, sim.wire.length, sim.wire[0], sim.cfg.home, sim.roll]);
    if (now !== last) { last = now; dirty = true; }
    if (dirty) { dirty = false; pose(); renderer.render(scene, camera); if (named) names(); }
  }
  const view = (name: ViewName) => { const [p, t] = VIEWS[name]; camera.position.set(...p); orbit.target.set(...t); orbit.update(); dirty = true; };
  view('3d');
  const label = (yes: boolean) => { named = yes; layer.hidden = !yes; dirty = true; };
  label(false);
  // Turns the camera round the point it is looking at, for the controller's right stick
  const spin = (dx: number, dy: number) => { const s = new THREE.Spherical().setFromVector3(V.copy(camera.position).sub(orbit.target)); s.theta -= dx; s.phi = Math.max(.05, Math.min(orbit.maxPolarAngle, s.phi - dy)); camera.position.setFromSpherical(s).add(orbit.target); orbit.update(); dirty = true; };
  return { view, label, spin, show(yes: boolean) { canvas.hidden = !yes; layer.hidden = !yes || !named; if (yes && !on) { on = true; dirty = true; requestAnimationFrame(frame); } on = yes; } };
}
