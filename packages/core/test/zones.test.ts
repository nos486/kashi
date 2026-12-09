import { describe, expect, it } from 'vitest';
import { createWall, Room, type Conn, type RoomHost, type ServerMessage, type Viewport } from '../src';

const vp = (over: Partial<Viewport> = {}): Viewport => ({
  screenW: 1920, screenH: 1080, dpr: 1, osLeft: 0, osTop: 0,
  innerW: 1920, innerH: 1080, offX: 0, offY: 0, fullscreen: true, ...over,
});

function makeRoom(wall = createWall('ABCDEF', 'Test', 'secret', 1_000_000), conns: Conn[] = []) {
  let now = 1_000_000;
  const sent: Array<[string, ServerMessage]> = [];
  const host: RoomHost = {
    send: (c, m) => sent.push([c.id, m]),
    connections: () => conns,
    setMeta: () => {},
    persist: () => {},
    now: () => now,
  };
  const room = new Room(wall, host);
  const connect = (id: string) => {
    const c: Conn = { id, meta: { role: 'pending' } };
    conns.push(c);
    return c;
  };
  const close = (c: Conn) => {
    conns.splice(conns.indexOf(c), 1);
    room.disconnected(c);
  };
  const send = (c: Conn, m: unknown) => room.handle(c, JSON.stringify(m));
  const admin = () => {
    const c = connect('admin' + conns.length);
    send(c, { type: 'hello', role: 'control', token: 'secret' });
    return c;
  };
  const screen = (id: string, nodeId: string, key: string, v = vp()) => {
    const c = connect(id);
    send(c, { type: 'hello', role: 'screen', nodeId, displayKey: key, viewport: v });
    return c;
  };
  return { room, conns, sent, connect, close, send, admin, screen, tick: (ms: number) => (now += ms) };
}

describe('zones', () => {
  it('adds zones with their own content and controls their video', () => {
    const r = makeRoom();
    const a = r.admin();
    r.send(a, { type: 'zone.add', rect: { x: 0, y: 0, w: 300, h: 200 } });
    r.send(a, { type: 'zone.add', rect: { x: 300, y: 0, w: 300, h: 200 } });
    const [z1, z2] = r.room.state.zones;
    expect(z1.name).toBe('Zone 1');
    expect(z2.name).toBe('Zone 2');
    r.send(a, { type: 'scene.set', zoneId: z1.id, scene: { kind: 'video', src: '/media/x.mp4' } });
    r.send(a, { type: 'scene.set', zoneId: z2.id, scene: { kind: 'web', url: 'https://example.com/' } });
    expect(r.room.state.zones[0].content.kind).toBe('video');
    expect(r.room.state.zones[1].content).toMatchObject({ kind: 'web', width: 1920 });
    expect(r.room.state.scene.kind).toBe('balls');
    r.send(a, { type: 'video.control', zoneId: z1.id, action: 'pause' });
    expect(r.room.state.zones[0].content).toMatchObject({ paused: true });
    r.send(a, { type: 'zone.order', zoneId: z1.id, to: 'front' });
    expect(r.room.state.zones.map((z) => z.id)).toEqual([z2.id, z1.id]);
    r.send(a, { type: 'zone.update', zoneId: z1.id, patch: { x: 10, name: 'Left' } });
    expect(r.room.state.zones[1]).toMatchObject({ x: 10, name: 'Left' });
    r.send(a, { type: 'zone.remove', zoneId: z1.id });
    expect(r.room.state.zones).toHaveLength(1);
  });

  it('rejects non-web URLs for web pages', () => {
    const r = makeRoom();
    const a = r.admin();
    r.send(a, { type: 'scene.set', scene: { kind: 'web', url: 'javascript:alert(1)' } });
    expect(r.room.state.scene.kind).toBe('balls');
  });

  it('saves and loads named scenes, restarting their timing', () => {
    const r = makeRoom();
    const a = r.admin();
    r.send(a, { type: 'zone.add', rect: { x: 0, y: 0, w: 300, h: 200 } });
    r.send(a, { type: 'scene.set', zoneId: r.room.state.zones[0].id, scene: { kind: 'text', text: 'hi' } });
    r.send(a, { type: 'preset.save', name: 'Morning' });
    expect(r.room.state.presets).toHaveLength(1);
    r.send(a, { type: 'zone.clear' });
    expect(r.room.state.zones).toHaveLength(0);
    r.tick(60_000);
    r.send(a, { type: 'preset.load', presetId: r.room.state.presets[0].id });
    expect(r.room.state.zones).toHaveLength(1);
    expect(r.room.state.zones[0].content).toMatchObject({ kind: 'text', text: 'hi', startedAt: 1_060_000 });
    // Loading gives a copy: editing the wall does not change the saved scene.
    r.send(a, { type: 'zone.update', zoneId: r.room.state.zones[0].id, patch: { w: 50 } });
    expect(r.room.state.presets[0].zones[0].w).toBe(300);
    r.send(a, { type: 'preset.remove', presetId: r.room.state.presets[0].id });
    expect(r.room.state.presets).toHaveLength(0);
  });

  it('fills in fields missing from walls saved by older versions', () => {
    const wall = createWall('ABCDEF', 'Old', 'secret', 0);
    const st = wall.state as unknown as Record<string, unknown>;
    delete st.zones;
    delete st.presets;
    delete st.shares;
    delete st.aliases;
    const r = makeRoom(wall);
    expect(r.room.state).toMatchObject({ zones: [], presets: [], shares: {}, aliases: {} });
  });
});

