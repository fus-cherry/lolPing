import React, { useEffect, useState } from 'react';
import { FluentProvider } from '@fluentui/react-components';
import { createRoot } from 'react-dom/client';
import { Desk } from '../../src/renderer/settings/cqz/Desk';
import { jiarenLightTheme, macLightTheme } from '../../src/renderer/settings/macTheme';
import type { CqzDeskApi, CqzDeskState } from '../../src/shared/cqz/desk';

const api = (window as unknown as { qa: CqzDeskApi }).qa;
const root = createRoot(document.getElementById('root')!);

function Fixture() {
  const [state, setState] = useState<CqzDeskState | null>(null);
  const [sketch, setSketch] = useState(false);
  useEffect(() => {
    let pushed = false;
    const off = api.onState((next) => { pushed = true; setState(next); });
    void api.state().then((next) => { if (!pushed) setState(next); });
    const change = (event: Event) => setSketch((event as CustomEvent<string>).detail === 'sketch');
    addEventListener('cqz-qa-theme', change);
    return () => { off(); removeEventListener('cqz-qa-theme', change); };
  }, []);
  return React.createElement('div', { 'data-jiaren-theme': sketch ? 'sketch' : 'classic' },
    React.createElement(FluentProvider, { theme: sketch ? jiarenLightTheme : macLightTheme },
      state ? React.createElement(Desk, { state, api, zh: true, roomShortcuts: true }) : null));
}
root.render(React.createElement(Fixture));
