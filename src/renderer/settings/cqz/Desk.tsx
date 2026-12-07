import { useEffect, useMemo, useRef, useState } from 'react';
import type { CqzDeskApi, CqzDeskReply, CqzDeskState, CqzPromptKind, CqzPrompt, DeskAudience, DeskInbox, DeskSelection } from '../../../shared/cqz/desk';
import { DEFAULT_CQZ_ROOM_KEYS, roomKeyLabel, switchableRooms, type CqzRoomKeys } from '../../../shared/cqz/roomKeys';
import { hotkeyLabel } from '../../../shared/keys';
import { composingKey, firstRecipient, navigateRecipients } from '../../cqzInput';
import './desk.css';

type Host = Extract<CqzDeskState, { role: 'host' }>;
type Guest = Extract<CqzDeskState, { role: 'guest' }>['guest'];
type Draft = { text: string; ticket?: { id: string; audience: DeskAudience }; selected: DeskSelection };
const newDraft = (): Draft => ({ text: '', selected: [] });
type Command = (action: string, arg?: Record<string, unknown>) => Promise<CqzDeskReply>;
type Say = (zh: string, en: string) => string;
const phaseLabel = (say: Say, phase: string): string => ({
  open: say('开放', 'Open'), paused: say('仅已加入成员', 'Existing members only'),
  closed: say('关闭', 'Closed'), archived: say('归档', 'Archived'),
  waiting: say('等待确认', 'Waiting'), delivered: say('已送达', 'Delivered'),
  unconfirmed: say('未确认', 'Unconfirmed'), online: say('在线', 'Online'), offline: say('离线', 'Offline'),
  pending: say('待批准', 'Awaiting approval'), approved: say('已批准', 'Approved'),
  rejected: say('已拒绝', 'Rejected'), withdrawn: say('已撤回', 'Withdrawn'), expired: say('已过期', 'Expired'),
  connecting: say('正在联系主端', 'Connecting'), disconnected: say('已断开', 'Disconnected'),
  idle: say('尚未加入', 'Not joined'), error: say('连接失败', 'Could not connect'),
}[phase] ?? phase);
const errors = (say: Say, err: string): string => ({
  duplicate: say('这个房间名已存在', 'This room name already exists'),
  invalid: say('检查房间名或输入', 'Check the room name or input'),
  capacity: say('房间已满或已达上限', 'A room limit was reached'),
  recipientChanged: say('对象或连接已变化。正文已保留，请重新选人。', 'Recipients or sessions changed. Your draft was kept.'),
  requestChanged: say('该请求已变化或过期', 'The request changed or expired'),
  unknownCommand: say('无法识别命令。可用 /ready、/ff、/noff。', 'Unknown command. Use /ready, /ff or /noff.'),
  choosePrompt: say('请先选中一个客端或在收件台打开具体请求。', 'Select one guest or answer the specific request in Inbox.'),
  roomsStarting: say('正在读取房间资料，或本机存储不可用。', 'Room data is loading or local storage is not available.'),
  roomsDisabled: say('房间功能已关闭', 'Rooms are disabled'),
  inviteUnavailable: say('房间须开放且主端局域网在线', 'The room and its LAN listener must be open'),
  noRecipients: say('当前房间没有在线收件人', 'No recipients are online in this room'),
  invalidInvite: say('请粘贴有效的 CQZ2 邀请', 'Paste a valid CQZ2 invitation'),
  notConnected: say('主端未连接，草稿已保留', 'Host is not connected. The draft was kept.'),
  connection: say('无法连接主端。请检查局域网、权限或重新复制邀请。', 'Cannot reach host. Check the LAN, access or invite.'),
  roomOrderChanged: say('房间顺序已变化，请重新选择。', 'The room order changed. Try again.'),
  roomClosed: say('主端已关闭该房间', 'The host closed this room'),
  roomPaused: say('该房间暂不接收新成员', 'This room is not accepting new members'),
}[err] ?? say('操作未完成，请检查连接或重试', 'The action could not complete. Try again.'));

export function Desk({ state, api, zh, roomShortcuts = false, roomKeys = DEFAULT_CQZ_ROOM_KEYS }: { state: CqzDeskState; api: CqzDeskApi; zh: boolean; roomShortcuts?: boolean; roomKeys?: Readonly<CqzRoomKeys> }) {
  const say: Say = (cn, en) => zh ? cn : en;
  const [result, setResult] = useState<{ bad: boolean; text: string } | null>(null);
  const busyRef = useRef(false);
  const [busy, setBusy] = useState(false);
  const cmd: Command = async (action, arg) => {
    if (busyRef.current) return { ok: false };
    busyRef.current = true;
    setBusy(true);
    setResult(null);
    try {
      const r = await api.command(action, arg);
      if (!r.ok) setResult({ bad: true, text: errors(say, r.error ?? '') });
      else if (action === 'rotate' || action === 'invite') setResult({ bad: false, text: say('邀请已复制', 'Invite copied') });
      else if (r.results) {
        const outcomes = Object.values(r.results);
        setResult({ bad: outcomes.includes(false), text: say(
          `处理 ${outcomes.filter(Boolean).length}/${outcomes.length} 个房间`,
          `${outcomes.filter(Boolean).length}/${outcomes.length} rooms updated`) });
      }
      return r;
    } catch { setResult({ bad: true, text: errors(say, '') }); return { ok: false }; }
    finally { busyRef.current = false; setBusy(false); }
  };
  return <section className="cqzDesk" aria-label={say('CQZ V2 房间工作台', 'CQZ V2 rooms')}>
    {result && <p role={result.bad ? 'alert' : 'status'} className={result.bad ? 'cqzWarning' : ''}>{result.text}</p>}
    {state.role === 'host' ? <HostDesk state={state} say={say} busy={busy} cmd={cmd} api={api} roomShortcuts={roomShortcuts} roomKeys={roomKeys} /> : <GuestDesk state={state.guest} navigation={state.navigation} say={say} busy={busy} cmd={cmd} />}
  </section>;
}