describe('screen shares', () => {
  it('relays signalling only between a share and its viewers, and ends with its sender', () => {
    const r = makeRoom();
    const a = r.admin();
    const s1 = r.screen('s1', 'n1', 'm0x0');
    const s2 = r.screen('s2', 'n2', 'm0x0');
    r.send(a, { type: 'share.start', shareId: 'sh1', label: 'Tab' });
    expect(r.room.state.shares.sh1).toMatchObject({ connId: a.id, label: 'Tab' });
    r.sent.length = 0;
    r.send(s1, { type: 'rtc', to: a.id, shareId: 'sh1', data: { kind: 'want' } });
    r.send(a, { type: 'rtc', to: s1.id, shareId: 'sh1', data: { kind: 'offer', sdp: 'v=0' } });
    // A screen cannot talk to another screen through a share.
    r.send(s1, { type: 'rtc', to: s2.id, shareId: 'sh1', data: { kind: 'want' } });
    const rtc = r.sent.filter(([, m]) => m.type === 'rtc');
    expect(rtc).toEqual([
      [a.id, { type: 'rtc', from: 's1', shareId: 'sh1', data: { kind: 'want' } }],
      ['s1', { type: 'rtc', from: a.id, shareId: 'sh1', data: { kind: 'offer', sdp: 'v=0' } }],
    ]);
    // Screens cannot start shares.
    r.send(s2, { type: 'share.start', shareId: 'x', label: 'x' });
    expect(r.room.state.shares.x).toBeUndefined();
    r.close(a);
    expect(r.room.state.shares).toEqual({});
  });

  it('drops shares of connections that are gone after a restart', () => {
    const wall = createWall('ABCDEF', 'W', 'secret', 0);
    wall.state.shares = { old: { id: 'old', label: 'x', connId: 'gone', startedAt: 0 } };
    const r = makeRoom(wall);
    expect(r.room.state.shares).toEqual({});
  });
});

