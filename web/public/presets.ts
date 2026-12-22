// Example programs. view is the preview's turn and tilt; frame stands the preview the right way up.
import type { Frame } from './bend.ts';

type View = [turn: number, tilt: number];
export interface Preset { program: string; view: View; frame?: Frame }

const r = (n: number, s: string) => Array(n).fill(s).join(' ');
const FRONT: View = [0, 0], THREE_D: View = [35, 28];

export const PRESETS: Record<string, Preset> = {
  // These three clear the whole machine in the simulator. sim.test.ts checks them.
  Heart: { program: 'F28.4 B13.2 F11.1 B38.2 F11 B40.4 F10.9 B41.7 F10.9 B39 F11 B-86.1 F11.1 B38.8 F10.8 B41.4 F10.9 B40.5 F11 B38.2 F11.1 B12.9 F39.8 B-38.9 F52',
    view: FRONT, frame: { d: [.6332, .774, 0], n: [0, 0, 1] } },
  Crown: { program: 'F32.1 B101 F32.1 Z-45.3 B-101 F32.1 Z45.3 B101 F32.1 Z-45.2 B-101.1 F32.1 Z45.2 B101.1 F32.2 Z-45.3 B-101.2 F32.2 Z45.3 B101.2 F32.1 Z-45.2 B-101.1 F32.2',
    view: THREE_D, frame: { d: [-.1976, .7466, -.6353], n: [-.7961, .2559, .5484] } },
  'Phone stand': { program: 'F20.4 B78.8 F70.5 Z0.6 B105.8 F72.8 Z-83.3 B-90 F63.9 B-89.9 F72.8 Z83.1 B105.9 F70.4 Z-0.5 B78.6 F20.4',
    view: THREE_D, frame: { d: [0, -0.9806, -0.1961], n: [0.9933, -0.0227, 0.1135] } },
  Square: { program: r(3, 'F40 B90') + ' F40', view: FRONT },
  Star: { program: r(4, 'F38 B120 F38 B-48') + ' F38 B120 F38', view: FRONT },
  Zigzag: { program: 'F20 ' + r(4, 'B90 F30 B-90 F30'), view: FRONT },
  Cube: { program: r(3, 'F40 B90') + ' Z-90 ' + r(2, 'F40 B90') + ' Z-90 ' + r(2, 'F40 B-90') + ' F40', view: THREE_D },
  Spiral: { program: 'F20 B45 Z-8 ' + r(13, 'F18 B45 Z-8') + ' F20', view: THREE_D },
};

// A machine whose head turns the other way needs the opposite Z moves for the same shape and clearance
export const forMachine = (program: string, mirror: boolean) => mirror ? program.replace(/Z(-?)/g, (_, minus: string) => minus ? 'Z' : 'Z-') : program;
