export function composingKey(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode' | 'key'>): boolean {
  return event.isComposing || event.keyCode === 229 || event.key === 'Process' || event.key === 'Dead';
}

export function firstRecipient(container: HTMLElement): HTMLInputElement | undefined {
  const choices = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')];
  return choices.find((c) => c.checked && c.dataset.selectAll !== 'true')
    ?? choices.find((c) => c.dataset.selectAll !== 'true') ?? choices[0];
}

export function navigateRecipients(event: KeyboardEvent, container: HTMLElement, done: () => void): void {
  if (event.defaultPrevented || composingKey(event) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
  const choices = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:not(:disabled)')];
  const index = choices.indexOf(event.target as HTMLInputElement);
  if (index < 0) return;
  if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) done(); }
  else if (event.key === ' ' || event.code === 'Space') { event.preventDefault(); if (!event.repeat) choices[index].click(); }
  else if (event.key === 'Home') { event.preventDefault(); choices[0].focus(); }
  else if (event.key === 'End') { event.preventDefault(); choices[choices.length - 1].focus(); }
  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length;
    choices[next].focus();
  }
}
