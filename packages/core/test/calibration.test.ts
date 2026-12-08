import { describe, expect, it } from 'vitest';
import {
  alignToAnchor,
  CAL_COLORS,
  calibrationAssignment,
  calibrationRounds,
  createWall,
  detectScreens,
  Room,
  solveLayout,
  type Conn,
  type Quad,
  type Viewport,
} from '../src';

/** Draw rotated, slightly noisy coloured rectangles on a grey "photo". */
function photo(W: number, H: number, rects: { color: number; x: number; y: number; w: number; h: number }[], angle = 0) {
  const data = new Uint8ClampedArray(W * H * 4);
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) % 30) - 15;
  const cos = Math.cos(-angle), sin = Math.sin(-angle);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      // rotate the sample point back into the unrotated scene around the centre
      const ux = (x - W / 2) * cos - (y - H / 2) * sin + W / 2;
      const uy = (x - W / 2) * sin + (y - H / 2) * cos + H / 2;
      let rgb = [70, 70, 75];
      for (const r of rects) if (ux >= r.x && ux < r.x + r.w && uy >= r.y && uy < r.y + r.h) rgb = [...CAL_COLORS[r.color].rgb].map((v) => (v ? 235 : 30));
      const i = (y * W + x) * 4;
      data[i] = rgb[0] + noise(); data[i + 1] = rgb[1] + noise(); data[i + 2] = rgb[2] + noise(); data[i + 3] = 255;
    }
  }
  return { width: W, height: H, data };
}

const vp: Viewport = { screenW: 1920, screenH: 1080, dpr: 1, osLeft: 0, osTop: 0, innerW: 1920, innerH: 1080, offX: 0, offY: 0, fullscreen: true };

describe('camera calibration', () => {
  it('assigns colours in rounds with a red anchor', () => {
    const displays = Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`d${i}`, {} as never]));
    expect(calibrationRounds(9)).toBe(2);
    expect([...calibrationAssignment({ displays }, 0).values()]).toEqual([0, 1, 2, 3, 4, 5]);
    expect([...calibrationAssignment({ displays }, 1)]).toEqual([['d0', 0], ['d6', 1], ['d7', 2], ['d8', 3]]);
  });

  it('finds coloured screens in a tilted photo and solves their layout', () => {
    // Three monitors: two 400x225 px side by side with a 20 px gap, one 300x170 below.
    const rects = [
      { color: 0, x: 60, y: 60, w: 400, h: 225 },
      { color: 2, x: 480, y: 60, w: 400, h: 225 },
      { color: 4, x: 60, y: 305, w: 300, h: 170 },
    ];
    const img = photo(960, 540, rects, 0.05);
    const quads = detectScreens(img, [0, 2, 4]);
    expect([...quads.keys()].sort()).toEqual([0, 2, 4]);

    const wall = createWall('ABCDEF', '', 't', 0);
    const room = new Room(wall, { send: () => {}, connections: () => [], setMeta: () => {}, persist: () => {}, now: () => 0 });
    ['a', 'b', 'c'].forEach((k) => room.handle({ id: k, meta: { role: 'pending' } } as Conn, JSON.stringify({ type: 'hello', role: 'screen', nodeId: 'pc-' + k, displayKey: '0', viewport: vp })));
    const st = room.state;
    // Owner entered a 24" diagonal for the first monitor -> true scale.
    st.displays['pc-a:0'].diagonalIn = 24;
    st.displays['pc-a:0'].w = 531.3;
    st.displays['pc-a:0'].h = 298.9;

    const byId = new Map<string, Quad>([
      ['pc-a:0', quads.get(0)!],
      ['pc-b:0', quads.get(2)!],
      ['pc-c:0', quads.get(4)!],
    ]);
    const r = solveLayout(byId, st);
    const a = r.get('pc-a:0')!, b = r.get('pc-b:0')!, c = r.get('pc-c:0')!;
    const k = 531.3 / 400; // mm per photo px
    expect(a.w).toBeCloseTo(531.3, -1);
    expect(b.w).toBeCloseTo(400 * k, -1);
    expect(b.x - (a.x + a.w)).toBeCloseTo(20 * k, -1); // gap between them
    expect(Math.abs(b.y - a.y)).toBeLessThan(4);
    expect(c.w).toBeCloseTo(300 * k, -1);
    expect(c.y - (a.y + a.h)).toBeCloseTo(20 * k, -1);

    room.handle({ id: 'ctl', meta: { role: 'pending', admin: true } } as Conn, JSON.stringify({ type: 'hello', role: 'control' }));
    room.handle({ id: 'ctl', meta: { role: 'control', admin: true } } as Conn, JSON.stringify({ type: 'layout.apply', displays: [...r].map(([id, x]) => ({ id, ...x })) }));
    const n = st.nodes['pc-b'];
    expect(n.x + st.displays['pc-b:0'].x).toBeCloseTo(b.x, 3);
  });

  it('lines up a second photo using the anchor screen', () => {
    const ref: Quad = [{ x: 100, y: 100 }, { x: 300, y: 100 }, { x: 300, y: 200 }, { x: 100, y: 200 }];
    // second photo: everything twice as big and shifted
    const now: Quad = ref.map((p) => ({ x: p.x * 2 + 50, y: p.y * 2 + 10 })) as Quad;
    const other: Quad = [{ x: 650, y: 210 }, { x: 850, y: 210 }, { x: 850, y: 410 }, { x: 650, y: 410 }];
    const mapped = alignToAnchor(ref, now, other);
    expect(mapped[0].x).toBeCloseTo(300);
    expect(mapped[0].y).toBeCloseTo(100);
    expect(mapped[2].x).toBeCloseTo(400);
  });
});
