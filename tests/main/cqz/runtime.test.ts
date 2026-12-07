import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';

const calls = vi.hoisted(() => ({ listen: vi.fn(), close: vi.fn(), leave: vi.fn(), publish: vi.fn(), stop: vi.fn() }));

vi.mock('electron', () => ({
  clipboard: { writeText: vi.fn() },
  safeStorage: {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    decryptString: (b: Buffer) => b.toString(),
    encryptString: (s: string) => Buffer.from(s),
  },
}));
vi.mock('node:os', async (importOriginal) => ({
  ...await importOriginal<typeof import('node:os')>(),
  networkInterfaces: () => ({ eth0: [{ address: '192.168.50.41', internal: false }] }),
}));
vi.mock('../../../src/main/cqz/service', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    CqzHost: class extends EventEmitter {
      listen = calls.listen;
      close = calls.close;
      snapshotDispatches = () => [];
      prompts = { values: () => [] };
      credentials = () => ({ invites: [], access: [] });
      restoreCredentials = () => {};
    },
    CqzGuest: class extends EventEmitter {
      leave = calls.leave;
      snapshot = () => ({ phase: 'idle', roomName: '', hostName: '', error: null, history: [] });
    },
  };
});
vi.mock('../../../src/main/cqz/discovery', () => ({ advertiseCqz: calls.publish, discoverCqz: vi.fn() }));
vi.mock('../../../src/main/cqz/tls', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../../src/main/cqz/tls')>(),
  createIdentity: async () => ({ key: 'test key', cert: 'test cert', trust: 'test ca' }),
}));
import { CqzRuntime } from '../../../src/main/cqz/runtime';

beforeEach(() => {
  vi.clearAllMocks();
  calls.listen.mockResolvedValue(undefined);
  calls.close.mockResolvedValue(undefined);
  calls.publish.mockReturnValue(calls.stop);
});

it('does not listen when initially disabled, starts on enable and closes/withdraws advertising on disable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cqz-lifecycle-'));
  const rt = new CqzRuntime('host', dir, () => 'Host');
  try {
    await rt.start(false);
    expect(calls.listen).not.toHaveBeenCalled();
    expect(rt.snapshot()).toMatchObject({ role: 'host', network: 'disabled' });
    expect(await rt.command('create', { name: '不可建房' })).toMatchObject({ error: 'roomsDisabled' });
    await rt.setNetworkEnabled(true);
    expect(calls.listen).toHaveBeenCalledOnce();
    expect(calls.publish).toHaveBeenCalledOnce();
    expect(rt.snapshot()).toMatchObject({ role: 'host', network: 'online' });
    expect(await rt.command('create', { name: '前台' })).toMatchObject({ ok: true });
    await rt.setNetworkEnabled(false);
    expect(calls.stop).toHaveBeenCalledOnce();
    expect(rt.snapshot()).toMatchObject({ role: 'host', network: 'disabled', rooms: [expect.objectContaining({ name: '前台' })] });
    expect(await rt.command('create', { name: '不可建房' })).toMatchObject({ error: 'roomsDisabled' });
  } finally {
    await rt.close();
    await rm(dir, { recursive: true, force: true });
  }
});

it('disconnects the guest and blocks sending while rooms are disabled', async () => {
  const rt = new CqzRuntime('guest', '/unused-by-guest', () => 'Guest');
  await rt.start();
  await rt.setNetworkEnabled(false);
  expect(calls.leave).toHaveBeenCalledOnce();
  expect(await rt.command('send', { text: 'cannot send' })).toMatchObject({ error: 'roomsDisabled' });
  await rt.close();
});

it('does not allow user actions or overwrite saved rooms while reading storage', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cqz-load-'));
  const file = join(dir, 'cqz-desk-v2.sec');
  const first = new CqzRuntime('host', dir, () => 'Host');
  const saved = 'invalid encrypted file - do not overwrite';
  await writeFile(file, saved);
  try {
    const starting = first.start();
    expect(await first.command('create', { name: '未加载时的新房' })).toMatchObject({ error: 'roomsStarting' });
    await starting;
    expect(await first.command('create', { name: '存储损坏时的新房' })).toMatchObject({ error: 'roomsStarting' });
    await first.close();
    expect(await readFile(file, 'utf8')).toBe(saved);
    expect(calls.listen).not.toHaveBeenCalled();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps explicit ordering and the last room across a host restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cqz-order-'));
  const first = new CqzRuntime('host', dir, () => 'Host');
  const restored = new CqzRuntime('host', dir, () => 'Host');
  try {
    await first.start();
    const a = (await first.command('create', { name: '前台' })).roomId;
    const b = (await first.command('create', { name: '仓库' })).roomId;
    const c = (await first.command('create', { name: '收货' })).roomId;
    expect(await first.command('moveRoom', { roomId: c, neighborId: a, direction: -1 })).toMatchObject({ ok: false });
    expect(await first.command('moveRoom', { roomId: c, neighborId: b, direction: -1 })).toMatchObject({ ok: true });
    expect(await first.command('moveRoom', { roomId: c, neighborId: b, direction: -1 })).toMatchObject({ ok: false });
    expect(await first.command('focusRoom', { roomId: c })).toMatchObject({ ok: true });
    await first.close();
    await restored.start();
    const state = restored.snapshot();
    expect(state.role === 'host' && state.rooms.map((r) => r.id)).toEqual([a, c, b]);
    expect(state).toMatchObject({ role: 'host', lastRoomId: c });
  } finally {
    await first.close();
    await restored.close();
    await rm(dir, { recursive: true, force: true });
  }
});
