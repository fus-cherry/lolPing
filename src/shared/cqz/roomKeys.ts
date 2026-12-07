import type { DeskRoom } from './desk';

export type RoomShortcut = { kind: 'slot'; index: number } | { kind: 'step'; delta: -1 | 1 };
type RoomKey = { code: string; meta: boolean; alt: boolean; shift: boolean; control: boolean };
/** Both the main window and compact chat use exactly the same local bindings. */
export function roomShortcut(key: RoomKey): RoomShortcut | null {
  if (!key.meta || key.control || key.shift) return null;
  if (key.alt) {
    if (key.code === 'ArrowLeft') return { kind: 'step', delta: -1 };
    if (key.code === 'ArrowRight') return { kind: 'step', delta: 1 };
    return null;
  }
  const digit = /^Digit([1-9])$/.exec(key.code);
  return digit ? { kind: 'slot', index: Number(digit[1]) - 1 } : null;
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