function HostDesk({ state, say, cmd, busy, api, roomShortcuts, roomKeys }: { state: Host; say: Say; cmd: Command; busy: boolean; api: CqzDeskApi; roomShortcuts: boolean; roomKeys: Readonly<CqzRoomKeys> }) {
  const [view, setView] = useState<'rooms' | 'inbox'>('rooms');
  const [selectedRoom, setRoom] = useState('');
  const previousRoom = useRef('');
  const [search, setSearch] = useState('');
  const [nameMode, setNameMode] = useState<'create' | 'rename' | null>(null);
  const [name, setName] = useState('');
  const [template, setTemplate] = useState('');
  const rememberedCaret = useRef<Record<string, [number, number]>>({});
  const [bulk, setBulk] = useState<string[]>([]);
  const [inviteView, setInviteView] = useState<{ roomId: string; value: string; qr?: string } | null>(null);
  const navId = useRef('');
  const [confirm, setConfirm] = useState<{ label: string; action: string; args: Record<string, unknown> } | null>(null);
  const [filter, setFilter] = useState<'pending' | 'unread' | 'all'>('pending');
  const [filterRoom, setFilterRoom] = useState('');
  const [filterKind, setFilterKind] = useState<'all' | 'join' | 'message' | 'prompt' | 'delivery'>('all');
  const [memberFilter, setMemberFilter] = useState<'all' | 'online' | 'offline' | 'pending'>('all');
  const [memberQuery, setMemberQuery] = useState('');
  const [roomStatusFilter, setRoomStatusFilter] = useState('all');
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [reply, setReply] = useState<{ eventId: string; text: string } | null>(null);
  const [prefer, setPrefer] = useState(false);
  const restoreFocus = useRef<HTMLElement | null>(null);
  const queryRef = useRef<HTMLInputElement>(null);
  const roomListRef = useRef<HTMLElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const recipientRef = useRef<HTMLFieldSetElement>(null);
  const requestedPicker = useRef('');
  const roomSlots = useMemo(() => new Map(switchableRooms(state.rooms).slice(0, 9).map((r, i) => [r.id, i + 1])), [state.rooms]);
  const room = state.rooms.find((r) => r.id === selectedRoom);
  const roomId = room?.id ?? '';
  const draft = drafts[roomId] ?? newDraft();
  useEffect(() => {
    if (requestedPicker.current === roomId && draft.ticket) {
      requestedPicker.current = '';
      if (recipientRef.current) firstRecipient(recipientRef.current)?.focus();
    }
  }, [roomId, draft.ticket]);
  const members = state.members.filter((m) => m.roomId === roomId);
  const failedSends = state.sends.filter((send) => Object.values(send.recipients).includes('unconfirmed'));
  const memberSearch = memberQuery.trim().toLowerCase();
  const matchesMember = (name: string, id: string) => !memberSearch || name.toLowerCase().includes(memberSearch) || id.slice(0, 8).includes(memberSearch);
  const roomGroup = room ? state.rooms.filter((r) => r.pinned === room.pinned) : [];
  const orderIndex = roomGroup.findIndex((r) => r.id === roomId);
  const online = members.filter((m) => m.phase === 'online');
  const writable = room?.phase === 'open' || room?.phase === 'paused';
  const pending = (e: DeskInbox) => e.kind === 'join' ? e.request.phase === 'pending' : e.task;
  const pendingPrompts = (state.prompts ?? []).filter((x) => x.direction === 'in' && (x.phase === 'pending' || x.phase === 'answering'));
  const promptRows = (state.prompts ?? []).filter((x) => view === 'rooms' ? x.roomId === roomId :
    (filterKind === 'all' || filterKind === 'prompt') && (!filterRoom || x.roomId === filterRoom) && (filter === 'all' || (filter === 'pending' && pendingPrompts.includes(x))));
  const setDraft = (f: (old: Draft) => Draft) => setDrafts((old) => ({ ...old, [roomId]: f(old[roomId] ?? newDraft()) }));
  const byId = (id: string) => state.rooms.find((r) => r.id === id)?.name ?? id;
  const memberName = (id: string, actor: string) => state.members.find((m) => m.roomId === id && m.id === actor)?.name ?? actor.slice(0, 8);
  const roomRows = useMemo(() => [...state.rooms].sort((a, b) => Number(b.pinned) - Number(a.pinned))
    .filter((r) => !search.trim() || r.name.toLowerCase().includes(search.trim().toLowerCase()) ||
      state.members.some((m) => m.roomId === r.id && m.name.toLowerCase().includes(search.trim().toLowerCase()))), [state.rooms, state.members, search]);
  const rows = view === 'rooms' ? state.inbox.filter((e) => e.roomId === roomId) :
    state.inbox.filter((e) => (filterKind === 'all' || filterKind === e.kind) && (!filterRoom || e.roomId === filterRoom) &&
      (filter === 'all' || (filter === 'pending' ? pending(e) : e.kind === 'message' && e.unread)));
  useEffect(() => {
    if (!state.rooms.length || state.rooms.some((r) => r.id === selectedRoom)) return;
    setRoom(state.rooms.find((r) => r.id === state.lastRoomId)?.id ??
      state.rooms.find((r) => r.phase === 'open')?.id ?? state.rooms[0].id);
  }, [selectedRoom, state.rooms, state.lastRoomId]);
  useEffect(() => { if (roomId) void api.command('focusRoom', { roomId }).catch(() => {}); }, [api, roomId]);
  useEffect(() => {
    const n = state.navigation;
    if (!n || navId.current === n.id) return;
    navId.current = n.id;
    if (n.roomId && n.view === 'rooms' && state.rooms.some((r) => r.id === n.roomId)) changeRoom(n.roomId);
    if (n.view === 'inbox') { setFilter('pending'); setFilterKind('all'); setFilterRoom(n.roomId ?? ''); }
    setView(n.view);
    if (n.create) { setName(''); setTemplate(''); setNameMode('create'); }
    if (n.eventId) requestAnimationFrame(() => document.getElementById('cqz-event-' + n.eventId)?.focus());
    if (n.compose) requestAnimationFrame(() => composerRef.current?.focus());
  }, [state.navigation]);

  const openInbox = () => {
    const current = composerRef.current;
    if (current && roomId) rememberedCaret.current[roomId] = [current.selectionStart, current.selectionEnd];
    setView('inbox');
  };
  const returnFromInbox = () => {
    setView('rooms');
    const range = rememberedCaret.current[roomId];
    if (range) requestAnimationFrame(() => {
      const composer = composerRef.current;
      if (composer) { composer.focus(); composer.setSelectionRange(range[0], range[1]); }
    });
  };
  const nextPending = () => {
    const event = pendingPrompts[0] ?? state.inbox.find(pending) ?? failedSends[0];
    setFilter('pending'); setFilterRoom(''); setFilterKind('all');
    openInbox();
    if (event) requestAnimationFrame(() => document.getElementById('cqz-event-' + event.id)?.focus());
  };
  const endReply = () => {
    setReply(null);
    requestAnimationFrame(() => {
      if (restoreFocus.current?.isConnected) restoreFocus.current.focus();
    });
  };
  const changeRoom = (id: string) => {
    if (roomId !== id) requestedPicker.current = '';
    if (draft.ticket && roomId !== id) {
      void cmd('forgetDraft', { draftId: draft.ticket.id });
      setDraft((d) => ({ ...d, ticket: undefined, selected: [] }));
    }
    if (roomId && id !== roomId) previousRoom.current = roomId;
    setRoom(id); setView('rooms'); setNameMode(null); setInviteView(null); setMemberFilter('all'); setMemberQuery('');
  };
  const toggleRoom = (id: string) => setBulk((before) => before.includes(id) ? before.filter((x) => x !== id) : [...before, id]);
  const prepare = async (onlyPick = false) => {
    const r = await cmd('begin', { roomId });
    if (!r.draft) { if (requestedPicker.current === roomId) requestedPicker.current = ''; return; }
    const ticket = r.draft;
    const visible = members.filter((m) => m.phase === 'online');
    if (!onlyPick && visible.length === 1 && ticket.audience.options.length === 1 && visible[0].id === ticket.audience.options[0].id &&
      visible[0].session === ticket.audience.options[0].session) {
      const original = draft.text;
      const sent = await cmd('dispatch', { roomId, draftId: ticket.id, text: original, selection: [] });
      if (sent.ok) setDraft((latest) => latest.text === original ? newDraft() : latest);
      return;
    }
    setDraft((d) => ({ ...d, ticket, selected: [] }));
  };
  const dispatch = async () => {
    if (!draft.ticket) return;
    const r = await cmd('dispatch', { roomId, draftId: draft.ticket.id, text: draft.text, selection: draft.selected });
    setDraft((d) => {
      // A deferred IPC response must not discard edits made in the meantime or reset a replacement selection.
      if (d.ticket?.id !== draft.ticket?.id) return d;
      if (r.ok && d.text === draft.text) return newDraft();
      return { ...d, ticket: undefined, selected: [] };
    });
  };

  return <div onKeyDown={(e) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing || e.keyCode === 229) return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK') {
      e.preventDefault();
      if (!e.repeat) { queryRef.current?.focus(); queryRef.current?.select(); }
    }
  }}>
    <header className="cqzHead"><div><strong>{say('CQZ 主端', 'CQZ Host')} · V2</strong>
      <p className={state.network === 'online' ? '' : 'cqzWarning'}>{state.network === 'online' ?
        say('局域网监听已启动；客端在线以实际接入为准', 'LAN listener ready; guest status requires a connection') :
        state.network === 'starting' ? say('正在启动局域网', 'Starting LAN') : state.network === 'disabled' ? say('房间功能已关闭', 'Rooms are disabled') : say('局域网或身份存储不可用', 'LAN or identity storage unavailable')}</p></div>
      <button className="cqzPrimary" type="button" onClick={() => { setName(''); setTemplate(''); setNameMode('create'); }}>{say('＋ 新建房间', '+ New room')}</button>
    </header>
    <div className="cqzCurrent" role="status">
      <b>{say('当前房间：', 'Current room: ')}{room?.name ?? say('未选择', 'None')}</b>
      {roomShortcuts && <small>{roomKeyLabel(roomKeys, 1)}–9 {say('直达', 'jump')} · {hotkeyLabel(roomKeys.previous, 'mac')} / {hotkeyLabel(roomKeys.next, 'mac')} {say('切换', 'switch')}</small>}
    </div>
    {state.network === 'unavailable' && <button type="button" disabled={busy} onClick={() => void cmd('retryNetwork')}>{say('重试网络', 'Retry LAN')}</button>}
    <div className="cqzTabs"><button type="button" aria-pressed={view === 'rooms'} onClick={returnFromInbox}>{say('房间概览', 'Rooms')}</button>
      <button type="button" aria-pressed={view === 'inbox'} onClick={openInbox}>{say('收件台', 'Inbox')} · {state.inbox.filter(pending).length + pendingPrompts.length + failedSends.length}</button>
      <button type="button" onClick={nextPending}>{say('下一条待处理', 'Next pending')}</button>
      <button type="button" aria-pressed={state.focusMode === true} onClick={() => void cmd('focusMode', { on: state.focusMode !== true })}>{say('专注提醒', 'Quiet alerts')}</button>
      <button type="button" disabled={busy} aria-pressed={state.keepHistory !== false} onClick={() => {
        if (state.keepHistory === false) void cmd('keepHistory', { on: true });
        else setConfirm({ label: say('停止保留本机记录？已保存的副本会被清除。', 'Stop saving local history? The saved copy will be cleared.'),
          action: 'keepHistory', args: { on: false } });
      }}>{say('保留本机聊天记录', 'Keep local chat history')}</button>
      <button type="button" aria-pressed={prefer} onClick={() => setPrefer(!prefer)}>{say('只看有待办的房间', 'Only rooms with tasks')}</button>
    </div>
    {nameMode && <form onSubmit={(e) => {
      e.preventDefault();
      void cmd(nameMode, { roomId, name, template }).then((r) => {
        if (!r.ok) return;
        if (r.roomId) changeRoom(r.roomId);
        setNameMode(null); setName('');
      });
    }} className="cqzInline">
      <input aria-label={say('房间名称', 'Room name')} value={name} placeholder={say('例如：前台', 'For example: Reception')} onChange={(e) => setName(e.target.value)} autoFocus />
      {nameMode === 'create' && state.rooms.length > 0 && <select aria-label={say('房间模板', 'Room template')} value={template}
        onChange={(e) => setTemplate(e.target.value)}>
        <option value="">{say('不使用模板', 'No template')}</option>
        {state.rooms.filter((r) => r.phase !== 'archived').map((r) => <option value={r.id} key={r.id}>{r.name}</option>)}
      </select>}
      <button type="submit" disabled={busy || !name.trim()}>{say('保存', 'Save')}</button>
      <button type="button" onClick={() => setNameMode(null)}>{say('取消', 'Cancel')}</button>
    </form>}
    <div className="cqzColumns">
      <nav ref={roomListRef} aria-label={say('房间列表', 'Room list')} onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229 || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
        const choices = [...(roomListRef.current?.querySelectorAll<HTMLButtonElement>('button[data-room-choice]') ?? [])];
        const atSearch = e.target === queryRef.current;
        const index = choices.indexOf(e.target as HTMLButtonElement);
        if (!atSearch && index < 0) return;
        if (atSearch && e.key === 'Enter' && !e.repeat && choices.length === 1) {
          e.preventDefault();
          choices[0].click();
        } else if (e.key === 'ArrowDown' && choices[index + 1]) {
          e.preventDefault();
          choices[index + 1].focus();
        } else if (e.key === 'ArrowUp' && index >= 0) {
          e.preventDefault();
          (choices[index - 1] ?? queryRef.current)?.focus();
        } else if (e.key === 'Escape') {
          if (atSearch && search) { e.preventDefault(); setSearch(''); }
          else if (!atSearch) { e.preventDefault(); queryRef.current?.focus(); }
        }
      }}>
        <input ref={queryRef} type="search" aria-label={say('搜索房间或成员', 'Search rooms or guests')} placeholder={say('搜索房间或成员', 'Search rooms or guests')}
          value={search} onChange={(e) => setSearch(e.target.value)} />
        <select aria-label={say('房间状态', 'Room status')} value={roomStatusFilter} onChange={(e) => setRoomStatusFilter(e.target.value)}>
          <option value="all">{say('全部房间', 'All rooms')}</option>
          <option value="active">{say('运行中', 'Running')}</option>
          <option value="closed">{say('已关闭', 'Closed')}</option>
          <option value="archived">{say('归档', 'Archived')}</option>
        </select>
        {roomRows.filter((r) => (roomStatusFilter === 'all' || (roomStatusFilter === 'active' ? r.phase === 'paused' || r.phase === 'open' : r.phase === roomStatusFilter)) &&
          (!prefer || state.inbox.some((e) => e.roomId === r.id && pending(e)) || pendingPrompts.some((p) => p.roomId === r.id))).map((r) => {
          const items = state.inbox.filter((e) => e.roomId === r.id);
          return <div className="cqzRoom" key={r.id}>
            <input type="checkbox" aria-label={say(`批量选择 ${r.name}`, `Select ${r.name} for bulk actions`)} checked={bulk.includes(r.id)} onChange={() => toggleRoom(r.id)} />
            <button type="button" data-room-choice={r.id} aria-current={roomId === r.id ? 'page' : undefined} onClick={() => changeRoom(r.id)}>
              <b>{r.pinned ? '★ ' : ''}{r.name}</b>{roomShortcuts && roomSlots.has(r.id) && <kbd>{roomKeyLabel(roomKeys, roomSlots.get(r.id)!)}</kbd>}
              <small>{phaseLabel(say, r.phase)} · {state.members.filter((m) => m.roomId === r.id && m.phase === 'online').length} {say('在线', 'online')}</small>
              <small>{say('未读', 'Unread')} {items.filter((e) => e.kind === 'message' && e.unread).length} · {say('待办', 'Tasks')} {items.filter(pending).length + pendingPrompts.filter((p) => p.roomId === r.id).length}{(state.signalSummary?.[r.id] ?? 0) > 0 ? ' · ' + say('新标记 ', 'Signals ') + state.signalSummary?.[r.id] : ''}</small>
            </button>
          </div>;
        })}
        {bulk.length > 0 && <div className="cqzInline">
          <button disabled={busy} type="button" onClick={() => void cmd('bulk', { roomIds: bulk, mode: 'pin' })}>{say('置顶所选', 'Pin selected')}</button>
          <button disabled={busy} type="button" onClick={() => void cmd('bulk', { roomIds: bulk, mode: 'mute' })}>{say('静音所选', 'Mute selected')}</button>
          <button disabled={busy} type="button" onClick={() => void cmd('bulk', { roomIds: bulk, mode: 'unmute' })}>{say('取消静音', 'Unmute selected')}</button>
          <button disabled={busy} type="button" onClick={() => void cmd('bulk', { roomIds: bulk, mode: 'unpin' })}>{say('取消置顶', 'Unpin selected')}</button>
          <button disabled={busy} type="button" onClick={() => void cmd('bulkRead', {
            roomIds: bulk, eventIds: state.inbox.filter((v) => v.kind === 'message' && v.unread && bulk.includes(v.roomId)).map((v) => v.id),
          })}>{say('所选房标已读', 'Mark selected rooms read')}</button>
          <button disabled={busy} type="button" onClick={() => setConfirm({ label: say('暂停加入：', 'Pause joins: ') + bulk.map(byId).join('、'),
            action: 'bulk', args: { roomIds: [...bulk], mode: 'pauseJoins' } })}>{say('暂停加入', 'Pause joins')}</button>
        </div>}
      </nav>
      <main aria-label={view === 'inbox' ? say('统一收件台', 'Unified inbox') : say('当前房间', 'Current room')}>
        {view === 'inbox' ? <>
          <h3>{say('统一收件台', 'Unified inbox')}</h3>
          <div className="cqzInline">
            <select aria-label={say('筛选事项', 'Filter items')} value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
              <option value="pending">{say('待处理', 'Pending')}</option><option value="unread">{say('未读', 'Unread')}</option><option value="all">{say('全部', 'All')}</option>
            </select>
            <select aria-label={say('按房间筛选', 'Filter by room')} value={filterRoom} onChange={(e) => setFilterRoom(e.target.value)}>
              <option value="">{say('所有房间', 'All rooms')}</option>
              {state.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <select aria-label={say('事项类型', 'Item type')} value={filterKind} onChange={(e) => setFilterKind(e.target.value as typeof filterKind)}>
              <option value="all">{say('全部类型', 'All types')}</option>
              <option value="join">{say('加入申请', 'Join requests')}</option>
              <option value="message">{say('文字消息', 'Messages')}</option>
              <option value="prompt">{say('就绪、投票与确认', 'Ready, vote and confirmation')}</option>
              <option value="delivery">{say('发送未确认', 'Unconfirmed deliveries')}</option>
            </select>
          </div>
          {filter !== 'unread' && (filterKind === 'all' || filterKind === 'delivery') &&
            failedSends.filter((send) => !filterRoom || send.roomId === filterRoom).map((send) => <div key={send.id} id={'cqz-event-' + send.id} tabIndex={-1}>
              <strong>{byId(send.roomId)} · {say('发送未确认', 'Unconfirmed delivery')}</strong>
              <p>{send.text} · {Object.entries(send.recipients).filter(([, phase]) => phase === 'unconfirmed').map(([id]) => memberName(send.roomId, id)).join(' / ')}</p>
              <button type="button" disabled={busy} onClick={() => void cmd('retryMessage', { roomId: send.roomId, messageId: send.id })}>{say('仅重试未确认对象', 'Retry unconfirmed only')}</button>
            </div>)}
        </> : room ? <>
          <h3>{room.name} · {phaseLabel(say, room.phase)}</h3>
          <div className="cqzInline">
            {state.rooms.some((r) => r.id === previousRoom.current) && <button type="button"
              disabled={busy} onClick={() => changeRoom(previousRoom.current)}>{say('上一个房间', 'Previous room')}</button>}
            {([-1, 1] as const).map((direction) => {
              const neighbor = roomGroup[orderIndex + direction];
              return <button key={direction} type="button" disabled={busy || !neighbor} onClick={() => {
                if (neighbor) void cmd('moveRoom', { roomId, neighborId: neighbor.id, direction });
              }}>{direction === -1 ? say('上移房间', 'Move room up') : say('下移房间', 'Move room down')}</button>;
            })}
          </div>
          <div className="cqzInline">
            <select aria-label={say('本房提醒', 'Room alerts')} disabled={busy || room.phase === 'archived'}
              value={room.muted ? 'mute' : room.onlyTasks ? 'tasks' : 'all'}
              onChange={(e) => void cmd('roomAlerts', { roomId, mode: e.target.value })}>
              <option value="all">{say('普通提醒', 'Normal alerts')}</option>
              <option value="tasks">{say('仅待办提醒', 'Action requests only')}</option>
              <option value="mute">{say('静音本房', 'Mute this room')}</option>
            </select>
            <button disabled={busy || room.phase !== 'open'} type="button" onClick={() => void cmd('invite', { roomId })}>{say('复制邀请', 'Copy invite')}</button>
            <button disabled={busy || room.phase !== 'open'} type="button" onClick={() => {
              if (inviteView?.roomId === roomId) { setInviteView(null); return; }
              void cmd('viewInvite', { roomId }).then((r) => { if (r.invite && r.roomId) setInviteView({ roomId: r.roomId, value: r.invite, qr: r.qr }); });
            }}>{inviteView?.roomId === roomId ? say('收起邀请', 'Hide invite') : say('查看该房邀请码', 'Show room invite')}</button>
            <button disabled={busy || room.phase === 'archived'} type="button" onClick={() => { setName(room.name); setNameMode('rename'); }}>{say('改名', 'Rename')}</button>
            {room.phase === 'open' && <button type="button" disabled={busy} onClick={() => setConfirm({
              label: say(`更换「${room.name}」邀请码，旧码失效`, `Replace invite for ${room.name}`), action: 'rotate', args: { roomId },
            })}>{say('更换邀请', 'Replace invite')}</button>}
            {writable ? <>
              <button disabled={busy} type="button" onClick={() => void cmd('phase', { roomId, phase: room.phase === 'open' ? 'paused' : 'open' })}>
                {room.phase === 'open' ? say('暂停加入', 'Pause joins') : say('恢复加入', 'Resume joins')}
              </button>
              <button disabled={busy} type="button" onClick={() => setConfirm({
                label: say(`关闭「${room.name}」并断开 ${members.filter((m) => m.phase === 'online').length} 位客端`, `Close ${room.name} and disconnect its guests`),
                action: 'phase', args: { roomId, phase: 'closed' },
              })}>{say('关闭房间', 'Close room')}</button>
            </> : room.phase === 'closed' ? <>
              <button disabled={busy} type="button" onClick={() => void cmd('phase', { roomId, phase: 'open' })}>{say('重新开放', 'Reopen')}</button>
              <button disabled={busy} type="button" onClick={() => setConfirm({
                label: say(`归档「${room.name}」`, `Archive ${room.name}`), action: 'phase', args: { roomId, phase: 'archived' },
              })}>{say('归档', 'Archive')}</button>
            </> : room.phase === 'archived' && <button type="button" disabled={busy} onClick={() => setConfirm({
              label: say(`永久删除「${room.name}」及本机记录？不能撤销。`, `Permanently delete ${room.name} and its local history? This cannot be undone.`),
              action: 'deleteArchived', args: { roomId, epoch: room.epoch },
            })}>{say('删除已归档房间', 'Delete archived room')}</button>}
            <button disabled={busy} type="button" onClick={() => void cmd('read', { roomId, eventIds: rows.filter((e) => e.kind === 'message' && e.unread).map((e) => e.id) })}>
              {say('标记当前已读', 'Mark visible as read')}
            </button>
            <button type="button" disabled={busy} onClick={() => setConfirm({
              label: say(`清空「${room.name}」的本机文字记录`, `Clear local chat history for ${room.name}`),
              action: 'clearHistory', args: { roomId },
            })}>{say('清空本房记录', 'Clear room history')}</button>
          </div>
          {inviteView?.roomId === roomId && room.phase === 'open' && <div className="cqzInvite">
            <label>{room.name} · {say('邀请码', 'Invite')}
              <textarea aria-label={say('本房间邀请码', 'Room invite code')} value={inviteView.value} readOnly />
            </label>
            {inviteView.qr && <img alt={say('房间邀请二维码', 'Room invitation QR code')} src={inviteView.qr} />}
          </div>}
        </> : <p>{say('先新建一个房间。每个房间有自己的邀请码。', 'Create a room first. Each room has its own invite.')}</p>}
        {rows.length === 0 && promptRows.length === 0 && (view === 'inbox' || room) && <p>{say('没有符合条件的事项', 'No matching items')}</p>}
        <PromptList rows={promptRows} cmd={cmd} say={say} busy={busy} roomName={byId}
          openRoom={view === 'inbox' ? changeRoom : undefined} />
        <ul className="cqzEvents">{rows.map((e) => <li key={e.id} id={'cqz-event-' + e.id} tabIndex={-1}>
          <strong>{byId(e.roomId)} · {e.kind === 'join' ? e.request.name : memberName(e.roomId, e.actorId)}</strong>
          {view === 'inbox' && <button type="button" onClick={() => changeRoom(e.roomId)}>{say('打开原房间', 'Open room')}</button>}
          {e.kind === 'join' ? <>
            <p>{say('加入申请', 'Join request')} · {phaseLabel(say, e.request.phase)}</p>
            {e.request.phase === 'pending' && <div className="cqzInline">
              {[true, false].map((approve) => <button type="button" key={String(approve)} disabled={busy}
                onClick={() => void cmd('decide', { roomId: e.roomId, eventId: e.id, roomEpoch: e.request.roomEpoch, approve })}>
                {approve ? say('批准', 'Approve') : say('拒绝', 'Reject')}</button>)}
            </div>}
          </> : <>
            <p>{e.text}</p>
            <div className="cqzInline">
              <button type="button" disabled={!state.members.some((m) => m.roomId === e.roomId && m.id === e.actorId && m.phase === 'online')}
                onClick={() => { restoreFocus.current = document.activeElement as HTMLElement; setReply({ eventId: e.id, text: '' }); }}>
                {say('回复', 'Reply')}</button>
              <button type="button" disabled={busy} onClick={() => void cmd('task', { eventId: e.id, on: !e.task })}>{e.task ? say('完成待办', 'Resolve task') : say('设为待办', 'Make task')}</button>
              {e.unread && <button type="button" disabled={busy} onClick={() => void cmd('read', { roomId: e.roomId, eventIds: [e.id] })}>{say('标已读', 'Mark read')}</button>}
            </div>
            {reply?.eventId === e.id && <form className="cqzInline" onSubmit={(event) => {
              event.preventDefault();
              void cmd('reply', { eventId: e.id, text: reply.text }).then((r) => { if (r.ok) endReply(); });
            }}>
              <label>{byId(e.roomId)} → {memberName(e.roomId, e.actorId)}
                <textarea autoFocus aria-label={say('快速回复', 'Quick reply')} value={reply.text}
                  onChange={(ev) => setReply({ eventId: e.id, text: ev.target.value })} />
              </label>
              <button disabled={busy || !reply.text.trim()} type="submit">{say('发送回复', 'Send reply')}</button>
              <button type="button" onClick={endReply}>{say('取消', 'Cancel')}</button>
            </form>}
          </>}
        </li>)}</ul>
        {view === 'rooms' && room && <>
          <div className="cqzDeliveries">{state.sends.filter((m) => m.roomId === roomId).slice(-6).map((m) => <p key={m.id}>
            {m.text} · {Object.entries(m.recipients).map(([id, value]) => memberName(roomId, id) + ': ' + phaseLabel(say, value)).join(' / ')}
            {Object.values(m.recipients).includes('unconfirmed') && <button disabled={busy} type="button"
              onClick={() => void cmd('retryMessage', { roomId, messageId: m.id })}>{say('仅重试未确认对象', 'Retry unconfirmed only')}</button>}
          </p>)}</div>
          {writable && <form onSubmit={(event) => { event.preventDefault(); void (draft.ticket ? dispatch() : prepare()); }} className="cqzComposer">
            <label>{say('草稿 · ', 'Draft · ')}{room.name}
              <textarea ref={composerRef} value={draft.text} onChange={(e) => setDraft((d) => ({ ...d, text: e.target.value }))} maxLength={650}
                onKeyDown={(e) => {
                  if (composingKey(e.nativeEvent) || e.repeat) return;
                  if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
                    e.preventDefault();
                    if (!busy && draft.text.trim() && online.length) {
                      if (draft.ticket) {
                        if (draft.ticket.audience.options.length === 1 || draft.selected.length) void dispatch();
                        else if (recipientRef.current) firstRecipient(recipientRef.current)?.focus();
                      } else { requestedPicker.current = roomId; void prepare(); }
                    }
                  } else if (e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && !busy && online.length > 1) {
                    if (draft.ticket && recipientRef.current) {
                      e.preventDefault(); firstRecipient(recipientRef.current)?.focus();
                    } else if (!draft.ticket) {
                      e.preventDefault(); requestedPicker.current = roomId; void prepare(true);
                    }
                  }
                }} />
              {online.length > 1 && <small>{say('Tab 选人 · ↑↓ 移动 · 空格勾选 · 回车继续写', 'Tab picks · ↑↓ moves · Space checks · Enter returns')}</small> }
            </label>
            {draft.ticket && <fieldset ref={recipientRef} onKeyDown={(e) => {
              navigateRecipients(e.nativeEvent, e.currentTarget, () => composerRef.current?.focus());
            }}><legend>{say('发送给', 'To')} · {room.name}</legend>
              {draft.ticket.audience.options.map((target) => <label key={target.id}>
                <input type="checkbox" checked={draft.ticket!.audience.options.length === 1 || draft.selected === 'all' || draft.selected.includes(target.id)}
                  disabled={draft.ticket!.audience.options.length === 1}
                  onChange={(ev) => setDraft((d) => {
                    const keys = d.selected === 'all' ? d.ticket?.audience.options.map((r) => r.id) ?? [] : d.selected;
                    return { ...d, selected: ev.target.checked ? [...keys, target.id] : keys.filter((id) => id !== target.id) };
                  })} />
                {memberName(roomId, target.id)}{online.filter((m) => m.name === memberName(roomId, target.id)).length > 1 ? ' · ' + target.id.slice(0, 8) : ''}
              </label>)}
              {draft.ticket.audience.options.length > 1 && <button type="button" onClick={() => setDraft((d) => ({ ...d, selected: d.selected === 'all' ? [] : 'all' }))}>{say('全选当前名单', 'Select everyone in this list')}</button>}
            </fieldset>}
            <button type="submit" disabled={busy || online.length === 0 || !draft.text.trim() ||
              (!!draft.ticket && draft.ticket.audience.options.length > 1 && draft.selected.length === 0)}>
              {draft.ticket ? say('发送', 'Send') : (online.length === 0 ? say('没有在线收件人', 'No recipients online') : online.length === 1 ? say('直接发送给 ' + online[0].name, 'Send directly to ' + online[0].name) : say('选择收件人', 'Choose recipients'))}
            </button>
          </form>}
        </>}
      </main>
      {view === 'rooms' && room && <aside aria-label={say('房间成员', 'Room members')}><h4>{say('房间成员', 'Room members')}</h4>
        <select aria-label={say('成员状态', 'Member status')} value={memberFilter} onChange={(e) => setMemberFilter(e.target.value as typeof memberFilter)}>
          <option value="all">{say('全部状态', 'All statuses')}</option>
          <option value="pending">{say('待批准', 'Awaiting approval')}</option>
          <option value="online">{say('在线', 'Online')}</option>
          <option value="offline">{say('离线', 'Offline')}</option>
        </select>
        <input type="search" aria-label={say('查找成员或短标识', 'Find member or short ID')} value={memberQuery} onChange={(e) => setMemberQuery(e.target.value)} />
        {(memberFilter === 'all' || memberFilter === 'pending') && state.inbox.filter((e) =>
          e.kind === 'join' && e.roomId === roomId && e.request.phase === 'pending' && matchesMember(e.request.name, e.actorId)).map((e) =>
          <button type="button" key={e.id} onClick={() => document.getElementById('cqz-event-' + e.id)?.focus()}>
            {e.kind === 'join' ? e.request.name : ''} · {e.actorId.slice(0, 8)} · {say('待批准', 'Awaiting approval')}
          </button>)}
        {members.filter((m) => (memberFilter === 'all' || memberFilter === m.phase) && matchesMember(m.name, m.id)).map((m) => <div key={m.id}><strong>{m.name}</strong> <small>{m.id.slice(0,8)} · {phaseLabel(say, m.phase)}</small>
          {m.phase === 'online' && <button type="button" disabled={busy} aria-pressed={state.signalTargets?.[roomId] === m.id}
            onClick={() => void cmd('selectSignal', { roomId, memberId: m.id, session: m.session })}>{say('标记对象', 'Signal target')}</button>}
          {m.phase === 'online' && <PromptForm cmd={cmd} say={say} busy={busy} context={{ roomId, memberId: m.id, session: m.session }} />}
          <button type="button" disabled={busy} onClick={() => setConfirm({ label: say(`从「${room.name}」移除 ${m.name}`, `Remove ${m.name} from ${room.name}`),
            action: 'memberRemove', args: { roomId, memberId: m.id, session: m.session } })}>{say('移除', 'Remove')}</button>
        </div>)}
        {!members.length && <p>{say('没有成员，复制邀请让客端加入', 'Copy the invitation to add a guest')}</p>}
      </aside>}
    </div>
    {confirm && <div role="alertdialog" aria-label={say('确认操作', 'Confirm action')} className="cqzConfirm">
      <strong>{confirm.label}</strong>
      <button disabled={busy} type="button" onClick={() => setConfirm(null)} autoFocus>{say('取消', 'Cancel')}</button>
      <button disabled={busy} type="button" onClick={() => void cmd(confirm.action, confirm.args).then((r) => { if (r.ok) { setConfirm(null); if (confirm.action === 'rotate' || confirm.action === 'phase') setInviteView(null); } })}>
        {say('确认', 'Confirm')}</button>
    </div>}
  </div>;
}

