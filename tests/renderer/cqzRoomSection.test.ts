// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { CqzState } from '../../src/shared/lanRecipients';
import type { RoomState } from '../../src/shared/room';
import { strings } from '../../src/shared/i18n';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';

it('lets the host explicitly select the sole remaining signal recipient after removing the previous one', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const t = strings('en');
  const a = { id: 'A', name: 'Guest A', invite: null, online: true, signals: true, signalEligible: true };
  const b = { ...a, id: 'B', name: 'Guest B', signals: false };
  let state: CqzState = { role: 'host', pairs: [a, b] };
  let push: ((next: CqzState) => void) | undefined;
  const room: RoomState = {
    phase: 'idle', code: null, members: [], lan: 'off', internet: 'off', lonely: false, clockSkew: false, displays: [],
  };
  const cqz = vi.fn(async (action: string, id?: string) => {
    if (action === 'remove') state = { ...state, pairs: state.pairs.filter((p) => p.id !== id) };
    if (action === 'signal') state = { ...state, pairs: state.pairs.map((p) => ({ ...p, signals: p.id === id })) };
    if (action !== 'get') push?.(state);
    return state;
  });
  vi.stubGlobal('settingsApi', {
    cqz, onCqz: (listener: typeof push) => { push = listener; return () => { push = undefined; }; },
    getRoom: async () => room, onRoom: () => () => {}, setCapturing: async () => {},
  });
  const mount = document.createElement('div');
  document.body.append(mount);
  const root = createRoot(mount);
  const button = (name: string) => [...mount.querySelectorAll('button')].find((node) => node.textContent === name);
  try {
    const { RoomSection } = await import('../../src/renderer/settings/components/RoomSection');
    await act(async () => { root.render(createElement(RoomSection, { settings: DEFAULT_SETTINGS, update: vi.fn(), lengthUnit: 'px' })); });
    const leaveA = [...mount.querySelectorAll('button')]
      .find((node) => node.textContent === t.roomLeave && node.closest('.card')?.textContent?.includes(a.name));
    expect(leaveA).toBeDefined();
    await act(async () => { leaveA?.click(); });
    expect(mount.textContent).not.toContain(t.cqzSignalTarget);
    const switchToB = button(t.cqzUseForSignals);
    expect(switchToB).toBeDefined();
    expect(switchToB?.closest('.card')?.textContent).toContain(b.name);
    await act(async () => { switchToB?.click(); });
    expect(cqz).toHaveBeenLastCalledWith('signal', 'B');
    expect(mount.textContent).toContain(t.cqzSignalTarget);
    expect(button(t.cqzUseForSignals)).toBeUndefined();
  } finally {
    await act(async () => { root.unmount(); });
    mount.remove();
    vi.unstubAllGlobals();
  }
});
