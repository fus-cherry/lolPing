import React from 'react';
import { createRoot } from 'react-dom/client';
import { Desk } from '../../src/renderer/settings/cqz/Desk';
const api = (window as any).qa;
const root = createRoot(document.getElementById('root')!);
const draw = (state: any) => { if (state) root.render(React.createElement(Desk, { state, api, zh: true })); };
api.onState(draw);
void api.state().then(draw);