describe('screen identity', () => {
  it('a screen that reconnects gets its saved slot back', () => {
    const r = makeRoom();
    const a = r.admin();
    const s = r.screen('s1', 'n1', 'm0x0');
    const id = 'n1:m0x0';
    r.send(a, { type: 'display.update', displayId: id, patch: { label: 'Left', bezel: 12 } });
    r.close(s);
    expect(r.room.state.displays[id].online).toBe(false);
    r.screen('s1b', 'n1', 'm0x0');
    expect(r.room.state.displays[id]).toMatchObject({ label: 'Left', bezel: 12, online: true });
  });

  it('the owner can put an unknown screen into a saved slot, and it stays there', () => {
    const r = makeRoom();
    const a = r.admin();
    const s1 = r.screen('s1', 'p1', 'm0x0');
    r.send(a, { type: 'display.update', displayId: 'p1:m0x0', patch: { label: 'Lobby', x: 0 } });
    r.close(s1);
    const n = r.screen('s2', 'p2', 'm0x0', vp({ screenW: 2560, screenH: 1440 }));
    expect(r.room.state.displays['p2:m0x0']).toBeDefined();
    r.sent.length = 0;
    r.send(a, { type: 'display.reassign', displayId: 'p2:m0x0', toId: 'p1:m0x0' });
    expect(r.room.state.displays['p2:m0x0']).toBeUndefined();
    expect(r.room.state.nodes.p2).toBeUndefined();
    expect(r.room.state.displays['p1:m0x0']).toMatchObject({ label: 'Lobby', online: true });
    expect(n.meta.displayId).toBe('p1:m0x0');
    expect(r.sent.some(([id, m]) => id === 's2' && m.type === 'welcome' && m.displayId === 'p1:m0x0')).toBe(true);
    // Reload: lands in the same slot.
    r.close(n);
    const again = r.screen('s3', 'p2', 'm0x0', vp({ screenW: 2560, screenH: 1440 }));
    expect(again.meta.displayId).toBe('p1:m0x0');
    // And back to a screen of its own.
    r.send(a, { type: 'display.reassign', displayId: 'p1:m0x0', toId: null });
    expect(again.meta.displayId).toBe('p2:m0x0');
    expect(r.room.state.displays['p1:m0x0'].online).toBe(false);
    expect(r.room.state.aliases).toEqual({});
  });

  it('cannot reassign into a slot that is online', () => {
    const r = makeRoom();
    const a = r.admin();
    r.screen('s1', 'p1', 'm0x0');
    r.screen('s2', 'p2', 'm0x0');
    r.send(a, { type: 'display.reassign', displayId: 'p2:m0x0', toId: 'p1:m0x0' });
    expect(r.room.state.displays['p2:m0x0']).toBeDefined();
    expect(r.sent.at(-1)?.[1]).toMatchObject({ type: 'error' });
  });

  it('a new PC can bring its own name', () => {
    const r = makeRoom();
    const c = r.connect('s');
    r.send(c, { type: 'hello', role: 'screen', nodeId: 'k1', displayKey: '1', viewport: vp(), name: 'Reception' });
    expect(r.room.state.nodes.k1.name).toBe('Reception');
  });
});

import { dragRect, intersectRect, snapZone } from '../src';
describe('zone geometry', () => {
  it('resizes, snaps and intersects', () => {
    expect(dragRect({ x: 0, y: 0, w: 100, h: 100 }, 'se', 20, -10)).toEqual({ x: 0, y: 0, w: 120, h: 90 });
    expect(dragRect({ x: 0, y: 0, w: 100, h: 100 }, 'w', 95, 0)).toEqual({ x: 90, y: 0, w: 10, h: 100 });
    expect(snapZone({ x: 3, y: 0, w: 100, h: 50 }, 'move', [0, 500], [], 5)).toEqual({ x: 0, y: 0, w: 100, h: 50 });
    expect(snapZone({ x: 0, y: 0, w: 497, h: 50 }, 'e', [0, 500], [], 5)).toEqual({ x: 0, y: 0, w: 500, h: 50 });
    expect(intersectRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: 5, w: 10, h: 10 })).toEqual({ x: 5, y: 5, w: 5, h: 5 });
    expect(intersectRect({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 10, h: 10 })).toBeNull();
  });
});

describe('share relay', () => {
  it('forwards frames from the sharer to the listed viewers only', () => {
    const r = makeRoom();
    const a = r.admin();
    const s1 = r.screen('s1', 'n1', 'k');
    r.screen('s2', 'n2', 'k');
    r.send(a, { type: 'share.start', shareId: 'sh', label: 'x' });
    r.sent.length = 0;
    r.send(a, { type: 'share.frame', shareId: 'sh', to: ['s1'], jpeg: 'AAAA' });
    r.send(s1, { type: 'share.frame', shareId: 'sh', to: ['s2'], jpeg: 'BBBB' });
    expect(r.sent.filter(([, m]) => m.type === 'share.frame')).toEqual([['s1', { type: 'share.frame', shareId: 'sh', jpeg: 'AAAA' }]]);
  });
});

import { embedBlockReason } from '../src';
describe('embed check', () => {
  const h = (o: Record<string, string>) => ({ get: (k: string) => o[k] ?? null });
  it('reads X-Frame-Options and frame-ancestors', () => {
    expect(embedBlockReason(h({ 'x-frame-options': 'SAMEORIGIN' }))).toMatch(/SAMEORIGIN/);
    expect(embedBlockReason(h({ 'content-security-policy': "default-src 'self'; frame-ancestors 'self'" }))).toMatch(/only allows/);
    expect(embedBlockReason(h({ 'content-security-policy': 'frame-ancestors *' }))).toBeNull();
    expect(embedBlockReason(h({}))).toBeNull();
  });
});

