import { describe, expect, it } from 'vitest';
import { cqzLocalAction, cqzLocalReserved, type CqzLocalInput } from '../../src/shared/cqz/localKeys';
import {
  DEFAULT_CQZ_ROOM_KEYS, chooseRoomShortcut, parseRoomShortcut, readRoomKeys, roomKeyLabel, roomShortcut, switchableRooms,
} from '../../src/shared/cqz/roomKeys';
import type { DeskRoom } from '../../src/shared/cqz/desk';
import { MOD } from '../../src/shared/keys';
import { normalizeSettings } from '../../src/shared/settings';

const input: CqzLocalInput = { type: 'keyDown', code: 'KeyT', key: '†', isComposing: false, isAutoRepeat: false,
  control: false, alt: true, shift: false, meta: false };
const bindings = { text: { mods: MOD.alt, vk: 0x54 }, toggle: { mods: MOD.ctrl | MOD.shift, vk: 0x50 }, panel: 0x09 };
const context = { focused: true, capturing: false, canChat: true };

describe('CQZ application-only macOS shortcuts', () => {
  it('honors existing configured physical keys inside the focused CQZ window', () => {
    expect(cqzLocalAction(input, bindings, context)).toBe('chat');
    expect(cqzLocalAction({ ...input, control: true, shift: true, alt: false, code: 'KeyP', key: 'P' }, bindings, context)).toBe('toggle');
    expect(cqzLocalAction(input, bindings, { ...context, focused: false })).toBeNull();
    expect(cqzLocalAction(input, bindings, { ...context, canChat: false })).toBeNull();
  });
  it('does not consume composition, repeated, capture, or key-up events', () => {
    for (const patch of [{ isComposing: true }, { isAutoRepeat: true }, { key: 'Dead' }, { key: 'Process' }, { type: 'keyUp' }])
      expect(cqzLocalAction({ ...input, ...patch }, bindings, context)).toBeNull();
    expect(cqzLocalAction(input, bindings, { ...context, capturing: true })).toBeNull();
  });
  it('leaves plain Tab, system switcher, screenshot and window close alone', () => {
    const tab = { ...input, alt: false, code: 'Tab', key: 'Tab' };
    expect(cqzLocalAction(tab, bindings, context)).toBeNull();
    expect(cqzLocalAction({ ...tab, meta: true }, { ...bindings, text: { mods: MOD.win, vk: 0x09 } }, context)).toBeNull();
    expect(cqzLocalAction({ ...tab, meta: true, shift: true, code: 'Digit4' },
      { ...bindings, text: { mods: MOD.win | MOD.shift, vk: 0x34 } }, context)).toBeNull();
    expect(cqzLocalAction({ ...tab, meta: true, code: 'KeyW' },
      { ...bindings, text: { mods: MOD.win, vk: 0x57 } }, context)).toBeNull();
    expect(cqzLocalAction({ ...tab, code: 'F2', key: 'F2' }, { ...bindings, panel: 0x71 }, context)).toBe('rooms');
  });
});

it('switches rooms by direct slot or previous/next only inside the focused host workspace', () => {
  const digit = { ...input, code: 'Digit3', key: '3', alt: false, meta: true };
  const host = { ...context, canSwitchRoom: true };
  expect(cqzLocalAction(digit, bindings, host)).toEqual({ kind: 'slot', index: 2 });
  expect(cqzLocalAction({ ...digit, alt: true, code: 'ArrowLeft' }, bindings, host)).toEqual({ kind: 'step', delta: -1 });
  for (const patch of [{ control: true }, { shift: true }, { isComposing: true }, { isAutoRepeat: true }])
    expect(cqzLocalAction({ ...digit, ...patch }, bindings, host)).toBeNull();
  expect(cqzLocalAction(digit, bindings, { ...host, focused: false })).toBeNull();
  expect(cqzLocalAction(digit, bindings, context)).toBeNull();
  expect(parseRoomShortcut({ kind: 'slot', index: 9 })).toBeNull();
  expect(parseRoomShortcut({ kind: 'step', delta: 2 })).toBeNull();
});

