import { describe, expect, it } from 'vitest';
import {
  ballAt,
  canvasBounds,
  ClockSync,
  createWall,
  makeBalls,
  reflect,
  Room,
  sizeFromDiagonal,
  snapOffset,
  videoPosition,
  viewRect,
  applyVideoAction,
  type Conn,
  type RoomHost,
  type ServerMessage,
  type Viewport,
  type VideoScene,
} from '../src';

const vp = (over: Partial<Viewport> = {}): Viewport => ({
  screenW: 1920, screenH: 1080, dpr: 1, osLeft: 0, osTop: 0,
  innerW: 1920, innerH: 1080, offX: 0, offY: 0, fullscreen: true, ...over,
});

function makeRoom() {
  let now = 1_000_000;
  const conns: Conn[] = [];
  const sent: Array<[string, ServerMessage]> = [];
  const host: RoomHost = {
    send: (c, m) => sent.push([c.id, m]),
    connections: () => conns,
    setMeta: () => {},
    persist: () => {},
    now: () => now,
  };
  const room = new Room(createWall('ABCDEF', 'Test', 'secret', now), host);
  const connect = (id: string) => {
    const c: Conn = { id, meta: { role: 'pending' } };
    conns.push(c);
    return c;
  };
  const send = (c: Conn, m: unknown) => room.handle(c, JSON.stringify(m));
  return { room, conns, sent, connect, send, tick: (ms: number) => (now += ms) };
}

describe('clock sync', () => {
  it('uses the sample with the lowest round trip', () => {
    const c = new ClockSync();
    // server is 500ms ahead; second sample has the shortest RTT
    c.add(0, 560, 100); // rtt 100, offset 510
    c.add(1000, 1505, 1010); // rtt 10, offset 500
    c.add(2000, 2600, 2200); // rtt 200, offset 500
    expect(c.rtt).toBe(10);
    expect(c.offset).toBe(500);
    expect(c.serverNow(3000)).toBe(3500);
  });
});

describe('layout', () => {
  it('computes physical size from a diagonal', () => {
    const { w, h } = sizeFromDiagonal(24, 1920, 1080);
    expect(w).toBeCloseTo(531.3, 0);
    expect(h).toBeCloseTo(298.9, 0);
  });

  it('shows only the part of the canvas behind a non-fullscreen window', () => {
    const d = {
      id: 'd', nodeId: 'n', label: 'S1', x: 100, y: 0, w: 500, h: 300, bezel: 0,
      diagonalIn: null, manual: false, online: true,
      viewport: vp({ screenW: 1000, screenH: 600, innerW: 500, innerH: 300, offX: 250, offY: 150, fullscreen: false }),
    };
    const r = viewRect(d, { id: 'n', name: 'PC', color: '#fff', x: 1000, y: 50 });
    expect(r).toEqual({ x: 1225, y: 125, w: 250, h: 150 });
  });

  it('snaps a dragged rectangle to the neighbour edge', () => {
    const other = { x: 0, y: 0, w: 500, h: 300 };
    const moving = { x: 507, y: 4, w: 400, h: 300 };
    expect(snapOffset([moving], [other], 10)).toEqual({ dx: -7, dy: -4 });
    expect(snapOffset([{ ...moving, x: 600 }], [other], 10).dx).toBe(0);
  });
});

describe('balls demo', () => {
  it('is deterministic for a seed', () => {
    expect(makeBalls(42, 5)).toEqual(makeBalls(42, 5));
    expect(makeBalls(42, 5)).not.toEqual(makeBalls(43, 5));
  });

  it('reflects positions into the canvas', () => {
    expect(reflect(3, 10)).toBe(3);
    expect(reflect(13, 10)).toBe(7);
    expect(reflect(-3, 10)).toBe(3);
    expect(reflect(23, 10)).toBe(3);
  });

  it('keeps every ball inside the canvas at any time', () => {
    const bounds = { x: -200, y: 50, w: 2000, h: 600 };
    const scene = { size: 0.05, speed: 0.3 };
    for (const b of makeBalls(7, 50)) {
      for (const t of [0, 1.3, 17.9, 1234.5]) {
        const p = ballAt(b, scene, bounds, t);
        expect(p.x - p.r).toBeGreaterThanOrEqual(bounds.x - 1e-6);
        expect(p.x + p.r).toBeLessThanOrEqual(bounds.x + bounds.w + 1e-6);
        expect(p.y - p.r).toBeGreaterThanOrEqual(bounds.y - 1e-6);
        expect(p.y + p.r).toBeLessThanOrEqual(bounds.y + bounds.h + 1e-6);
      }
    }
  });
});

describe('video timing', () => {
  const base: VideoScene = {
    kind: 'video', src: 'x', fit: 'cover', background: '#000', loop: true,
    startedAt: 10_000, paused: false, pausedAt: 0, audioDisplayId: null,
  };
  it('loops by duration', () => {
    expect(videoPosition(base, 25_000, 10)).toBeCloseTo(5);
    expect(videoPosition(base, 9_000, 10)).toBeLessThan(0);
  });
  it('pauses and resumes at the same position', () => {
    const p = applyVideoAction(base, 'pause', 14_000);
    expect(p.pausedAt).toBeCloseTo(4);
    const r = applyVideoAction(p, 'play', 20_000);
    expect(videoPosition(r, 20_300)).toBeCloseTo(4);
  });
});