describe('server browser', () => {
  function withBrowser() {
    const calls: string[] = [];
    const conns: Conn[] = [];
    const host: RoomHost = {
      send: () => {},
      connections: () => conns,
      setMeta: () => {},
      persist: () => {},
      now: () => 1,
      browser: {
        open: (id, url, w, h) => calls.push(`open ${id} ${url} ${w}x${h}`),
        navigate: (id, url, action) => calls.push(`nav ${id} ${url ?? action}`),
        input: (id, i) => calls.push(`input ${id} ${i.kind}`),
        close: (id) => calls.push(`close ${id}`),
        watch: (id, c) => calls.push(`watch ${id} ${c}`),
      },
    };
    return { calls, conns, host };
  }

  it('opens pages, forwards input and relay requests, and reopens them after a restart', () => {
    const { calls, conns, host } = withBrowser();
    const wall = createWall('ABCDEF', 'W', 'secret', 0);
    const room = new Room(wall, host);
    const admin: Conn = { id: 'a', meta: { role: 'pending', admin: true } };
    const scr: Conn = { id: 's', meta: { role: 'pending' } };
    conns.push(admin, scr);
    const send = (c: Conn, m: unknown) => room.handle(c, JSON.stringify(m));
    send(admin, { type: 'hello', role: 'control' });
    send(scr, { type: 'hello', role: 'screen', nodeId: 'n', displayKey: 'k', viewport: vp() });
    send(admin, { type: 'browser.open', shareId: 'b1', url: 'https://example.com/' });
    expect(room.state.shares.b1).toMatchObject({ source: 'browser', connId: 'server:b1', label: 'example.com', width: 1920 });
    send(scr, { type: 'rtc', to: 'server:b1', shareId: 'b1', data: { kind: 'relay' } });
    send(scr, { type: 'browser.input', shareId: 'b1', input: { kind: 'text', text: 'x' } }); // screens cannot type
    send(admin, { type: 'browser.input', shareId: 'b1', input: { kind: 'mouse', action: 'down', x: 1, y: 2 } });
    room.browserNavigated('b1', 'https://example.com/next');
    expect(calls).toEqual(['open b1 https://example.com/ 1920x1080', 'watch b1 s', 'input b1 mouse']);
    // Restart: the page is opened again at its last address.
    calls.length = 0;
    new Room(JSON.parse(JSON.stringify(wall)), host);
    expect(calls).toEqual(['open b1 https://example.com/next 1920x1080']);
    send(admin, { type: 'share.stop', shareId: 'b1' });
    expect(calls.at(-1)).toBe('close b1');
    expect(room.state.shares.b1).toBeUndefined();
  });

  it('is refused where the server has no browser', () => {
    const r = makeRoom();
    const a = r.admin();
    r.send(a, { type: 'browser.open', shareId: 'b1', url: 'https://example.com/' });
    expect(r.room.state.shares.b1).toBeUndefined();
    expect(r.sent.at(-1)?.[1]).toMatchObject({ type: 'error' });
  });
});

describe('several windows on one PC', () => {
  it('gives every open window its own screen, and a reloaded window its old one', () => {
    const r = makeRoom();
    const w1 = r.screen('w1', 'pc', 'm0x0', vp({ innerW: 900, innerH: 600, fullscreen: false }));
    const w2 = r.screen('w2', 'pc', 'm0x0', vp({ innerW: 700, innerH: 500, fullscreen: false }));
    const w3 = r.screen('w3', 'pc', 'm0x0');
    expect([w1, w2, w3].map((c) => c.meta.displayId)).toEqual(['pc:m0x0', 'pc:m0x0-2', 'pc:m0x0-3']);
    expect(r.sent.find(([id, m]) => id === 'w2' && m.type === 'welcome')?.[1]).toMatchObject({ displayKey: 'm0x0-2' });
    expect(r.room.state.displays['pc:m0x0-2'].viewport?.innerW).toBe(700);
    // The second window reloads and asks for the key it was given.
    r.close(w2);
    const again = r.screen('w2b', 'pc', 'm0x0-2');
    expect(again.meta.displayId).toBe('pc:m0x0-2');
    expect(Object.keys(r.room.state.displays)).toHaveLength(3);
  });
});
