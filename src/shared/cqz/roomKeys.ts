import type { DeskRoom } from './desk';

import { codeToVk, HOTKEY_PRIMARY_MODS, hotkeyLabel, MOD, type Hotkey } from '../keys';

export type RoomShortcut = { kind: 'slot'; index: number } | { kind: 'step'; delta: -1 | 1 };
export type CqzRoomKeys = { slotMods: number; previous: Hotkey; next: Hotkey };
export const DEFAULT_CQZ_ROOM_KEYS: Readonly<CqzRoomKeys> = {
  slotMods: MOD.win, previous: { mods: MOD.win | MOD.alt, vk: 0x25 }, next: { mods: MOD.win | MOD.alt, vk: 0x27 },
};
type RoomKey = { code: string; meta: boolean; alt: boolean; shift: boolean; control: boolean };
const modsOf = (key: RoomKey) => (key.meta ? MOD.win : 0) | (key.alt ? MOD.alt : 0) | (key.shift ? MOD.shift : 0) | (key.control ? MOD.ctrl : 0);
const equals = (a: Hotkey, b: Hotkey) => a.mods === b.mods && a.vk === b.vk;
const roomDigit = (vk: number) => vk >= 0x31 && vk <= 0x39;
const controlEditing = new Set('ABDEFHKNPTUVWY'.split('').map((key) => key.charCodeAt(0)));
const systemCommand = new Set([0x09, 0x20, 0x1b, 0xc0, 0xbc, ...'QWHMKXCVAZF'.split('').map((key) => key.charCodeAt(0))]);

export function cqzSystemReserved(binding: Hotkey): boolean {
  const { mods, vk } = binding;
  // Apple’s VoiceOver toggle, Accessibility Shortcuts panel, and optional display shortcuts.
  if (vk === 0x74 && (mods === MOD.win || mods === (MOD.win | MOD.alt))) return true;
  if (mods === (MOD.ctrl | MOD.alt | MOD.win) && [0x38, 0xbc, 0xbe].includes(vk)) return true;
  return ((mods & MOD.win) !== 0 && (systemCommand.has(vk) ||
    ((mods & MOD.shift) !== 0 && vk >= 0x33 && vk <= 0x35))) ||
    (mods === MOD.ctrl && ([0x20, 0x25, 0x26, 0x27, 0x28].includes(vk) || (vk >= 0x70 && vk <= 0x79)));
}

const roomReserved = (binding: Hotkey): boolean => cqzSystemReserved(binding)
  || [0x08, 0x09, 0x0d, 0x1b, 0x20].includes(binding.vk)
  || (binding.mods === MOD.ctrl && (controlEditing.has(binding.vk) || roomDigit(binding.vk)));

export function roomShortcut(key: RoomKey, bindings: Readonly<CqzRoomKeys> = DEFAULT_CQZ_ROOM_KEYS): RoomShortcut | null {
  const vk = codeToVk(key.code);
  if (vk === null) return null;
  const pair = { vk, mods: modsOf(key) };
  // Do not dispatch a reserved chord even from an old or stale settings snapshot.
  if (roomReserved(pair)) return null;
  if (equals(pair, bindings.previous)) return { kind: 'step', delta: -1 };
  if (equals(pair, bindings.next)) return { kind: 'step', delta: 1 };
  return pair.mods === bindings.slotMods && roomDigit(vk) ? { kind: 'slot', index: vk - 0x31 } : null;
}

export function roomKeyUsed(binding: Hotkey, keys: Readonly<CqzRoomKeys>): boolean {
  return equals(binding, keys.previous) || equals(binding, keys.next) || (roomDigit(binding.vk) && binding.mods === keys.slotMods);
}

export function roomKeyLabel(keys: Readonly<CqzRoomKeys>, slot: number): string {
  return hotkeyLabel({ mods: keys.slotMods, vk: 0x30 + slot }, 'mac');
}

const asRecord = (raw: unknown): Record<string, unknown> | null => raw !== null && typeof raw === 'object' && !Array.isArray(raw)
  ? raw as Record<string, unknown> : null;
const validMods = (m: unknown): m is number => typeof m === 'number' && Number.isInteger(m) && m > 0 && m <= 15 && (m & HOTKEY_PRIMARY_MODS) !== 0;
function readStep(raw: unknown): Hotkey | null {
  const key = asRecord(raw);
  if (!key || !validMods(key.mods) || typeof key.vk !== 'number' || !Number.isInteger(key.vk) || key.vk < 1 || key.vk > 254)
    return null;
  // Bare Option combinations do text navigation, accents and symbols in the composer.
  if ((key.mods & (MOD.win | MOD.ctrl)) === 0) return null;
  return { mods: key.mods, vk: key.vk };
}

export function readRoomKeys(raw: unknown, other: readonly Hotkey[] = []): CqzRoomKeys | null {
  const obj = asRecord(raw);
  if (!obj || !validMods(obj.slotMods) || (obj.slotMods & (MOD.win | MOD.ctrl)) === 0) return null;
  const previous = readStep(obj.previous), next = readStep(obj.next);
  if (!previous || !next) return null;
  const keys = { slotMods: obj.slotMods, previous, next };
  if (equals(previous, next) ||
    [previous, next].some((key) => roomReserved(key) || (key.mods === keys.slotMods && roomDigit(key.vk))) ||
    Array.from({ length: 9 }, (_, i) => ({ mods: keys.slotMods, vk: i + 0x31 })).some(roomReserved) ||
    other.some((key) => roomKeyUsed(key, keys))) return null;
  return keys;
}

export function parseRoomShortcut(raw: unknown): RoomShortcut | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.kind === 'step' && (value.delta === -1 || value.delta === 1)) return { kind: 'step', delta: value.delta };
  if (value.kind === 'slot' && typeof value.index === 'number' && Number.isInteger(value.index) && value.index >= 0 && value.index < 9)
    return { kind: 'slot', index: value.index };
  return null;
}

export function switchableRooms(rooms: readonly DeskRoom[]): DeskRoom[] {
  // Map iteration is the saved manual ordering. Stable sort only moves pinned rooms ahead.
  return rooms.filter((r) => r.phase === 'open' || r.phase === 'paused').sort((a, b) => Number(b.pinned) - Number(a.pinned));
}

export function chooseRoomShortcut(rooms: readonly DeskRoom[], currentId: string, shortcut: RoomShortcut): DeskRoom | null {
  const choices = switchableRooms(rooms);
  if (shortcut.kind === 'slot') return choices[shortcut.index] ?? null;
  if (!choices.length) return null;
  const index = choices.findIndex((r) => r.id === currentId);
  if (index < 0) return shortcut.delta === 1 ? choices[0] : choices[choices.length - 1];
  return choices[(index + shortcut.delta + choices.length) % choices.length] ?? null;
}
