// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TextBoxText } from '../../src/shared/ipc';

const labels: TextBoxText = { placeholder: 'Write a message', hint: '', unknown: 'Unknown command', votesOff: 'Votes are off' };
const press = (node: HTMLElement, key: string, isComposing = false) =>
  node.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }));

async function open(words: TextBoxText) {
  vi.resetModules();
  document.body.innerHTML = `<fieldset id="recipients" hidden><legend id="recipient-label"></legend><div id="recipient-list"></div></fieldset>
    <input id="message"><span id="count"></span><small id="hint"></small>`;
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  const submit = vi.fn(async () => 'recipientChanged');
  vi.stubGlobal('textApi', { submit, strings: async () => words, cancel: vi.fn() });
  await import('../../src/renderer/text/main');
  await Promise.resolve();
  const input = document.querySelector<HTMLInputElement>('#message');
  if (!input) throw new Error('message field not mounted');
  const checkboxes = [...document.querySelectorAll<HTMLInputElement>('#recipient-list input')];
  return { submit, input, checkboxes };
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