describe('room', () => {
  it('registers screens, groups them per PC and broadcasts state', () => {
    const { room, connect, send, sent } = makeRoom();
    const a = connect('a');
    send(a, { type: 'hello', role: 'screen', nodeId: 'pc1', displayKey: '0', viewport: vp() });
    const b = connect('b');
    send(b, { type: 'hello', role: 'screen', nodeId: 'pc1', displayKey: '1', viewport: vp({ osLeft: 1920 }) });
    const c = connect('c');
    send(c, { type: 'hello', role: 'screen', nodeId: 'pc2', displayKey: '0', viewport: vp() });

    const s = room.state;
    expect(Object.keys(s.nodes)).toHaveLength(2);
    expect(Object.keys(s.displays)).toHaveLength(3);
    const d0 = s.displays['pc1:0'];
    const d1 = s.displays['pc1:1'];
    expect(d1.x).toBeCloseTo(d0.w); // second monitor right of the first, as in the OS layout
    // second PC is placed to the right of the first one
    expect(s.nodes.pc2.x).toBeGreaterThan(d0.w + d1.w);
    expect(new Set(Object.values(s.displays).map((d) => d.label))).toEqual(new Set(['S1', 'S2', 'S3']));
    expect(sent.some(([id, m]) => id === 'a' && m.type === 'state')).toBe(true);
  });

  it('rejects control without the owner token', () => {
    const { connect, send, sent } = makeRoom();
    const c = connect('c');
    send(c, { type: 'hello', role: 'control', token: 'nope' });
    expect(sent.at(-1)?.[1]).toMatchObject({ type: 'error', fatal: true });
    send(c, { type: 'scene.set', scene: { kind: 'blank' } });
    expect(sent.at(-1)?.[1]).toMatchObject({ type: 'error', message: 'Not allowed' });
  });

  it('lets the owner change the scene and the layout', () => {
    const { room, connect, send } = makeRoom();
    const s = connect('s');
    send(s, { type: 'hello', role: 'screen', nodeId: 'pc1', displayKey: '0', viewport: vp() });
    const c = connect('c');
    send(c, { type: 'hello', role: 'control', token: 'secret' });
    send(c, { type: 'scene.set', scene: { kind: 'text', text: 'سلام' } });
    expect(room.state.scene).toMatchObject({ kind: 'text', text: 'سلام', ticker: false });
    send(c, { type: 'node.update', nodeId: 'pc1', patch: { x: 123 } });
    expect(room.state.nodes.pc1.x).toBe(123);
    send(c, { type: 'display.update', displayId: 'pc1:0', patch: { diagonalIn: 24 } });
    expect(room.state.displays['pc1:0'].w).toBeCloseTo(531.3, 0);
    expect(canvasBounds(room.state).w).toBeCloseTo(531.3, 0);
  });

  it('marks a display offline when its socket closes', () => {
    const { room, conns, connect, send } = makeRoom();
    const s = connect('s');
    send(s, { type: 'hello', role: 'screen', nodeId: 'pc1', displayKey: '0', viewport: vp() });
    expect(room.state.displays['pc1:0'].online).toBe(true);
    conns.splice(conns.indexOf(s), 1);
    room.disconnected(s);
    expect(room.state.displays['pc1:0'].online).toBe(false);
  });
});

describe('auto arrange', () => {
  it('puts monitors that report the same OS position side by side', () => {
    const { room, connect, send } = makeRoom();
    for (const k of ['a', 'b']) {
      send(connect(k), { type: 'hello', role: 'screen', nodeId: 'pc', displayKey: k, viewport: vp() });
    }
    const a = room.state.displays['pc:a'];
    const b = room.state.displays['pc:b'];
    expect(a.x).toBe(0);
    expect(b.x).toBeCloseTo(a.w);
  });
});

describe('bezels', () => {
  it('moves the neighbouring PC when a bezel is added', () => {
    const { room, connect, send } = makeRoom();
    send(connect('a'), { type: 'hello', role: 'screen', nodeId: 'pc1', displayKey: '0', viewport: vp() });
    send(connect('b'), { type: 'hello', role: 'screen', nodeId: 'pc2', displayKey: '0', viewport: vp() });
    const c = connect('c');
    send(c, { type: 'hello', role: 'control', token: 'secret' });
    const w = room.state.displays['pc1:0'].w;
    send(c, { type: 'node.update', nodeId: 'pc2', patch: { x: w, y: 0 } }); // flush, no bezel
    send(c, { type: 'display.update', displayId: 'pc1:0', patch: { bezel: 10 } });
    send(c, { type: 'display.update', displayId: 'pc2:0', patch: { bezel: 10 } });
    // active areas now 2 x 10 mm apart: the picture "continues behind" both frames
    const { pc1, pc2 } = room.state.nodes;
    expect(pc2.x - pc1.x).toBeCloseTo(w + 20);
    expect(pc2.y - pc1.y).toBeCloseTo(0);
  });
});
