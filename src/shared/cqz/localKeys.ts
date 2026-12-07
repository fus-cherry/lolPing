import { codeToVk, eventMods, MOD, type Hotkey } from '../keys';
import { roomShortcut, type RoomShortcut } from './roomKeys';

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

type Bindings = { text: Hotkey; toggle: Hotkey; panel: number };
// Reserve macOS navigation and text editing, plus CQZ’s own Command-K room search.
const commandReserved = new Set([0x09, 0x20, 0x1b, 0xc0, ...'QWHMKXCVAZF'.split('').map((letter) => letter.charCodeAt(0))]);
export function cqzLocalReserved(binding: Hotkey): boolean {
  return (binding.mods & MOD.win) !== 0 && (commandReserved.has(binding.vk) ||
    (binding.mods === MOD.win && binding.vk >= 0x31 && binding.vk <= 0x39) ||
    (binding.mods === (MOD.win | MOD.alt) && (binding.vk === 0x25 || binding.vk === 0x27)) ||
    ((binding.mods & MOD.shift) !== 0 && binding.vk >= 0x33 && binding.vk <= 0x35));
}
const appOwned = (binding: Hotkey, key: number, mods: number) =>
  binding.vk === key && binding.mods === mods && !cqzLocalReserved(binding);

export function cqzLocalAction(input: CqzLocalInput, bindings: Bindings,
  context: { focused: boolean; capturing: boolean; canChat: boolean; canSwitchRoom?: boolean }): 'chat' | 'toggle' | 'rooms' | RoomShortcut | null {
  if (!context.focused || context.capturing || input.type !== 'keyDown' || input.isComposing ||
    input.isAutoRepeat || input.key === 'Process' || input.key === 'Dead') return null;
  if (context.canSwitchRoom) {
    const room = roomShortcut(input);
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
