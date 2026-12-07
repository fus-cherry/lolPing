import { expect, it } from 'vitest';
import { CqzDesk } from '../../../src/main/cqz/desk';
import { CqzHost, CqzGuest } from '../../../src/main/cqz/service';
import { createIdentity, makeInvite, parseInvite } from '../../../src/main/cqz/tls';

const until = async (check: () => boolean) => {
  const deadline = Date.now() + 4500;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition timed out');
    await new Promise((r) => setTimeout(r, 15));
  }
};

it('admits multiple guests on one room invite while routing another room in parallel', async () => {
  const desk = new CqzDesk();
  const host = new CqzHost(desk, () => 'Host', true);
  const front = desk.create('前台'), back = desk.create('仓库');
  if (!front.ok || !back.ok) throw new Error('rooms unavailable');
  const F = front.value, B = back.value;
  const a = new CqzGuest(() => 'A', true), b = new CqzGuest(() => 'B', true), c = new CqzGuest(() => 'C', true);
  const wrongHost = new CqzGuest(() => 'invalidTLS', true);
  try {
    const id = await createIdentity();
    await host.listen('127.0.0.1', id);
    const f = host.invite(F.id)!, w = host.invite(B.id)!;
    expect(f).toMatch(/^CQZ2-/);
    expect(f).not.toBe(w);
    expect(host.invite(F.id)).toBe(f);
    expect(parseInvite(f)).toBeNull(); // never allow loopback in production invitation routes
    expect(a.join(f) && b.join(f) && c.join(w)).toBe(true);
    expect(a.join(w)).toBe(false);
    await until(() => [a, b, c].every((g) => g.snapshot().phase === 'waiting'));
    expect(a.send('not approved')).toBe(false);
    for (const row of desk.snapshot().inbox) {
      if (row.kind !== 'join') continue;
      expect(host.decide(row.roomId, row.request.roomEpoch, row.id, true)).toBe(true);
      expect(host.decide(row.roomId, row.request.roomEpoch, row.id, true)).toBe(false);
    }
    await until(() => [a, b, c].every((g) => g.snapshot().phase === 'online'));
    expect(await Promise.all([a, b, c].map((g) => g.snapshot().roomName))).toEqual(['前台', '前台', '仓库']);
    const targetA = desk.snapshot().members.find((x) => x.name === 'A')!;
    const targetC = desk.snapshot().members.find((x) => x.name === 'C')!;
    expect(host.ask(targetA, 'ready', '前台准备好了吗')).toBe(true);
    expect(host.ask(targetC, 'confirm', '仓库收到吗')).toBe(true);
    await until(() => a.prompts.values().length === 1 && c.prompts.values().length === 1);
    const promptA = a.prompts.values()[0];
    const promptC = c.prompts.values()[0];
    expect(b.prompts.values()).toHaveLength(0);
    expect(c.answer(promptA.id, false)).toBe(false);
    expect(a.answer(promptA.id, true)).toBe(true);
    expect(c.answer(promptC.id, false)).toBe(true);
    await until(() => host.prompts.get(promptA.id)?.phase === 'accepted' && host.prompts.get(promptC.id)?.phase === 'declined');
    expect(a.ask('vote', '前台的投票')).toBe(true);
    await until(() => host.prompts.values().some((p) => p.direction === 'in'));
    const vote = host.prompts.values().find((p) => p.direction === 'in')!;
    expect(host.answer(vote.id, B.id, true)).toBe(false);
    expect(host.answer(vote.id, F.id, false)).toBe(true);
    await until(() => a.prompts.get(vote.id)?.phase === 'declined');

    const signal = { kind: 'ping' as const, id: 'push' as const, d: 1, x: .5, y: .5 };
    let countA = 0, countB = 0, countC = 0, hostSignals = 0;
    a.on('signal', () => countA++);
    b.on('signal', () => countB++);
    c.on('signal', () => countC++);
    host.on('signal', () => hostSignals++);
    expect(host.sendSignal(targetA, signal)).toBe(true);
    expect(c.sendSignal(signal)).toBe(true);
    await until(() => countA === 1 && hostSignals === 1);
    expect([countB, countC]).toEqual([0, 0]);
    expect(host.dispatch(desk.audience(F.id)!, [targetA.id], '只发 A')).toBeTruthy();
    const group = host.dispatch(desk.audience(F.id)!, 'all', '前台群发')!;
    await until(() => Object.values(host.dispatches.get(group.id)!.recipients).every((state) => state === 'delivered'));
    expect(a.snapshot().history.map((r) => r.text)).toEqual(['只发 A', '前台群发']);
    expect(b.snapshot().history.map((r) => r.text)).toEqual(['前台群发']);
    expect(c.snapshot().history).toHaveLength(0);
    expect(c.send('仓库到了')).toBe(true);
    await until(() => c.snapshot().history[0]?.state === 'delivered');
    const source = desk.snapshot().inbox.find((e) => e.kind === 'message');
    expect(source?.roomId).toBe(B.id);
    const reply = host.reply(source!.id, '只回复仓库')!;
    await until(() => Object.values(host.dispatches.get(reply.id)!.recipients).every((state) => state === 'delivered'));
    expect(c.snapshot().history.map((r) => r.text)).toEqual(['仓库到了', '只回复仓库']);
    expect(a.snapshot().history).toHaveLength(2);
    expect(host.phase(F.id, 'closed')).toBe(true);
    await until(() => a.snapshot().phase === 'rejected' && b.snapshot().phase === 'rejected');
    expect(c.snapshot().phase).toBe('online');
    expect(host.dispatch(desk.audience(B.id)!, [], '仓库还在线')).toBeTruthy();

    const p = parseInvite(w, true)!;
    expect(wrongHost.join(makeInvite({ ...p, cert: (await createIdentity()).trust }))).toBe(true);
    await until(() => wrongHost.snapshot().phase === 'error');
    expect(desk.snapshot().members.map((m) => m.name)).not.toContain('invalidTLS');
    const oldRoomC = desk.audience(B.id)!;
    await host.close();
    await until(() => c.snapshot().phase === 'disconnected');
    await host.listen('127.0.0.1', id, p.port);
    expect(c.reconnect()).toBe(true);
    await until(() => c.snapshot().phase === 'online');
    expect(c.snapshot().roomName).toBe('仓库');
    expect(host.dispatch(oldRoomC, [], '过期草稿')).toBeNull();
    expect(c.send('重连成功')).toBe(true);
    await until(() => c.snapshot().history.some((r) => r.text === '重连成功' && r.state === 'delivered'));
  } finally {
    for (const guest of [a, b, c, wrongHost]) guest.leave();
    await host.close();
  }
}, 20_000);
