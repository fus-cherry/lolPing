import { expect, it } from 'vitest';
import { CqzDesk } from '../../../src/main/cqz/desk';
import { CQZ_LIMITS, type DeskResult } from '../../../src/shared/cqz/desk';

const ok = <T>(result: DeskResult<T>): T => {
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
function fixture() {
  let now = 100_000, serial = 0;
  const desk = new CqzDesk(() => now, () => 'id-' + ++serial);
  const front = ok(desk.create('前台'));
  const back = ok(desk.create('仓库'));
  const approve = (room: typeof front, id: string, name = id) => {
    const ask = ok(desk.request(room.id, id, name));
    const member = ok(desk.decide(room.id, room.epoch, ask.id, true));
    if (!member) throw new Error('approval made no member');
    return member;
  };
  return { desk, front, back, approve, clock: (ms: number) => { now += ms; } };
}

it('creates independent simultaneous rooms; direct, selected and all never leave the chosen room', () => {
  const { desk, front, back, approve } = fixture();
  const a = approve(front, 'A'), b = approve(front, 'B'), c = approve(back, 'C');
  const audience = desk.audience(front.id)!;
  expect(ok(desk.target(audience, ['B']))).toEqual([b]);
  expect(ok(desk.target(audience, 'all'))).toEqual([a, b]);
  expect(desk.target(audience, ['C'])).toMatchObject({ ok: false, error: 'invalidTarget' });
  expect(desk.target(audience, [])).toMatchObject({ ok: false, error: 'empty' });
  expect(ok(desk.target(desk.audience(back.id)!, []))).toEqual([c]);
  expect(desk.create('　前台 ')).toMatchObject({ ok: false, error: 'duplicate' });
  expect(desk.create('前\n台')).toMatchObject({ ok: false, error: 'invalid' });
  expect(ok(desk.rename(front.id, '门店前台')).id).toEqual(front.id);
});

it('takes a room-specific snapshot and rejects changed or rotated sessions without widening it', () => {
  const { desk, front, back, approve } = fixture();
  const a = approve(front, 'A');
  const old = desk.audience(front.id)!;
  approve(front, 'B');
  const c = approve(back, 'C');
  expect(ok(desk.target(old, 'all'))).toEqual([a]);
  const last = desk.audience(front.id)!;
  desk.disconnect(front.id, a.id, a.session);
  const reopenedSession = approve(front, 'A');
  expect(reopenedSession.session).not.toBe(a.session);
  expect(desk.target(last, 'all')).toMatchObject({ ok: false, error: 'stale' });
  desk.phase(front.id, 'closed');
  expect(desk.target(old, 'all')).toMatchObject({ ok: false, error: 'stale' });
  expect(ok(desk.target(desk.audience(back.id)!, []))).toEqual([c]);
});

it('approves only the original request once and rejects withdrawn and expired requests', () => {
  const { desk, front, back, clock } = fixture();
  const c = ok(desk.request(back.id, 'C', 'Same name'));
  const d = ok(desk.request(front.id, 'D', 'Same name'));
  expect(desk.decide(front.id, front.epoch, c.id, true)).toMatchObject({ ok: false, error: 'stale' });
  expect(ok(desk.decide(back.id, back.epoch, c.id, true))?.roomId).toBe(back.id);
  expect(desk.decide(back.id, back.epoch, c.id, true)).toMatchObject({ ok: false, error: 'stale' });
  expect(desk.withdraw(front.id, 'C', d.id)).toBe(false);
  expect(desk.withdraw(front.id, 'D', d.id)).toBe(true);
  expect(desk.decide(front.id, front.epoch, d.id, true)).toMatchObject({ ok: false, error: 'stale' });
  const e = ok(desk.request(front.id, 'E', 'E'));
  clock(CQZ_LIMITS.requestMs);
  expect(desk.decide(front.id, front.epoch, e.id, true)).toMatchObject({ ok: false, error: 'stale' });
  expect(desk.snapshot().inbox).toContainEqual(expect.objectContaining({ id: e.id, request: expect.objectContaining({ phase: 'expired' }) }));
});

it('routes quick replies and read actions to the event source without conflating read and task state', () => {
  const { desk, front, back, approve } = fixture();
  const sameFront = approve(front, 'same-device'), sameBack = approve(back, 'same-device');
  const fromBack = ok(desk.receive(back.id, sameBack.id, sameBack.session, 1, '货到了'));
  expect(desk.receive(front.id, sameFront.id, sameBack.session, 2, 'forged room')).toMatchObject({ ok: false, error: 'stale' });
  expect(desk.receive(back.id, sameBack.id, sameBack.session, 1, 'duplicate')).toMatchObject({ ok: false, error: 'duplicate' });
  desk.setTask(fromBack, true);
  const newer = ok(desk.receive(back.id, sameBack.id, sameBack.session, 2, '还没卸货'));
  expect(desk.read(front.id, [fromBack])).toBe(0);
  expect(desk.read(back.id, [fromBack])).toBe(1);
  expect(ok(desk.replyTo(fromBack))).toEqual(sameBack);
  expect(desk.snapshot().inbox).toContainEqual(expect.objectContaining({ id: fromBack, unread: false, task: true }));
  expect(desk.snapshot().inbox).toContainEqual(expect.objectContaining({ id: newer, unread: true }));
  expect(desk.target(desk.audience(front.id)!, [])).toEqual({ ok: true, value: [sameFront] });
});

it('bulk pause does not disconnect members or touch unselected rooms', () => {
  const { desk, front, back, approve } = fixture();
  const a = approve(front, 'A'), c = approve(back, 'C');
  const pending = ok(desk.request(front.id, 'B', 'B'));
  expect(desk.bulk([front.id, 'missing'], 'pauseJoins')).toEqual({ [front.id]: true, missing: false });
  expect(desk.request(front.id, 'D', 'D')).toMatchObject({ ok: false, error: 'roomPaused' });
  expect(desk.decide(front.id, front.epoch, pending.id, true)).toMatchObject({ ok: false, error: 'stale' });
  expect(ok(desk.target(desk.audience(front.id)!, []))).toEqual([a]);
  expect(ok(desk.target(desk.audience(back.id)!, []))).toEqual([c]);
  expect(desk.snapshot().rooms.find((r) => r.id === back.id)?.phase).toBe('open');
});

it('deletes only a confirmed matching archive, including its history and members', () => {
  const desk = new CqzDesk();
  const a = desk.create('前台'), b = desk.create('仓库');
  if (!a.ok || !b.ok) throw new Error('setup');
  for (const r of [a.value, b.value]) {
    const req = desk.request(r.id, 'same-actor', '测试');
    if (!req.ok) throw new Error('request');
    const m = desk.decide(r.id, r.epoch, req.value.id, true);
    if (!m.ok || !m.value) throw new Error('member');
    expect(desk.receive(r.id, m.value.id, m.value.session, 1, r.name).ok).toBe(true);
  }
  expect(desk.deleteArchived(a.value.id, a.value.epoch)).toBe(false);
  expect(desk.phase(a.value.id, 'closed').ok).toBe(true);
  const archive = desk.phase(a.value.id, 'archived');
  if (!archive.ok) throw new Error('archive');
  expect(desk.history().inbox.map((x) => x.roomId)).toContain(a.value.id);
  expect(desk.deleteArchived(a.value.id, archive.value.epoch - 1)).toBe(false);
  expect(desk.deleteArchived(a.value.id, archive.value.epoch)).toBe(true);
  expect(desk.deleteArchived(a.value.id, archive.value.epoch)).toBe(false);
  const after = desk.snapshot();
  expect(after.rooms.map((r) => r.id)).toEqual([b.value.id]);
  expect(after.members.map((m) => m.roomId)).toEqual([b.value.id]);
  expect(after.inbox.every((e) => e.roomId === b.value.id)).toBe(true);
});

it('keeps per-room alert policy independent of access, and manual moves inside the pin group', () => {
  const d = new CqzDesk();
  const a = d.create('前台'), b = d.create('仓库'), c = d.create('收货');
  if (!a.ok || !b.ok || !c.ok) throw new Error('create rooms');
  expect(d.bulk([a.value.id, c.value.id], 'pin')).toEqual({ [a.value.id]: true, [c.value.id]: true });
  expect(d.move(c.value.id, b.value.id, -1)).toBe(false);
  expect(d.move(c.value.id, a.value.id, -1)).toBe(true);
  expect(d.alerts(c.value.id, 'tasks')).toBe(true);
  expect(d.alerts(b.value.id, 'mute')).toBe(true);
  expect(d.request(c.value.id, 'task-guest', 'Test').ok).toBe(true);
  expect(d.request(b.value.id, 'muted-guest', 'Test').ok).toBe(true);
  const restored = new CqzDesk();
  restored.restoreRooms(d.history().rooms);
  expect(restored.snapshot().rooms).toMatchObject([
    { id: c.value.id, pinned: true, onlyTasks: true, phase: 'open' },
    { id: b.value.id, pinned: false, muted: true, phase: 'open' },
    { id: a.value.id, pinned: true, muted: false, phase: 'open' },
  ]);
});
