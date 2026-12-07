// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { Desk } from '../../src/renderer/settings/cqz/Desk';
import { CqzDesk } from '../../src/main/cqz/desk';
import type { CqzDeskApi, CqzDeskReply, CqzDeskState, DeskResult } from '../../src/shared/cqz/desk';

const good = <T>(result: DeskResult<T>): T => {
  if (!result.ok) throw new Error(result.error);
  return result.value;
};
afterEach(() => vi.unstubAllGlobals());
const pick = (root: HTMLElement, name: string): HTMLButtonElement => {
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent === name);
  if (!button) throw new Error('Cannot find ' + name + ': ' + root.textContent);
  return button;
};
async function type(input: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> {
  const prototype = input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

it('shows host create, preserves the front-room draft while managing a warehouse request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = document.createElement('div'); document.body.append(root);
  const ui = createRoot(root);
  const desk = new CqzDesk();
  const front = good(desk.create('前台')), back = good(desk.create('仓库'));
  const c = good(desk.request(back.id, 'C', '小王'));
  const d = good(desk.request(back.id, 'D', '小林'));
  const m = good(desk.decide(back.id, back.epoch, d.id, true))!;
  const first = good(desk.receive(back.id, m.id, m.session, 1, '货到了'));
  desk.setTask(first, true);
  const stale = good(desk.request(back.id, 'X', '已撤回的申请'));
  const untouched = good(desk.request(back.id, 'Y', '下一行申请'));
  const replies: { room: string; text: string }[] = [];
  const draw = () => {
    const state: CqzDeskState = { role: 'host', network: 'online', sends: [], ...desk.snapshot() };
    ui.render(createElement(Desk, { state, api, zh: true }));
  };
  const api: CqzDeskApi = {
    state: async () => null, onState: () => () => {},
    command: async (action, args): Promise<CqzDeskReply> => {
      if (action === 'decide') {
        // The click can race with a cancellation pushed by the other device.
        if (args?.eventId === stale.id) desk.withdraw(back.id, stale.actorId, stale.id);
        return { ok: desk.decide(String(args?.roomId), Number(args?.roomEpoch), String(args?.eventId), !!args?.approve).ok };
      }
      if (action === 'reply') {
        const target = desk.replyTo(String(args?.eventId));
        if (!target.ok) return { ok: false };
        replies.push({ room: target.value.roomId, text: String(args?.text) });
        return { ok: true };
      }
      return { ok: false };
    },
  };
  desk.on('state', draw);
  try {
    await act(async () => draw());
    expect(pick(root, '＋ 新建房间')).toBeTruthy();
    await type(root.querySelector('textarea')!, '前台保留的草稿');
    root.querySelector('textarea')!.setSelectionRange(2, 4);
    const inbox = [...root.querySelectorAll('button')].find((b) => /^收件台/.test(b.textContent ?? ''))!;
    await act(async () => inbox.click());
    const staleRow = document.getElementById('cqz-event-' + stale.id)!;
    await act(async () => pick(staleRow, '批准').click());
    expect(desk.snapshot().members.some((m) => m.id === stale.actorId)).toBe(false);
    expect(desk.snapshot().inbox).toContainEqual(expect.objectContaining({ id: untouched.id,
      request: expect.objectContaining({ phase: 'pending' }),
    }));
    const requestRow = document.getElementById('cqz-event-' + c.id)!;
    expect(requestRow.textContent).toContain('仓库 · 小王');
    await act(async () => pick(requestRow, '批准').click());
    expect(desk.snapshot().members.find((v) => v.id === 'C')?.roomId).toBe(back.id);
    const msg = document.getElementById('cqz-event-' + first)!;
    await act(async () => pick(msg, '回复').click());
    await type(msg.querySelector('textarea')!, '收到仓库消息');
    await act(async () => pick(msg, '发送回复').click());
    expect(replies).toEqual([{ room: back.id, text: '收到仓库消息' }]);
    await act(async () => pick(root, '房间概览').click());
    expect(root.querySelector('button[aria-current="page"]')?.textContent).toContain('前台');
    // Wait for the explicit return-to-editor focus tick.
    await act(async () => { await new Promise((resolve) => window.requestAnimationFrame(resolve)); });
    expect(root.querySelector('textarea')?.value).toBe('前台保留的草稿');
    expect(root.querySelector('textarea')?.selectionStart).toBe(2);
    expect(root.querySelector('textarea')?.selectionEnd).toBe(4);
    expect(desk.snapshot().members.filter((v) => v.roomId === front.id)).toHaveLength(0);
  } finally {
    await act(async () => ui.unmount());
    desk.removeAllListeners();
    root.remove();
  }
});

it('guest starts at Join and is never given host controls', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const mount = document.createElement('div'); document.body.append(mount);
  const root = createRoot(mount);
  const api: CqzDeskApi = { state: async () => null, onState: () => () => {}, command: async () => ({ ok: true }) };
  try {
    await act(async () => root.render(createElement(Desk, { zh: true, api, state: {
      role: 'guest', guest: { phase: 'idle', roomName: '', hostName: '', error: null, history: [] },
    }})));
    expect(pick(mount, '加入房间')).toBeTruthy();
    expect(mount.textContent).not.toContain('新建房间');
    expect(mount.textContent).not.toContain('收件台');
  } finally {
    await act(async () => root.unmount());
    mount.remove();
  }
});

