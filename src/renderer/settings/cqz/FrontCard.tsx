import { Button, Input } from '@fluentui/react-components';
import { PeopleCommunity24Regular } from '@fluentui/react-icons';
import { useEffect, useId, useRef, useState } from 'react';
import type { CqzDeskApi, CqzDeskState } from '../../../shared/cqz/desk';
import { roomKeyLabel, switchableRooms, type CqzRoomKeys } from '../../../shared/cqz/roomKeys';
import { composingKey } from '../../cqzInput';
import { useText } from '../text';
import { Desk } from './Desk';

/** The original 0.6 settings card remains the front door; advanced actions are never opened by merely switching rooms. */
export function FrontCard({ state, api, roomKeys, roomShortcuts }: {
  state: CqzDeskState; api: CqzDeskApi; roomKeys: Readonly<CqzRoomKeys>; roomShortcuts?: boolean;
}) {
  const t = useText();
  const zh = t.lang.startsWith('zh');
  const detailId = useId();
  const [expanded, setExpanded] = useState(false);
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const navHandled = useRef('');
  const toggleRef = useRef<HTMLButtonElement>(null);
  const nav = state.navigation;
  useEffect(() => {
    if (!nav || nav.id === navHandled.current) return;
    navHandled.current = nav.id;
    if (nav.view === 'inbox' || nav.create || nav.compose || nav.eventId) setExpanded(true);
  }, [nav]);
  const host = state.role === 'host' ? state : null;
  const guest = state.role === 'guest' ? state.guest : null;
  const rooms = host ? switchableRooms(host.rooms) : [];
  const selected = rooms.find((r) => r.id === host?.lastRoomId) ?? rooms[0];
  const online = host?.members.filter((m) => m.roomId === selected?.id && m.phase === 'online').length ?? 0;
  const canChat = guest?.phase === 'online' || online > 0;

  const run = async (action: 'join' | 'invite' | 'leave' | 'reconnect' | 'quickChat' | 'frontFocusRoom',
    params?: Record<string, unknown>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true); setError(false); setCopied(false);
    try {
      const result = await api.command(action, params);
      if (!result.ok) { setError(true); return; }
      if (action === 'join') setInvite('');
      if (action === 'invite') setCopied(true);
    } catch { setError(true); }
    finally { locked.current = false; setBusy(false); }
  };
  return <>
    <div className="card roomJoin jiarenFrontCard">
      <span className="icon"><PeopleCommunity24Regular /></span>
      <div className="lbl">{t.jiarenName}</div>
      <span className="badge">{host ? t.cqzHost : t.cqzGuest}</span>
      {host && selected?.phase === 'open' && <Button disabled={busy || host.network !== 'online'}
        onClick={() => void run('invite', { roomId: selected.id })}>{zh ? '复制邀请' : 'Copy invite'}</Button>}
      {guest?.phase === 'idle' && <div className="ctl">
        <Input value={invite} aria-label={zh ? '房间邀请' : 'Room invite'} placeholder={zh ? '粘贴主端邀请码' : 'Paste host invite'}
          maxLength={6000} onChange={(_, data) => setInvite(data.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.repeat && invite.trim() && !composingKey(e.nativeEvent)) void run('join', { invite }); }} />
        <Button disabled={busy || !invite.trim()} onClick={() => void run('join', { invite })}>{t.roomJoin}</Button>
      </div>}
      {canChat && <Button disabled={busy} onClick={() => void run('quickChat', selected ? { roomId: selected.id } : undefined)}>{t.cqzChat}</Button>}
      <Button ref={toggleRef} aria-expanded={expanded} aria-controls={detailId}
        onClick={() => setExpanded((value) => !value)}>{expanded
          ? (zh ? '收起详情' : 'Hide details')
          : host ? (zh ? (rooms.length ? '房间管理' : '新建房间') : (rooms.length ? 'Manage rooms' : 'New room'))
            : (zh ? '房间详情' : 'Room details')}</Button>
      {error && <div className="roomError" role="alert">{t.cqzError}</div>}
      {copied && <div className="desc" role="status">{zh ? '已复制当前房间的邀请' : 'Current room invitation copied'}</div>}
    </div>
    {host && rooms.map((r, index) => <div className="card" key={r.id}>
      <div className="lbl">{r.name}
        <span className="desc">{r.id === selected?.id ? (zh ? '当前房间 · ' : 'Current room · ') : ''}
          {host.members.filter((member) => member.roomId === r.id && member.phase === 'online').length} {zh ? '人在线' : 'online'}
          {roomShortcuts && index < 9 ? ' · ' + roomKeyLabel(roomKeys, index + 1) : ''}</span>
      </div>
      {r.id !== selected?.id && <div className="ctl">
        <Button disabled={busy} onClick={() => void run('frontFocusRoom', { roomId: r.id })}>{zh ? '设为当前' : 'Make current'}</Button>
      </div>}
    </div>)}
    {guest && guest.phase !== 'idle' && <div className="card">
      <div className="lbl">{guest.roomName || t.cqzWaiting}
        <span className="desc">{guest.hostName ? guest.hostName + ' · ' : ''}{guest.phase === 'online' ? t.roomPath.lan : t.roomPath.connecting}</span>
      </div>
      <div className="ctl">
        {(guest.phase === 'error' || guest.phase === 'disconnected') &&
          <Button disabled={busy} onClick={() => void run('reconnect')}>{zh ? '重连' : 'Reconnect'}</Button>}
        <Button disabled={busy} onClick={() => void run('leave')}>{t.roomLeave}</Button>
      </div>
    </div>}
    <div id={detailId} hidden={!expanded}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !e.defaultPrevented && !composingKey(e.nativeEvent)) {
          e.preventDefault(); setExpanded(false); toggleRef.current?.focus();
        }
      }}>
      <Desk state={state} api={api} roomKeys={roomKeys} roomShortcuts={roomShortcuts} zh={zh} />
    </div>
  </>;
}
