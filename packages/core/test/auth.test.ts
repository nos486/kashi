import { describe, expect, it } from 'vitest';
import { Auth, bearer, createAuth, createWall, Room, type Conn, type ServerMessage } from '../src';

describe('auth', () => {
  it('logs in with the default admin and changes the password', async () => {
    let saved = 0;
    const auth = new Auth(await createAuth(), () => void saved++);
    expect(auth.me()).toEqual({ username: 'admin', defaultPassword: true });
    await expect(auth.login('admin', 'nope')).rejects.toThrow('Wrong username or password');
    const { session } = await auth.login('admin', 'admin');
    expect(auth.check(session)).toBe(true);
    expect(auth.check('other')).toBe(false);

    const other = (await auth.login('admin', 'admin')).session;
    await expect(auth.change(session, 'bad', 'boss', 'secret1')).rejects.toThrow('Current password is wrong');
    expect(await auth.change(session, 'admin', 'boss', 'secret1')).toEqual({ username: 'boss', defaultPassword: false });
    expect(auth.check(session)).toBe(true);
    expect(auth.check(other)).toBe(false); // other sessions end on password change
    await expect(auth.login('admin', 'admin')).rejects.toThrow();
    expect((await auth.login('boss', 'secret1')).username).toBe('boss');
    await auth.logout(session);
    expect(auth.check(session)).toBe(false);
    expect(saved).toBeGreaterThan(3);
  });

  it('expires sessions', async () => {
    let now = 0;
    const auth = new Auth(await createAuth(), () => {}, () => now);
    const { session } = await auth.login('admin', 'admin');
    now += 31 * 24 * 3600 * 1000;
    expect(auth.check(session)).toBe(false);
  });

  it('parses bearer headers', () => {
    expect(bearer('Bearer abc')).toBe('abc');
    expect(bearer('Basic abc')).toBeNull();
    expect(bearer(null)).toBeNull();
  });

  it('lets an admin socket control a wall without the owner token', () => {
    const sent: ServerMessage[] = [];
    const conns: Conn[] = [];
    const room = new Room(createWall('ABCDEF', '', 'tok', 0), {
      send: (_c, m) => sent.push(m), connections: () => conns, setMeta: () => {}, persist: () => {}, now: () => 0,
    });
    const anon: Conn = { id: 'a', meta: { role: 'pending' } };
    room.handle(anon, JSON.stringify({ type: 'hello', role: 'control' }));
    expect(sent.at(-1)).toMatchObject({ type: 'error', fatal: true });
    const admin: Conn = { id: 'b', meta: { role: 'pending', admin: true } };
    room.handle(admin, JSON.stringify({ type: 'hello', role: 'control' }));
    expect(sent.at(-1)).toMatchObject({ type: 'welcome', role: 'control' });
  });
});