it('keeps newer text if a prior direct send finishes after more typing', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = document.createElement('div'); document.body.append(root);
  const ui = createRoot(root);
  const desk = new CqzDesk();
  const room = good(desk.create('前台'));
  const ask = good(desk.request(room.id, 'A', '顾客甲'));
  good(desk.decide(room.id, room.epoch, ask.id, true));
  let finish: ((r: CqzDeskReply) => void) | undefined;
  const command = vi.fn(async (kind: string) => {
    if (kind === 'begin') return { ok: true, draft: { id: 'snapshot', audience: desk.audience(room.id)! } };
    if (kind === 'dispatch') return new Promise<CqzDeskReply>((resolve) => { finish = resolve; });
    return { ok: true };
  });
  const api: CqzDeskApi = { state: async () => null, onState: () => () => {}, command };
  const state: CqzDeskState = { role: 'host', network: 'online', sends: [], ...desk.snapshot() };
  try {
    await act(async () => ui.render(createElement(Desk, { state, api, zh: true })));
    const input = root.querySelector('textarea')!;
    await type(input, '先发送这条');
    await act(async () => pick(root, '直接发送给 顾客甲').click());
    expect(command).toHaveBeenCalledWith('dispatch', { roomId: room.id, draftId: 'snapshot', text: '先发送这条', selection: [] });
    expect(finish).toBeDefined();
    await type(root.querySelector('textarea')!, '新写的不能丢');
    await act(async () => finish?.({ ok: true }));
    expect(root.querySelector('textarea')?.value).toBe('新写的不能丢');
  } finally {
    await act(async () => ui.unmount());
    root.remove();
  }
});

it('restores the last room, scopes failed delivery retries, and requires archive deletion confirmation', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = document.createElement('div'); document.body.append(root);
  const ui = createRoot(root);
  const desk = new CqzDesk();
  const front = good(desk.create('前台'));
  const back = good(desk.create('仓库'));
  good(desk.phase(back.id, 'closed'));
  const archived = good(desk.phase(back.id, 'archived'));
  const command = vi.fn(async (): Promise<CqzDeskReply> => ({ ok: true }));
  const api: CqzDeskApi = { command, state: async () => null, onState: () => () => {} };
  const state: CqzDeskState = { role: 'host', network: 'online', ...desk.snapshot(), lastRoomId: back.id,
    sends: [{ id: 'different-room-delivery', roomId: front.id, text: '只重试前台消息',
      recipients: { A: 'unconfirmed', B: 'delivered' } }] };
  try {
    await act(async () => ui.render(createElement(Desk, { state, api, zh: true })));
    expect(root.querySelector('[aria-current="page"]')?.textContent).toContain('仓库');
    await act(async () => pick(root, '删除已归档房间').click());
    const dialog = root.querySelector<HTMLElement>('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain('仓库');
    expect(command).not.toHaveBeenCalledWith('deleteArchived', expect.anything());
    await act(async () => pick(dialog, '取消').click());
    expect(command).not.toHaveBeenCalledWith('deleteArchived', expect.anything());
    await act(async () => pick(root, '删除已归档房间').click());
    await act(async () => pick(root.querySelector<HTMLElement>('[role="alertdialog"]')!, '确认').click());
    expect(command).toHaveBeenCalledWith('deleteArchived', { roomId: back.id, epoch: archived.epoch });
    const inbox = [...root.querySelectorAll('button')].find((button) => button.textContent?.startsWith('收件台'))!;
    await act(async () => inbox.click());
    expect(root.textContent).toContain('前台 · 发送未确认');
    await act(async () => pick(root, '仅重试未确认对象').click());
    expect(command).toHaveBeenCalledWith('retryMessage', { roomId: front.id, messageId: 'different-room-delivery' });
  } finally {
    await act(async () => ui.unmount());
    root.remove();
  }
});

it('uses the focused room search to pick a room without treating IME Enter as a choice', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const root = document.createElement('div'); document.body.append(root);
  const ui = createRoot(root);
  const desk = new CqzDesk();
  const front = good(desk.create('前台')), back = good(desk.create('仓库'));
  const command = vi.fn(async (): Promise<CqzDeskReply> => ({ ok: true }));
  const api: CqzDeskApi = { command, state: async () => null, onState: () => () => {} };
  const state: CqzDeskState = { role: 'host', network: 'online', sends: [], ...desk.snapshot() };
  const press = async (el: HTMLElement, key: string, options: KeyboardEventInit = {}) => {
    await act(async () => { el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options })); });
  };
  try {
    await act(async () => ui.render(createElement(Desk, { state, api, zh: true })));
    await press(root.querySelector('textarea')!, 'k', { metaKey: true, code: 'KeyK' });
    const search = root.querySelector<HTMLInputElement>('input[aria-label="搜索房间或成员"]')!;
    expect(document.activeElement).toBe(search);
    await press(search, 'ArrowDown');
    expect(document.activeElement).toBe(root.querySelector('button[data-room-choice="' + front.id + '"]'));
    await press(document.activeElement as HTMLElement, 'ArrowUp');
    expect(document.activeElement).toBe(search);
    await type(search, '仓');
    await press(search, 'Enter', { isComposing: true });
    expect(command).toHaveBeenLastCalledWith('focusRoom', { roomId: front.id });
    await press(search, 'Enter');
    expect(root.querySelector('button[aria-current="page"]')?.getAttribute('data-room-choice')).toBe(back.id);
    expect(command).toHaveBeenLastCalledWith('focusRoom', { roomId: back.id });
  } finally {
    await act(async () => ui.unmount());
    root.remove();
  }
});