function GuestDesk({ state, navigation, say, cmd, busy }: {
  state: Guest; navigation?: Extract<CqzDeskState, { role: 'guest' }>['navigation']; say: Say; cmd: Command; busy: boolean;
}) {
  const [invite, setInvite] = useState('');
  const [text, setText] = useState('');
  const composerRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (navigation?.compose) requestAnimationFrame(() => composerRef.current?.focus()); }, [navigation]);
  return <>
    <header className="cqzHead"><strong>{say('CQZ 客端', 'CQZ Guest')} · V2</strong></header>
    <p role="status">{phaseLabel(say, state.phase)}{state.roomName && ' · ' + state.roomName}{state.hostName && ' · ' + state.hostName}</p>
    {state.error && <p className="cqzWarning">{errors(say, state.error)}</p>}
    {state.phase === 'idle' ? <form className="cqzInline" onSubmit={(e) => {
      e.preventDefault(); void cmd('join', { invite }).then((r) => { if (r.ok) setInvite(''); });
    }}>
      <input aria-label={say('房间邀请', 'Room invite')} placeholder={say('在这里粘贴主端发给你的 CQZ2 邀请', 'Paste the CQZ2 invitation from your host')}
        value={invite} onChange={(e) => setInvite(e.target.value)} autoComplete="off" maxLength={6000} />
      <button type="submit" className="cqzPrimary" disabled={busy || !invite.trim()}>{say('加入房间', 'Join room')}</button>
    </form> : <button type="button" disabled={busy} onClick={() => { void cmd('leave').then((r) => { if (r.ok) setText(''); }); }}>
      {state.phase === 'online' ? say('退出房间', 'Leave room') : say('返回加入页', 'Back to joining')}
    </button>}
    {(state.phase === 'disconnected' || state.phase === 'error') &&
      <button type="button" disabled={busy} onClick={() => void cmd('reconnect')}>{say('重连原房间', 'Reconnect to the same room')}</button>}
    <PromptList rows={state.prompts ?? []} cmd={cmd} say={say} busy={busy} roomName={() => state.roomName} />
    {state.phase === 'online' && <PromptForm cmd={cmd} say={say} busy={busy} context={{}} />}
    {state.history.length > 0 && <ul className="cqzEvents">{state.history.map((m) => <li key={m.direction + ':' + m.id}>
      <strong>{m.direction === 'in' ? state.hostName : say('我', 'Me')}</strong> <p>{m.text}</p>
      {m.direction === 'out' && <small>{phaseLabel(say, m.state)}</small>}
    </li>)}</ul>}
    {(state.phase === 'online' || state.phase === 'disconnected') && <form onSubmit={(e) => {
      e.preventDefault(); const sent = text; void cmd('send', { text: sent }).then((r) => { if (r.ok) setText((current) => current === sent ? '' : current); });
    }} className="cqzComposer">
      <label>{say('发给主端', 'Send to host')}<textarea ref={composerRef} value={text} onChange={(e) => setText(e.target.value)} maxLength={650} /></label>
      <button className="cqzPrimary" type="submit" disabled={busy || state.phase !== 'online' || !text.trim()}>{say('发送', 'Send')}</button>
    </form>}
  </>;
}

