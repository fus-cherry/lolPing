import { app, BrowserWindow, ipcMain, net, protocol } from 'electron';
import assert from 'node:assert/strict';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { MOD } from '../../src/shared/keys';
import { SETTINGS_CH, TEXT_CH } from '../../src/shared/ipc';
import { DEFAULT_SETTINGS } from '../../src/shared/settings';
import { chooseRoomShortcut, parseRoomShortcut } from '../../src/shared/cqz/roomKeys';
import { CqzDesk } from '../../src/main/cqz/desk';
import { CqzGuest, CqzHost } from '../../src/main/cqz/service';
import { createIdentity, isLanIPv4, openPeer, parseInvite, type CqzInvite } from '../../src/main/cqz/tls';

const temporary = process.env.CQZ_OFFSCREEN_PROFILE ?? mkdtempSync(join(tmpdir(), 'cqz-offscreen-session-'));
mkdirSync(temporary, { recursive: true });
app.setName('CQZ Internal Offscreen QA');
protocol.registerSchemesAsPrivileged([{ scheme: 'jiarenqa', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } }]);
app.setPath('userData', temporary);
app.setPath('sessionData', temporary);
const desk = new CqzDesk(), host = new CqzHost(desk, () => 'QA 主端', true);
let replacement: CqzInvite | undefined;
const discoveryRequests: CqzInvite[] = [];
const a = new CqzGuest(() => '前台 A', true), b = new CqzGuest(() => '前台 B', true);
const late = new CqzGuest(() => '前台 D', true);
const c = new CqzGuest(() => '仓库 C', true, async (original) => {
  discoveryRequests.push(original);
  return replacement ? { ...original, host: replacement.host, port: replacement.port } : null;
});
const reviews = new Map<number, { role: 'host' | 'guest'; theme: 'classic' | 'sketch' }>();
let H: BrowserWindow | undefined, A: BrowserWindow | undefined, T: BrowserWindow | undefined;
const hv = () => ({ role:'host',network:'online',...desk.snapshot(),sends:host.snapshotDispatches(),prompts:host.prompts.values() });
const av = () => ({ role:'guest',guest:a.snapshot() });
const push = (w: BrowserWindow | undefined, state: unknown) => { if(w && !w.isDestroyed()) w.webContents.send('cqz-qa-state',state); };
const state = (w: BrowserWindow) => w.webContents.executeJavaScript('document.querySelector("#root")?.innerText || ""');
const ts = new Map<string, NonNullable<ReturnType<typeof desk.audience>>>();
const ok = (v: unknown) => ({ ok: Boolean(v) });
host.on('state',()=>push(H,hv()));
a.on('state',()=>push(A,av()));
ipcMain.handle('cqz-qa-state',e=>e.sender===H?.webContents?hv():e.sender===A?.webContents?av():null);
ipcMain.handle('cqz-qa-action',(e,type,args={})=>{
  if(e.sender===A?.webContents) {
    if(type==='join') return ok(a.join(args.invite));
    if(type==='send') return ok(a.send(args.text));
    return ok(false);
  }
  if(e.sender!==H?.webContents) return ok(false);
  switch(type) {
    case 'focusRoom': return ok(true);
    case 'create': { const r=desk.create(args.name); return r.ok?{ok:true,roomId:r.value.id}:r; }
    case 'decide': return ok(host.decide(args.roomId,args.roomEpoch,args.eventId,args.approve));
    case 'reply': return ok(host.reply(args.eventId,args.text));
    case 'begin': { const audience=desk.audience(args.roomId); if(!audience?.options.length)return ok(false); const id='t'+ts.size;ts.set(id,audience);return {ok:true,draft:{id,audience}}; }
    case 'forgetDraft':ts.delete(args.draftId);return ok(true);
    case 'dispatch': {const v=ts.get(args.draftId);return ok(v&&v.roomId===args.roomId&&host.dispatch(v,args.selection,args.text));}
    default: return ok(false);
  }
});
const wait = async (fn: () => unknown | Promise<unknown>, name: string) => {
  const until=Date.now()+6500;
  while(!(await fn())) { if(Date.now()>until) throw Error(name); await new Promise<void>(r=>setTimeout(r,40)); }
};
const role = (w: BrowserWindow) => w === H ? 'Host' : 'Guest';
async function renderer<T>(w: BrowserWindow, action: string, expression: string): Promise<T> {
  try {
    const result = await w.webContents.executeJavaScript(`(() => {
      try { return { ok:true, value: (${expression}) }; }
      catch(e) { return { ok:false, error: e?.stack || String(e) }; }
    })()`) as { ok: true; value: T } | { ok: false; error: string };
    if (!result.ok) throw Error(result.error);
    return result.value;
  } catch (error) {
    throw Error(`${role(w)} / ${action}: ${String(error)}`, { cause: error });
  }
}
const click = async (w: BrowserWindow, str: string, prefix = false) => {
  const action = 'click ' + str;
  const evaluate = `(() => {
    const t=${JSON.stringify(str)}, prefix=${prefix};
    const b=[...document.querySelectorAll("button")].find(e=>prefix?(e.textContent||"").startsWith(t):e.textContent?.trim()===t);
    if(!b || b.disabled || b.getClientRects().length === 0) return false;
    b.click();
    return true;
  })()`;
  // React renders after the async command resolves; wait for the actual enabled next control,
  // and never repeat a click that has already been dispatched.
  await wait(() => renderer<boolean>(w, action, evaluate), `${role(w)} / ${action}: no enabled visible button`);
  console.log(`QA action: ${role(w)} / ${action}`);
};
const type = async (w: BrowserWindow, selector: string, value: string) => {
  await wait(() => renderer<boolean>(w, 'find ' + selector,
    `!!document.querySelector(${JSON.stringify(selector)})`), `${role(w)} / missing field ${selector}`);
  const expression = `(() => {
    const e=document.querySelector(${JSON.stringify(selector)});
    const p=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(p,"value").set.call(e,${JSON.stringify(value)});
    e.dispatchEvent(new Event("input",{bubbles:true}));
    return true;
  })()`;
  await renderer<boolean>(w, 'input ' + selector, expression);
  console.log(`QA action: ${role(w)} / input ${selector}`);
};
const textAppears = async (w: BrowserWindow, str: string) => (await state(w)).includes(str);
async function checkKeyboardChat(front: string, back: string) {
  T = new BrowserWindow({ show: false, webPreferences: { offscreen: true, preload: join(__dirname, 'textPreload.cjs'),
    sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const w = T;
  let drafted = '';
  const moved: { room: string; draft: string }[] = [];
  const sent: { text: string; list: string[] | 'all' }[] = [];
  const options = desk.quickRoom(front)?.people.map((p) => ({ id: p.id, name: p.name })) ?? [];
  assert.equal(options.length, 2);
  ipcMain.handle(TEXT_CH.strings, (e) => e.sender === w.webContents ? {
    placeholder: 'Test', hint: '', scope: '当前：前台', composeBeforePicking: true, allowRoomSwitch: true, theme: 'sketch',
    roomKeys: { slotMods: MOD.ctrl | MOD.alt, previous: { mods: MOD.ctrl | MOD.alt, vk: 0x21 }, next: { mods: MOD.ctrl | MOD.alt, vk: 0x22 } },
    recipients: { options, label: '前台名单', all: '全选' }, draft: '键盘草稿',
  } : null);
  ipcMain.on(TEXT_CH.draft, (e, draft: string) => { if (e.sender === w.webContents) drafted = draft; });
  ipcMain.on(TEXT_CH.switchRoom, (e, raw: unknown, draft: string) => {
    if (e.sender !== w.webContents) return;
    const shortcut = parseRoomShortcut(raw);
    const target = shortcut && chooseRoomShortcut(desk.roomChoices(), front, shortcut);
    if (target) moved.push({ room: target.id, draft });
  });
  ipcMain.handle(TEXT_CH.submit, (e, text: string, list: string[] | 'all') => {
    if (e.sender !== w.webContents) return 'recipientChanged';
    sent.push({ text, list });
    return 'sent';
  });
  await w.loadFile(join(__dirname, 'text.html'));
  await wait(() => renderer<boolean>(w, 'wait for chat scope', "document.querySelector('#scope')?.textContent === '当前：前台'"),
    'chat scope was not shown');
  assert.equal(await renderer<string>(w, 'read the IPC-selected theme', 'document.documentElement.dataset.theme'), 'sketch');
  const key = (key: string, options: Record<string, unknown> = {}) =>
    renderer<boolean>(w, 'chat key ' + key, `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
      ${JSON.stringify({ key, bubbles: true, cancelable: true, ...options })}))`);
  await renderer(w, 'focus message', "document.querySelector('#message').focus()");
  await type(w, '#message', '键盘选择后发送');
  await wait(() => drafted === '键盘选择后发送', 'draft did not reach test IPC');
  await key('2', { code: 'Digit2', metaKey: true }); // old default no longer participates
  await key('2', { code: 'Digit2', ctrlKey: true, altKey: true, isComposing: true });
  await renderer(w, 'composition end boundary: do not switch', `(() => {
    const e = new KeyboardEvent('keydown', { key: '2', code: 'Digit2', ctrlKey: true, altKey: true, bubbles: true });
    Object.defineProperty(e, 'keyCode', { value: 229 });
    if (e.keyCode !== 229 || e.isComposing) throw Error('bad IME fixture');
    document.activeElement.dispatchEvent(e);
    return true;
  })()`);
  assert.equal(moved.length, 0);
  await key('2', { code: 'Digit2', ctrlKey: true, altKey: true });
  await wait(() => moved.length === 1, 'keyboard room switch missing');
  assert.deepEqual(moved, [{ room: back, draft: '键盘选择后发送' }]);
  assert.equal(sent.length, 0);
  await key('Tab'); await key('ArrowDown'); await key(' ', { code: 'Space' }); await key('Enter');
  assert.equal(sent.length, 0);
  await key('Enter', { isComposing: true });
  await renderer(w, 'composition end boundary: do not submit', `(() => {
    const e = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true });
    Object.defineProperty(e, 'keyCode', { value: 229 });
    if (e.keyCode !== 229 || e.isComposing) throw Error('bad IME fixture');
    document.activeElement.dispatchEvent(e);
    return true;
  })()`);
  assert.equal(sent.length, 0);
  await key('Enter');
  await wait(() => sent.length === 1, 'send after keyboard target selection');
  assert.deepEqual(sent, [{ text: '键盘选择后发送', list: [options[1].id] }]);
  console.log('PASS offscreen Electron keyboard: visible room, customized slot change with draft, no IME send, Tab/arrows/Space and one exact recipient.');
}

async function checkPaintOnly(hostWindow: BrowserWindow, guestWindow: BrowserWindow) {
  const boxes = (w: BrowserWindow) => renderer<number[][]>(w, 'read workspace layout after palette change',
    `[...document.querySelectorAll('.cqzHead, .cqzColumns > *, .cqzComposer')].map((el) => {
      const b = el.getBoundingClientRect();
      return [b.x, b.y, b.width, b.height].map((n) => Math.round(n * 10) / 10);
    })`);
  const setTheme = (w: BrowserWindow) => renderer(w, 'select Jiaren palette', `dispatchEvent(
    new CustomEvent('cqz-qa-theme', { detail: 'sketch' }))`);
  const dest = process.env.CQZ_QA_SCREENSHOT_DIR;
  if (dest) mkdirSync(dest, { recursive: true });
  const hostClassic = await boxes(hostWindow);
  const guestClassic = await boxes(guestWindow);
  async function save(w: BrowserWindow, filename: string) {
    if (!dest) return;
    const image = await w.webContents.capturePage();
    assert.ok(!image.isEmpty(), 'review capture was empty');
    writeFileSync(join(dest, filename), image.toPNG());
  }
  await save(hostWindow, 'Jiaren-Host-classic.png');
  for (const w of [hostWindow, guestWindow]) {
    await setTheme(w);
    await wait(() => renderer<boolean>(w, 'wait for sketch colors', "!!document.querySelector('[data-jiaren-theme=sketch] .cqzDesk')"),
      'sketch colors not applied');
  }
  assert.ok(hostClassic.length >= 3 && guestClassic.length >= 2, 'real layout controls not rendered');
  assert.deepEqual(await boxes(hostWindow), hostClassic, 'host layout changed with paint-only theme');
  assert.deepEqual(await boxes(guestWindow), guestClassic, 'guest layout changed with paint-only theme');
  await save(hostWindow, 'Jiaren-Host-sketch.png');
  await save(guestWindow, 'Jiaren-Guest-sketch.png');
  console.log('PASS theme: actual Host and Guest workspace geometry unchanged by the new palette.');
}

async function captureFullSettings() {
  const dest = process.env.CQZ_QA_SCREENSHOT_DIR;
  const source = process.env.CQZ_QA_RENDERER_DIR;
  if (!dest || !source) return;
  const base = resolve(source);
  protocol.handle('jiarenqa', (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'local') return new Response('', { status: 404 });
    const path = resolve(base, '.' + decodeURIComponent(url.pathname));
    if (!path.startsWith(base + sep)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(path).href);
  });
  const get = <T>(channel: string, result: (f: { role: 'host' | 'guest'; theme: 'classic' | 'sketch' }) => T) =>
    ipcMain.handle(channel, (e) => {
      const f = reviews.get(e.sender.id);
      return f ? result(f) : null;
    });
  get(SETTINGS_CH.get, (f) => ({ ...DEFAULT_SETTINGS, cqzTheme: f.theme, language: 'zh-CN', displayName: '示例用户' }));
  get(SETTINGS_CH.status, (f) => ({ enabled: true, helper: 'stopped', appLocalInput: true, jiarenRole: f.role }));
  get(SETTINGS_CH.roomGet, () => ({
    phase: 'idle', members: [], code: null, lan: 'off', internet: 'off', lonely: false, clockSkew: false,
    displays: [{ number: 1, width: 1440, height: 900, primary: true }],
  }));
  get(SETTINGS_CH.cqz, () => ({ role: null, pairs: [], error: false }));
  get(SETTINGS_CH.cqzDeskState, (f) => f.role === 'host' ? hv() : { role: 'guest', guest: c.snapshot() });
  get(SETTINGS_CH.cqzDeskCommand, () => ({ ok: true }));
  get(SETTINGS_CH.about, () => ({ version: '0.7.0', problems: [], limitations: [] }));
  get(SETTINGS_CH.appList, () => []);
  get(SETTINGS_CH.capture, () => undefined);
  get(SETTINGS_CH.updateGet, () => null);
  const captures = [
    ['host', 'classic', 'Jiaren-Full-Host-classic.png'],
    ['host', 'sketch', 'Jiaren-Full-Host-sketch.png'],
    ['guest', 'sketch', 'Jiaren-Full-Guest-sketch.png'],
  ] as const;
  let classicRects: number[][] | undefined;
  for (const [role, theme, file] of captures) {
    const win = new BrowserWindow({ show: false, width: 980, height: 680, backgroundColor: '#f5f5f7',
      webPreferences: { offscreen: true, preload: join(__dirname, 'settingsPreload.cjs'), sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    const id = win.webContents.id;
    reviews.set(id, { role, theme });
    try {
      await win.loadURL('jiarenqa://local/settings/index.html#room');
      await wait(() => renderer<boolean>(win, 'find full Settings and legacy-style room card',
        "!!document.querySelector('.app:not(.entering) .jiarenFrontCard') && !!document.querySelector('.app nav.side')"),
      'complete Settings renderer did not render');
      const received = await renderer<boolean>(win, 'check collapsed management',
        "document.querySelector('.cqzDesk')?.parentElement?.hidden === true");
      assert.ok(received, 'advanced desk was visible without an explicit click');
      await renderer(win, 'show the room portion of the full Settings page', `(() => {
        const pane = document.querySelector('main.content');
        const title = document.querySelector('#room');
        pane.style.scrollBehavior = 'auto';
        pane.scrollTo({ top: pane.scrollTop + title.getBoundingClientRect().top - pane.getBoundingClientRect().top, behavior: 'instant' });
        return true;
      })()`);
      const rects = await renderer<number[][]>(win, 'compare full window layout',
        `[...document.querySelectorAll('.app nav.side, .app main.content, .jiarenFrontCard')].map((el) => {
          const r = el.getBoundingClientRect();
          const scroll = el.classList.contains('jiarenFrontCard') ? document.querySelector('main.content').scrollTop : 0;
          return [r.x, r.y + scroll, r.width, r.height].map((n) => Math.round(n * 10) / 10);
        })`);
      if (role === 'host' && theme === 'classic') classicRects = rects;
      if (role === 'host' && theme === 'sketch') assert.deepEqual(rects, classicRects, 'full settings layout changed between themes');
      const image = await win.webContents.capturePage();
      assert.ok(!image.isEmpty(), 'complete settings review capture was empty');
      writeFileSync(join(dest, file), image.toPNG());
    } finally { reviews.delete(id); win.destroy(); }
  }
  console.log('PASS full Settings: production sidebar and 0.6-style room card visible, management collapsed, Host geometry unchanged by theme.');
}

async function check() {
  await app.whenReady(); app.dock?.hide();
  // CI may have only loopback. A workstation test prefers its actual private interface.
  const ip=Object.values(networkInterfaces()).flatMap(r=>r??[]).find(r=>!r.internal&&isLanIPv4(r.address))?.address ?? '127.0.0.1';
  const identity=await createIdentity();
  await host.listen(ip,identity);
  const options={show:false,width:1000,height:680,webPreferences:{offscreen:true,preload:join(__dirname,'preload.cjs'),sandbox:true,contextIsolation:true,nodeIntegration:false}};
  H=new BrowserWindow(options); A=new BrowserWindow(options);
  for (const w of [H, A]) {
    w.webContents.on('render-process-gone', (_e, info) => console.error(`QA renderer ${role(w)} exited: ${info.reason}`));
    w.webContents.on('console-message', (details) => {
      if (details.level === 'error') console.error(`QA renderer ${role(w)}: ${details.message}`);
    });
  }
  await Promise.all([H.loadFile(join(__dirname,'index.html')),A.loadFile(join(__dirname,'index.html'))]);
  await wait(async()=>await textAppears(H!,'新建房间')&&await textAppears(A!,'加入房间'),'role entry points');
  assert.ok(!await textAppears(A,'新建房间'));
  assert.ok(!await textAppears(A,'收件台'));
  for(const name of ['前台','仓库']) {
    await click(H,'＋ 新建房间');
    await type(H,'input[aria-label=房间名称]',name);
    await click(H,'保存');
    // The main desk mutates before React applies the create reply. A second click while
    // the first name form is being closed can race the first success callback.
    await wait(() => desk.snapshot().rooms.some((r) => r.name === name), 'new room ' + name);
    await wait(() => renderer<boolean>(H!, 'wait for completed create form',
      "document.querySelector('input[aria-label=房间名称]') === null"), 'previous create form did not finish');
  }
  const [front,back]=desk.snapshot().rooms;
  const code=host.invite(front.id)!, warehouse=host.invite(back.id)!;
  assert.ok(code&&warehouse&&code!==warehouse);
  const probe = openPeer(parseInvite(code, true)!);
  probe.once('secureConnect', () => { console.log('Diagnostic: pinned TLS connected'); probe.destroy(); });
  probe.once('error', (err: NodeJS.ErrnoException) => { console.log('Diagnostic: pinned TLS', err.code ?? err.name); probe.destroy(); });
  await type(A,'input[aria-label=房间邀请]',code);
  await click(A,'加入房间');
  assert.ok(b.join(code)); assert.ok(c.join(warehouse));
  try { await wait(()=>desk.snapshot().inbox.filter(e=>e.kind==='join').length===3,'three pending requests'); }
  catch(e) { console.log('Guest states during failure:', [a,b,c].map(g=>({phase:g.snapshot().phase,error:g.snapshot().error})));
    console.log('Host pending:',desk.snapshot().inbox.map(e=>e.kind==='join'?e.request.phase:e.kind));
    throw e; }
  for(const row of desk.snapshot().inbox) if(row.kind==='join'&&row.roomId===front.id) assert.ok(host.decide(row.roomId,row.request.roomEpoch,row.id,true));
  await wait(()=>a.snapshot().phase==='online'&&b.snapshot().phase==='online','front peers approved');
  await wait(() => renderer<boolean>(H!, 'open front room', `(() => {
    const button = [...document.querySelectorAll('.cqzRoom button')].find(b=>b.querySelector('b')?.textContent==='前台');
    if (!button || button.disabled) return false;
    button.click();
    return true;
  })()`), 'Host / open front room');
  await wait(()=>textAppears(H!,'草稿 · 前台'),'front draft textarea');
  await type(H,'.cqzComposer textarea','前台未发送的内容');
  await H.webContents.executeJavaScript("document.querySelector('.cqzComposer textarea').setSelectionRange(2,4)");
  await click(H,'收件台',true);
  await wait(()=>textAppears(H!,'仓库 · 仓库 C'),'warehouse pending in inbox');
  await click(H,'批准');
  await wait(()=>c.snapshot().phase==='online','warehouse approval');
  assert.ok(c.send('仓库已经到货'));
  await wait(()=>desk.snapshot().inbox.some(m=>m.kind==='message'&&m.text==='仓库已经到货'),'warehouse receive');
  const row=desk.snapshot().inbox.find(m=>m.kind==='message'&&m.text==='仓库已经到货')!;
  desk.setTask(row.id,true);
  await wait(()=>textAppears(H!,'仓库已经到货'),'warehouse item in inbox');
  await click(H,'回复');
  await wait(() => textAppears(H!, '仓库 → 仓库 C'), 'warehouse reply composer');
  await type(H,'textarea[aria-label=快速回复]','仓库收到');
  await click(H,'发送回复');
  await wait(()=>c.snapshot().history.some(r=>r.direction==='in'&&r.text==='仓库收到'),'reply to warehouse only');
  assert.ok(!a.snapshot().history.some(x=>x.text==='仓库收到'));
  assert.ok(!b.snapshot().history.some(x=>x.text==='仓库收到'));
  await click(H,'房间概览');
  await wait(()=>textAppears(H!,'草稿 · 前台'),'front view restored');
  assert.equal(await H.webContents.executeJavaScript("document.querySelector('.cqzComposer textarea')?.value"),'前台未发送的内容');
  await wait(async()=> (await H!.webContents.executeJavaScript("document.querySelector('.cqzComposer textarea')?.selectionStart"))===2,'restored draft selection');
  assert.equal(await H.webContents.executeJavaScript("document.querySelector('.cqzComposer textarea')?.selectionEnd"),4);
  await click(H,'选择收件人'); await click(H,'全选当前名单'); await click(H,'发送');
  await wait(()=>[a,b].every(g=>g.snapshot().history.some(x=>x.text==='前台未发送的内容')),'group receipt on A and B');
  assert.ok(!c.snapshot().history.some(x=>x.text==='前台未发送的内容'));
  await wait(() => renderer<boolean>(H!, 'wait for completed dispatch form',
    "(document.querySelector('.cqzComposer textarea')?.value ?? null) === ''"), 'group-send draft did not clear');
  await checkPaintOnly(H!, A!);
  await checkKeyboardChat(front.id, back.id);
  const beforeLate = desk.audience(front.id)!;
  assert.ok(late.join(code));
  await wait(() => desk.snapshot().inbox.some((e) => e.kind === 'join' && e.request.phase === 'pending'
    && e.roomId === front.id && e.request.name === '前台 D'), 'late guest request');
  for (const e of desk.snapshot().inbox)
    if (e.kind === 'join' && e.request.phase === 'pending' && e.request.name === '前台 D')
      assert.ok(host.decide(e.roomId, e.request.roomEpoch, e.id, true));
  await wait(() => late.snapshot().phase === 'online', 'late guest approved');
  const dispatch = host.dispatch(beforeLate, 'all', '只发给快照中两人');
  assert.ok(dispatch);
  await wait(() => [a, b].every((g) => g.snapshot().history.some((m) => m.direction === 'in' && m.text === '只发给快照中两人')),
    'original snapshot group');
  assert.ok([late, c].every((g) => !g.snapshot().history.some((m) => m.text === '只发给快照中两人')));
  const fresh = desk.audience(front.id)!;
  const recipients = desk.snapshot().members.filter((m) => m.roomId === front.id && m.name !== '前台 B');
  assert.equal(recipients.length, 2);
  assert.ok(host.dispatch(fresh, recipients.map((m) => m.id), '明确选中 A 和 D'));
  await wait(() => [a, late].every((g) => g.snapshot().history.some((m) => m.text === '明确选中 A 和 D')), 'explicit subset group');
  assert.ok([b, c].every((g) => !g.snapshot().history.some((m) => m.text === '明确选中 A 和 D')));
  let windowReviewError: unknown;
  try { await captureFullSettings(); } catch (error) { windowReviewError = error; }
  const wrong=await createIdentity();
  const invite=parseInvite(warehouse, true)!;
  await new Promise<void>((resolve,reject)=>{
    const socket=openPeer({...invite,cert:wrong.trust});
    socket.setTimeout(3000,()=>{socket.destroy();reject(Error('wrong certificate timeout'));});
    socket.once('secureConnect',()=>{socket.destroy();reject(Error('unexpected trust anchor accepted'));});
    socket.once('error',()=>resolve());
  });
  assert.ok(host.phase(front.id,'closed')); assert.equal(c.snapshot().phase,'online');
  await wait(()=>[a,b,late].every((g) => g.snapshot().phase==='rejected'),'front close disconnects only its members');
  const previous=desk.audience(back.id)!;
  await host.close();
  await wait(()=>c.snapshot().phase==='disconnected','detect listener interruption');
  // Two distinct loopback/LAN endpoints in one runner. Inject discovery output to exercise routing, not Bonjour multicast.
  await host.listen(ip,identity);
  replacement = parseInvite(host.invite(back.id)!,true)!;
  if (replacement.port === invite.port) {
    await host.close();
    await host.listen(ip,identity,invite.port === 65535 ? 65534 : invite.port + 1);
    replacement = parseInvite(host.invite(back.id)!,true)!;
  }
  assert.notEqual(replacement.port, invite.port);
  assert.ok(c.reconnect());
  assert.equal(discoveryRequests.length, 1);
  assert.equal(discoveryRequests[0].port, invite.port);
  await wait(()=>c.snapshot().phase==='online','warehouse reconnect');
  assert.equal(c.snapshot().roomName,'仓库');
  assert.equal(host.dispatch(previous,[],'不得发送的旧草稿'),null);
  assert.ok(c.send('已经重连'));
  await wait(()=>c.snapshot().history.some(m=>m.text==='已经重连'&&m.state==='delivered'),'message after reconnect');
  console.log('PASS scope: late join excluded from old group, selected two out of three, injected discovery recovers a changed endpoint. Bonjour multicast is not tested.');
  console.log('PASS Mac arm64 offscreen Electron: role entry, two room codes, local TCP/TLS 1+4, approval/reply and draft preservation, explicit group isolation, independent close, wrong CA rejected and resumed only the original room.');
  if (windowReviewError) throw windowReviewError;
}
const watchdog=setTimeout(()=>void finish(2),42000);
void check().then(()=>finish(0),(e)=>{console.error(e);return finish(1)});
let finishing=false;
async function finish(code:number){
  if(finishing)return; finishing=true;clearTimeout(watchdog);
  for(const g of [a,b,c,late])g.leave();
  try{await host.close()}catch{}
  H?.destroy(); A?.destroy(); T?.destroy(); app.exit(code);
}
