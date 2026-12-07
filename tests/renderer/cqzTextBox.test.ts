// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MOD } from '../../src/shared/keys';
import type { TextBoxText } from '../../src/shared/ipc';

const labels: TextBoxText = { placeholder: 'Write a message', hint: '', unknown: 'Unknown command', votesOff: 'Votes are off' };
const press = (node: HTMLElement, key: string, isComposing = false, options: KeyboardEventInit = {}) =>
  node.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true, ...options }));

async function open(words: TextBoxText) {
  vi.resetModules();
  document.body.innerHTML = `<div id="scope" hidden></div><small id="keyboard-hint" hidden></small><fieldset id="recipients" hidden><legend id="recipient-label"></legend><div id="recipient-list"></div></fieldset>
    <input id="message"><span id="count"></span><small id="hint"></small>`;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  const submit = vi.fn(async () => 'recipientChanged');
  const draft = vi.fn(), cancel = vi.fn(), switchRoom = vi.fn();
  vi.stubGlobal('textApi', { submit, draft, strings: async () => words, cancel, switchRoom });
  await import('../../src/renderer/text/main');
  await Promise.resolve();
  const input = document.querySelector<HTMLInputElement>('#message');
  if (!input) throw new Error('message field not mounted');
  const checkboxes = [...document.querySelectorAll<HTMLInputElement>('#recipient-list input')];
  return { submit, input, checkboxes, draft, cancel, switchRoom };
}

afterEach(() => vi.unstubAllGlobals());

describe('CQZ text popup', () => {
  it('skips the picker for one peer and ignores IME confirmation', async () => {
    const { submit, input, checkboxes } = await open(labels);
    expect(checkboxes).toHaveLength(0);
    expect(input.disabled).toBe(false);
    input.value = '中文消息';
    press(input, 'Enter', true);
    expect(submit).not.toHaveBeenCalled();
    press(input, 'Enter');
    expect(submit).toHaveBeenCalledWith('中文消息', []);
  });

  it('starts with no selection and sends one selected recipient or the explicit all option', async () => {
    const { submit, input, checkboxes } = await open({
      ...labels, recipientChanged: 'Choose again',
      recipients: { label: 'Choose recipients', all: 'Select all', options: [{ id: 'A', name: 'Guest' }, { id: 'B', name: 'Guest' }] },
    });
    const [all, a, b] = checkboxes;
    expect(input.disabled).toBe(true);
    expect(checkboxes.every((check) => !check.checked)).toBe(true);
    b.click();
    expect(input.disabled).toBe(false);
    expect(a.checked).toBe(false);
    expect(all.indeterminate).toBe(true);
    input.value = 'one';
    press(input, 'Enter');
    expect(submit).toHaveBeenLastCalledWith('one', ['B']);
    await Promise.resolve();
    expect(document.querySelector('#hint')?.textContent).toBe('Choose again');
    all.click();
    expect(a.checked && b.checked).toBe(true);
    input.value = 'all';
    press(input, 'Enter');
    expect(submit).toHaveBeenLastCalledWith('all', 'all');
  });
});

it('restores the room text and allows drafting before picking, without implicit send', async () => {
  const { draft, cancel, submit, input, checkboxes } = await open({
    ...labels, composeBeforePicking: true, draft: '原房草稿',
    recipients: { label: '仓库 · 选择收件人', all: '全选', options: [{ id: 'A', name: '小王' }, { id: 'B', name: '小林' }] },
  });
  expect(input.value).toBe('原房草稿');
  expect(input.disabled).toBe(false);
  expect(document.activeElement).toBe(input);
  input.value = '先打字';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  expect(draft).toHaveBeenCalledWith('先打字');
  press(input, 'Enter');
  expect(submit).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(checkboxes[1]);
  press(input, 'Escape');
  expect(cancel).toHaveBeenCalledOnce();
  expect(submit).not.toHaveBeenCalled();
});

it('chooses multiple recipients with only Tab, arrow keys and Space; Enter in the list never sends', async () => {
  const { submit, input, checkboxes } = await open({
    ...labels, composeBeforePicking: true, scope: '前台', keyboardHint: 'Tab 选人',
    recipients: { label: '前台 · 选择收件人', all: '全选', options: [{ id: 'A', name: '小王' }, { id: 'B', name: '小林' }] },
  });
  const [all, a, b] = checkboxes;
  expect(document.querySelector('#scope')?.textContent).toBe('前台');
  input.value = '只发小林';
  press(input, 'Tab');
  expect(document.activeElement).toBe(a);
  press(a, 'ArrowDown');
  expect(document.activeElement).toBe(b);
  press(b, ' ', false, { code: 'Space' });
  expect([all.checked, a.checked, b.checked]).toEqual([false, false, true]);
  press(b, ' ', false, { code: 'Space', repeat: true });
  expect(b.checked).toBe(true);
  press(b, 'Enter');
  expect(submit).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);
  press(input, 'Enter');
  expect(submit).toHaveBeenCalledExactlyOnceWith('只发小林', ['B']);
});

it('passes the exact unsent draft to a local room change and ignores repeated or composing shortcuts', async () => {
  const { submit, input, switchRoom } = await open({ ...labels, composeBeforePicking: true, allowRoomSwitch: true,
    scope: '前台 → 小王', draft: '未发送' });
  input.value = '最后一字不丢';
  const chord = { code: 'Digit2', metaKey: true };
  press(input, '2', true, chord);
  press(input, '2', false, { ...chord, repeat: true });
  expect(switchRoom).not.toHaveBeenCalled();
  press(input, '2', false, chord);
  expect(switchRoom).toHaveBeenCalledExactlyOnceWith({ kind: 'slot', index: 1 }, '最后一字不丢');
  expect(submit).not.toHaveBeenCalled();
  expect(document.querySelector('#scope')?.textContent).toBe('前台 → 小王');
});

it('uses custom room bindings in the focused popup instead of the old defaults', async () => {
  const roomKeys = { slotMods: MOD.ctrl | MOD.alt, previous: { mods: MOD.ctrl | MOD.alt, vk: 0x21 },
    next: { mods: MOD.ctrl | MOD.alt, vk: 0x22 } };
  const { input, switchRoom, submit } = await open({ ...labels, allowRoomSwitch: true, roomKeys, draft: '原房草稿' });
  press(input, '2', false, { code: 'Digit2', metaKey: true });
  expect(switchRoom).not.toHaveBeenCalled();
  press(input, '2', false, { code: 'Digit2', ctrlKey: true, altKey: true });
  press(input, 'PageUp', false, { code: 'PageUp', ctrlKey: true, altKey: true });
  expect(switchRoom.mock.calls).toEqual([[{ kind: 'slot', index: 1 }, '原房草稿'], [{ kind: 'step', delta: -1 }, '原房草稿']]);
  expect(submit).not.toHaveBeenCalled();
});
