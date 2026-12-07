import { codeToVk, eventMods, type Hotkey } from '../keys';
import { cqzSystemReserved, DEFAULT_CQZ_ROOM_KEYS, roomKeyUsed, roomShortcut, type CqzRoomKeys, type RoomShortcut } from './roomKeys';

export type CqzLocalInput = {
  type: string;
  key: string;
  code: string;
  isComposing: boolean;
  isAutoRepeat: boolean;
  control: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
};

type Bindings = { text: Hotkey; toggle: Hotkey; panel: number; roomKeys?: Readonly<CqzRoomKeys> };
export function cqzLocalReserved(binding: Hotkey, roomKeys?: Readonly<CqzRoomKeys>): boolean {
  return cqzSystemReserved(binding) || (roomKeys !== undefined && roomKeyUsed(binding, roomKeys));
}
const appOwned = (binding: Hotkey, key: number, mods: number) =>
  binding.vk === key && binding.mods === mods && !cqzSystemReserved(binding);

export function cqzLocalAction(input: CqzLocalInput, bindings: Bindings,
  context: { focused: boolean; capturing: boolean; canChat: boolean; canSwitchRoom?: boolean }): 'chat' | 'toggle' | 'rooms' | RoomShortcut | null {
  if (!context.focused || context.capturing || input.type !== 'keyDown' || input.isComposing ||
    input.isAutoRepeat || input.key === 'Process' || input.key === 'Dead') return null;
  if (context.canSwitchRoom) {
    const room = roomShortcut(input, bindings.roomKeys ?? DEFAULT_CQZ_ROOM_KEYS);
    if (room) return room;
  }
  const key = codeToVk(input.code);
  if (key === null) return null;
  const mods = eventMods({ ctrlKey: input.control, altKey: input.alt, shiftKey: input.shift, metaKey: input.meta });
  if (appOwned(bindings.toggle, key, mods) && mods !== 0) return 'toggle';
  if (context.canChat && appOwned(bindings.text, key, mods) && mods !== 0) return 'chat';
  // Keep bare Tab for accessibility and letters for typing. Users can retain a function-key roster binding.
  if (mods === 0 && key === bindings.panel && key >= 0x70 && key <= 0x87) return 'rooms';
  return null;
}