function PromptList({ rows, cmd, say, busy, roomName, openRoom }: {
  rows: CqzPrompt[]; cmd: Command; say: Say; busy: boolean; roomName(id: string): string; openRoom?(id: string): void;
}) {
  const [time, setTime] = useState(Date.now);
  const pending = rows.some((p) => p.phase === 'pending');
  useEffect(() => {
    if (!pending) return;
    setTime(Date.now());
    const timer = window.setInterval(() => setTime(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [pending]);
  if (!rows.length) return null;
  return <ul className="cqzEvents" aria-label={say('操作请求', 'Action requests')}>{rows.map((p) => {
    const remaining = Math.max(0, Math.ceil((p.expires - time) / 1000));
    const labels = p.kind === 'ready' ? [say('就绪', 'Ready'), say('未就绪', 'Not ready')]
      : p.kind === 'vote' ? [say('同意', 'Yes'), say('反对', 'No')] : [say('确认收到', 'Confirm'), say('暂不确认', 'Decline')];
    const title = p.kind === 'ready' ? say('就绪请求', 'Ready check') : p.kind === 'vote' ? say('投票请求', 'Vote request') : say('请求确认', 'Confirmation request');
    const status = ({ pending: say('待答复', 'Pending'), answering: say('等待对端确认', 'Waiting for acknowledgment'), accepted: labels[0], declined: labels[1],
      expired: say('已过期', 'Expired'), cancelled: say('已取消', 'Cancelled') })[p.phase];
    return <li key={p.id} id={'cqz-event-' + p.id} tabIndex={-1}>
      <strong>{roomName(p.roomId)} · {p.name}</strong> · {title} · {status}
      {p.phase === 'pending' && ' · ' + remaining + 's'}
      {openRoom && <button type="button" onClick={() => openRoom(p.roomId)}>{say('打开原房间', 'Open room')}</button>}
      {p.text && <p>{p.text}</p>}
      {p.direction === 'in' && p.phase === 'pending' && <div className="cqzInline">
        {[true, false].map((yes, i) => <button key={String(yes)} type="button" disabled={busy || remaining <= 0}
          onClick={() => void cmd('answer', { roomId: p.roomId, eventId: p.id, yes })}>{labels[i]}</button>)}
      </div>}
    </li>;
  })}</ul>;
}

function PromptForm({ cmd, say, busy, context }: { cmd: Command; say: Say; busy: boolean; context: Record<string, string> }) {
  const [kind, setKind] = useState<CqzPromptKind | null>(null);
  const [topic, setTopic] = useState('');
  return kind ? <form className="cqzInline" onSubmit={(e) => {
    e.preventDefault(); void cmd('ask', { ...context, kind, text: topic }).then((r) => {
      if (r.ok) { setTopic(''); setKind(null); }
    });
  }}>
    <select aria-label={say('请求类型', 'Request type')} value={kind} onChange={(e) => setKind(e.target.value as CqzPromptKind)}>
      <option value="ready">{say('就绪请求', 'Ready check')}</option>
      <option value="vote">{say('投票', 'Vote')}</option>
      <option value="confirm">{say('请求确认', 'Ask to confirm')}</option>
    </select>
    <input aria-label={say('请求主题', 'Request topic')} maxLength={40} value={topic} onChange={(e) => setTopic(e.target.value)} />
    <button type="submit" disabled={busy}>{say('发送请求', 'Send request')}</button>
    <button type="button" onClick={() => setKind(null)}>{say('取消', 'Cancel')}</button>
  </form> : <button type="button" disabled={busy} onClick={() => setKind('ready')}>{say('发起请求', 'Request')}</button>;
}