it('uses pinned and manual order, skips closed rooms and *never* treats an empty slot as another room', () => {
  const room = (id: string, phase: DeskRoom['phase'], pinned = false): DeskRoom =>
    ({ id, phase, pinned, name: id, muted: false, epoch: 1 });
  const rooms = [room('A', 'open'), room('D', 'archived', true), room('B', 'paused', true), room('C', 'closed'), room('E', 'open')];
  expect(switchableRooms(rooms).map((r) => r.id)).toEqual(['B', 'A', 'E']);
  expect(chooseRoomShortcut(rooms, 'B', { kind: 'slot', index: 1 })?.id).toBe('A');
  expect(chooseRoomShortcut(rooms, 'A', { kind: 'slot', index: 9 })).toBeNull();
  expect(chooseRoomShortcut(rooms, 'B', { kind: 'step', delta: -1 })?.id).toBe('E');
  expect(chooseRoomShortcut(rooms, 'E', { kind: 'step', delta: 1 })?.id).toBe('B');
});

it('matches custom local chords in the main window and updates displayed slot labels', () => {
  const keys = readRoomKeys({ slotMods: MOD.ctrl | MOD.alt, previous: { mods: MOD.ctrl | MOD.alt, vk: 0x21 },
    next: { mods: MOD.ctrl | MOD.alt, vk: 0x22 } })!;
  expect(roomKeyLabel(keys, 4)).toBe('⌃⌥4');
  const host = { ...context, canSwitchRoom: true };
  const custom = { ...bindings, roomKeys: keys };
  expect(cqzLocalAction({ ...input, code: 'Digit4', key: '4', control: true }, custom, host)).toEqual({ kind: 'slot', index: 3 });
  expect(cqzLocalAction({ ...input, code: 'PageDown', key: 'PageDown', control: true }, custom, host)).toEqual({ kind: 'step', delta: 1 });
  expect(cqzLocalAction({ ...input, code: 'Digit4', key: '4', meta: true, alt: false }, custom, host)).toBeNull();
});


const macAccessibility = [
  { label: 'VoiceOver', code: 'F5', vk: 0x74, mods: MOD.win },
  { label: 'Accessibility Shortcuts', code: 'F5', vk: 0x74, mods: MOD.win | MOD.alt },
  { label: 'Invert Colors', code: 'Digit8', vk: 0x38, mods: MOD.win | MOD.alt | MOD.ctrl },
  { label: 'Increase Contrast', code: 'Period', vk: 0xbe, mods: MOD.win | MOD.alt | MOD.ctrl },
  { label: 'Decrease Contrast', code: 'Comma', vk: 0xbc, mods: MOD.win | MOD.alt | MOD.ctrl },
];

it.each(macAccessibility)('leaves $label with macOS on save and dispatch', ({ code, vk, mods }) => {
  const shortcut = { vk, mods };
  const event = { ...input, code, key: code, meta: true, shift: false, alt: Boolean(mods & MOD.alt), control: Boolean(mods & MOD.ctrl) };
  const host = { ...context, canSwitchRoom: true };
  expect.soft(cqzLocalReserved(shortcut)).toBe(true);
  for (const field of ['previous', 'next'] as const) {
    const roomKeys = { ...DEFAULT_CQZ_ROOM_KEYS, [field]: shortcut };
    expect.soft(readRoomKeys(roomKeys)).toBeNull();
    expect.soft(normalizeSettings({ cqzRoomKeys: roomKeys }).cqzRoomKeys).toEqual(DEFAULT_CQZ_ROOM_KEYS);
    expect.soft(roomShortcut(event, roomKeys)).toBeNull();
    expect.soft(cqzLocalAction(event, { ...bindings, roomKeys }, host)).toBeNull();
  }
  expect.soft(cqzLocalAction(event, { ...bindings, text: shortcut }, host)).toBeNull();
  expect.soft(cqzLocalAction(event, { ...bindings, toggle: shortcut }, host)).toBeNull();
});

it('rejects a slot modifier group if any slot is a macOS accessibility key', () => {
  const roomKeys = { ...DEFAULT_CQZ_ROOM_KEYS, slotMods: MOD.win | MOD.alt | MOD.ctrl };
  expect.soft(readRoomKeys(roomKeys)).toBeNull();
  expect.soft(normalizeSettings({ cqzRoomKeys: roomKeys }).cqzRoomKeys).toEqual(DEFAULT_CQZ_ROOM_KEYS);
  expect.soft(roomShortcut({ ...input, code: 'Digit8', control: true, meta: true }, roomKeys)).toBeNull();
  expect(roomShortcut({ ...input, code: 'Digit8', alt: false, meta: true })).toEqual({ kind: 'slot', index: 7 });
});
