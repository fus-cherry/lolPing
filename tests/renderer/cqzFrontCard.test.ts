// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import type { CqzDeskApi, CqzDeskState } from '../../src/shared/cqz/desk';
import { DEFAULT_CQZ_ROOM_KEYS } from '../../src/shared/cqz/roomKeys';
import { strings } from '../../src/shared/i18n';
import { FrontCard } from '../../src/renderer/settings/cqz/FrontCard';
import { TextContext } from '../../src/renderer/settings/text';

afterEach(() => vi.unstubAllGlobals());

it('keeps the V2 management desk off the original-style room page until requested', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const node = document.createElement('div');
  document.body.append(node);
  const root = createRoot(node);
  const command = vi.fn<CqzDeskApi['command']>(async () => ({ ok: true }));
  const api: CqzDeskApi = { command, state: async () => null, onState: () => () => {} };
  const state: CqzDeskState = {
    role: 'host', network: 'online', lastRoomId: 'front',
    rooms: [{ id: 'front', name: '前台', phase: 'open', epoch: 1, pinned: false, muted: false }],
    members: [{ id: 'A', roomId: 'front', name: '小王', phase: 'online', session: 'S1' }],
    inbox: [], sends: [],
  };
  const draw = (value: CqzDeskState) => act(async () => root.render(createElement(TextContext.Provider,
    { value: strings('zh-CN', 'mac') }, createElement(FrontCard, { state: value, api, roomKeys: DEFAULT_CQZ_ROOM_KEYS }))));
  const advanced = () => node.querySelector('.cqzDesk')?.parentElement;
  const button = (name: string) => [...node.querySelectorAll('button')].find((el) => el.textContent === name);
  try {
    await draw(state);
    expect(node.querySelector('.card.roomJoin')).not.toBeNull();
    expect(advanced()?.hidden).toBe(true);
    await act(async () => button('复制邀请')?.click());
    expect(command).toHaveBeenCalledWith('invite', { roomId: 'front' });
    await draw({ ...state, navigation: { id: 'switch', view: 'rooms', roomId: 'front' } });
    expect(advanced()?.hidden).toBe(true);
    await act(async () => button('房间管理')?.click());
    expect(advanced()?.hidden).toBe(false);
    await act(async () => button('收起详情')?.click());
    expect(advanced()?.hidden).toBe(true);
    await draw({ ...state, navigation: { id: 'action', view: 'inbox' } });
    expect(advanced()?.hidden).toBe(false);
  } finally { await act(async () => root.unmount()); node.remove(); }
});
