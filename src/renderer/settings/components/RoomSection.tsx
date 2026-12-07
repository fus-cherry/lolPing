import { Desk } from '../cqz/Desk';
import { useDesk } from '../cqz/useDesk';
import { Button, Dropdown, Input, Option, Slider, Spinner } from '@fluentui/react-components';
import {
  ArrowSync24Regular, Chat24Regular, Color24Regular, Desktop24Regular, Globe24Regular, Image24Regular, Keyboard24Regular, Person24Regular,
  FastForward24Regular, PeopleCommunity24Regular, SpeakerMute24Regular, TextFontSize24Regular, TopSpeed24Regular, Warning24Regular,
} from '@fluentui/react-icons';
import { useEffect, useRef, useState } from 'react';
import { featureOn } from '../../../shared/features';
import { resolveLang, type Strings } from '../../../shared/i18n';
import type { CqzAction, CqzState } from '../../../shared/lanRecipients';
import { DEFAULT_CQZ_ROOM_KEYS, type CqzRoomKeys } from '../../../shared/cqz/roomKeys';
import { hotkeyParts, vkLabel } from '../../../shared/keys';
import type { RoomMember, RoomState } from '../../../shared/room';
import { TAG_COLORS, readableTagRgb, tagColorCss, tagHex, tagRgbFromHex } from '../../../shared/roomColors';
import { clampNameInput } from '../../../shared/roomProtocol';
import { LIMITS, type RoomTextStyle, type Settings } from '../../../shared/settings';
import { api } from '../api';
import { useText } from '../text';
import type { Update } from '../useAppState';
import { useRoomState } from '../useRoomState';
import { KeyCapture, type Captured } from './KeyCapture';
import { SettingRow, SliderRow, SwitchRow } from './rows';

const { max: LIMIT_MAX } = LIMITS.incomingPingLimit;
/** The slider runs 1…max+1; its last stop is Unlimited (stored as 0). */
const toSlider = (limit: number): number => (limit === 0 ? LIMIT_MAX + 1 : limit);
const fromSlider = (v: number): number => (v > LIMIT_MAX ? 0 : v);
const TEXT_STYLES: readonly RoomTextStyle[] = ['spot', 'danmaku'];

function NameRow({ value, onSave }: { value: string; onSave(name: string): void }) {
  const t = useText();
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const save = () => {
    if (draft !== value) onSave(draft);
  };
  return (
    <SettingRow icon={<Person24Regular />} title={t.roomName} description={t.roomNameDesc}>
      <Input value={draft} style={{ width: 190 }} onChange={(_, d) => setDraft(clampNameInput(d.value))} onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && save()} />
    </SettingRow>
  );
}

function JoinCard() {
  const t = useText();
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const touched = useRef(false);
  useEffect(() => {
    void api.clipboardRoomCode().then((c) => {
      if (c && !touched.current) setCode(c);
    });
  }, []);
  const join = async () => {
    setBusy(true);
    const r = await api.joinRoom(code);
    setBusy(false);
    setError(r.ok ? null : r.error === 'mistyped' ? t.roomMistyped : r.error === 'failed' ? t.roomJoinFailed : t.roomInvalid);
  };
  return (
    <div className="card roomJoin">
      <span className="icon"><PeopleCommunity24Regular /></span>
      <div className="lbl">
        {t.roomJoinTitle}
        <span className="desc">{t.roomJoinDesc}</span>
        <span className="desc">{t.roomNetworkHint}</span>
      </div>
      <div className="ctl">
        <Input placeholder="PING-XXXXX-XXXXX" value={code} style={{ width: 190 }}
          onChange={(_, d) => {
            touched.current = true;
            setCode(d.value);
            setError(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && void join()} />
        <Button appearance="primary" disabled={busy || !code.trim()} onClick={() => void join()}>{t.roomJoin}</Button>
        <Button disabled={busy} onClick={() => {
          setBusy(true); // a double click would create a room and replace it at once
          void api.createRoom().finally(() => setBusy(false));
        }}>{t.roomCreate}</Button>
      </div>
      {error ? <div className="roomError">{error}</div> : null}
    </div>
  );
}

function MemberRow({ m }: { m: RoomMember }) {
  const t = useText();
  return (
    <div className="member">
      <span className="tagDot" style={{ background: tagColorCss(m.color, m.rgb) }} />
      <span className="memberName">
        {m.name}
        {m.self ? <span className="desc inline">({t.roomYou})</span> : null}
        {m.noEmotes ? <span className="desc">{t.memberOldNoEmotes}</span> : null}
        {m.noChat ? <span className="desc">{t.memberNoChat}</span> : null}
        {m.textOff ? <span className="desc">{t.memberTextOff}</span> : null}
        {m.votesOff ? <span className="desc">{t.memberVotesOff}</span> : null}
      </span>
      {m.self ? null : <span className={`badge ${m.path}`}>{t.roomPath[m.path]}</span>}
      {m.status === 'paused' ? <span className="badge">{t.roomPaused}</span> : null}
      {m.status === 'muted' ? <span className="badge">{t.roomMutedBadge}</span> : null}
      {m.needsUpdate ? <span className="badge bad">{t.roomNeedsUpdate}</span> : null}
      {m.self ? null : (
        <Button size="small" appearance={m.muted ? 'primary' : 'secondary'} onClick={() => void api.muteMember(m.peer, !m.muted)}>
          {m.muted ? t.roomUnmuteMember : t.roomMuteMember}
        </Button>
      )}
    </div>
  );
}

function InRoom({ room, allowInternet }: { room: RoomState; allowInternet: boolean }) {
  const t = useText();
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const alone = room.members.length <= 1;
  return (
    <>
      <div className="card">
        <span className="icon"><PeopleCommunity24Regular /></span>
        <div className="lbl">
          <span className="roomCode">{room.code}</span>
          <span className="desc">{room.phase === 'joining' ? t.roomJoining : t.roomShareDesc}</span>
        </div>
        <div className="ctl">
          {room.phase === 'joining' ? <Spinner size="tiny" /> : null}
          <Button onClick={() => {
            void api.copyRoomCode();
            setCopied(true);
          }}>{copied ? t.roomCopied : t.roomCopy}</Button>
          <Button onClick={() => void api.leaveRoom()}>{t.roomLeave}</Button>
        </div>
      </div>
      {room.lan === 'unavailable' ? (
        <div className="card permission">
          <span className="icon"><Warning24Regular /></span>
          <div className="lbl">
            <b>{t.roomLanUnavailable}</b>
            <span className="desc">{t.roomLanUnavailableDesc}</span>
          </div>
        </div>
      ) : null}
      {room.internet === 'unavailable' ? (
        <div className="card permission">
          <span className="icon"><Warning24Regular /></span>
          <div className="lbl">
            <b>{t.roomInternetUnavailable}</b>
            <span className="desc">{t.roomInternetUnavailableDesc}</span>
            <div className="actions">
              <Button onClick={() => void api.retryInternet()}>{t.roomRetry}</Button>
            </div>
          </div>
        </div>
      ) : null}
      <div className="card members">
        {room.members.map((m) => <MemberRow key={m.peer} m={m} />)}
        {alone ? (
          <div className="desc roomWaiting">
            {room.lonely ? `${t.roomWaiting} ${t.roomLonely}` : t.roomWaiting}
            {room.lonely && !allowInternet ? <span className="warnText"> {t.roomLonelyInternetOff}</span> : null}
          </div>
        ) : null}
        {room.clockSkew ? <div className="desc roomWaiting warnText">{t.roomClockSkew}</div> : null}
      </div>
    </>
  );
}

function CqzCard({ state }: { state: CqzState }) {
  const t = useText();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const run = async (action: CqzAction, arg?: string) => {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      const next = await api.cqz(action, arg);
      setError(next.error === true);
      if (action === 'join' && !next.error) setCode('');
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="card roomJoin">
        <span className="icon"><PeopleCommunity24Regular /></span>
        <div className="lbl">{t.cqzTitle}</div>
        {state.fixedRole ? (
          <span className="badge">{state.role === 'host' ? t.cqzHost : t.cqzGuest}</span>
        ) : (
          <div className="ctl">
            <Button disabled={busy || state.pairs.length > 0} appearance={state.role === 'host' ? 'primary' : 'secondary'}
              onClick={() => void run('host')}>{t.cqzHost}</Button>
            <Button disabled={busy || state.pairs.length > 0} appearance={state.role === 'guest' ? 'primary' : 'secondary'}
              onClick={() => void run('guest')}>{t.cqzGuest}</Button>
            {state.role ? <Button disabled={busy || state.pairs.length > 0}
              onClick={() => void run('exit')}>{t.cqzExit}</Button> : null}
          </div>
        )}
        {state.role === 'host' ? (
          <Button disabled={busy || state.pairs.length >= 16} onClick={() => void run('invite')}>{t.cqzInvite}</Button>
        ) : null}
        {state.role === 'guest' && state.pairs.length === 0 ? (
          <div className="ctl">
            <Input value={code} placeholder="CQZ-XXXXX-XXXXX" onChange={(_, d) => setCode(d.value)}
              onKeyDown={(event) => { if (event.key === 'Enter' && code.trim()) void run('join', code); }} />
            <Button disabled={busy || !code.trim()} onClick={() => void run('join', code)}>{t.roomJoin}</Button>
          </div>
        ) : null}
        {state.pairs.some((p) => p.online) ? (
          <Button disabled={busy} onClick={() => void run('open-text')}>{t.cqzChat}</Button>
        ) : null}
        {error ? <div className="roomError" role="alert">{t.cqzError}</div> : null}
      </div>
      {state.pairs.map((pair) => (
        <div className="card" key={pair.id}>
          <div className="lbl">
            {pair.name ?? t.cqzWaiting}
            {pair.name && state.pairs.filter((p) => p.name === pair.name).length > 1 ? ` · ${pair.id.slice(0, 8)}` : ''}
            {pair.signals ? <span className="desc">{t.cqzSignalTarget}</span> : null}
            <span className="desc">{pair.online ? t.roomPath.lan : t.roomPath.connecting}</span>
            {pair.invite && !pair.name ? <span className="roomCode">{pair.invite}</span> : null}
          </div>
          <div className="ctl">
            {pair.invite && !pair.name
              ? <Button disabled={busy} onClick={() => void run('copy', pair.id)}>{t.roomCopy}</Button>
              : null}
            {state.role === 'host' && pair.signalEligible && !pair.signals
              ? <Button disabled={busy} onClick={() => void run('signal', pair.id)}>{t.cqzUseForSignals}</Button>
              : null}
            <Button disabled={busy} onClick={() => void run('remove', pair.id)}>{t.roomLeave}</Button>
          </div>
        </div>
      ))}
    </>
  );
}

const textStyleLabel = (t: Strings, style: RoomTextStyle): string =>
  style === 'danmaku' ? t.roomTextStyleDanmaku : t.roomTextStyleSpot;

function RoomKeySettings({ keys, update }: { keys: CqzRoomKeys; update: Update }) {
  const t = useText();
  const zh = t.lang.startsWith('zh');
  const [error, setError] = useState<string | null>(null);
  const apply = async (next: CqzRoomKeys) => {
    setError(null);
    try {
      const r = await update({ cqzRoomKeys: next });
      if (!r.ok) setError(zh ? '这个组合不能用：与系统、聊天、开关或其他切房键冲突。' : 'This combination is reserved or conflicts with chat, toggle, or a room key.');
    } catch { setError(zh ? '快捷键未保存，请重试。' : 'Shortcuts were not saved. Try again.'); }
  };
  const slot = (c: Captured) => {
    if (c.vk !== 0x31) { setError(zh ? '请同时按住修饰键和数字 1。' : 'Press the modifiers together with the number 1.'); return; }
    void apply({ ...keys, slotMods: c.mods });
  };
  return <details className="cqzRoomKeySettings">
    <summary>{zh ? '切房快捷键' : 'Room shortcuts'}</summary>
    <SettingRow icon={<Keyboard24Regular />} title={zh ? '直选房间 1–9' : 'Jump to rooms 1–9'}
      description={zh ? '录入修饰键 + 数字 1，整组 1–9 一起更新。' : 'Record the modifiers with 1 to update all nine slots.'}>
      <KeyCapture parts={hotkeyParts({ mods: keys.slotMods, vk: 0x31 }, 'mac')} requireModifier onCapture={slot} />
    </SettingRow>
    {(['previous', 'next'] as const).map((field) => <SettingRow key={field} icon={<Keyboard24Regular />}
      title={field === 'previous' ? (zh ? '上一房间' : 'Previous room') : (zh ? '下一房间' : 'Next room')}>
      <KeyCapture parts={hotkeyParts(keys[field], 'mac')} requireModifier onCapture={(c) => void apply({ ...keys, [field]: c })} />
    </SettingRow>)}
    <Button appearance="subtle" onClick={() => void apply(DEFAULT_CQZ_ROOM_KEYS)}>{zh ? '恢复切房默认键' : 'Reset room shortcuts'}</Button>
    {error && <p role="alert" className="rowError">{error}</p>}
  </details>;
}

export function RoomSection({ settings: s, update, lengthUnit, roomShortcuts }: { settings: Settings; update: Update; lengthUnit: string; roomShortcuts?: boolean }) {
  const t = useText();
  const room = useRoomState();
  const desk = useDesk(api.cqzDesk);
  const [cqz, setCqz] = useState<CqzState | null>(null);
  useEffect(() => {
    let live = true;
    let changed = false;
    const unlisten = api.onCqz((state) => { changed = true; if (live) setCqz(state); });
    void api.cqz('get').then((state) => { if (live && !changed) setCqz(state); }).catch(() => {});
    return () => { live = false; unlisten(); };
  }, []);
  const [textKeyError, setTextKeyError] = useState<string | null>(null);
  const [panelKeyError, setPanelKeyError] = useState<string | null>(null);
  if (!room) return null;
  // The picker opens at the custom colour when there is one, else at the palette entry in use.
  const pickerValue = tagHex(s.tagColorCustom ?? tagRgbFromHex(TAG_COLORS[s.tagColor] ?? TAG_COLORS[0]) ?? [255, 255, 255]);
  return (
    <>
      <NameRow value={s.displayName} onSave={(displayName) => void update({ displayName })} />
      <SettingRow icon={<Color24Regular />} title={t.roomColor} description={t.roomColorCustomHint}>
        <div className="swatches">
          <div className="swatchRow" role="radiogroup" aria-label={t.roomColor}>
            {TAG_COLORS.map((c, i) => {
              const on = !s.tagColorCustom && s.tagColor === i;
              return (
                <button key={c} type="button" role="radio" aria-checked={on} aria-label={t.roomColorLabel(i + 1)}
                  className={`swatch${on ? ' sel' : ''}`} style={{ background: c }}
                  onClick={() => void update({ tagColor: i, tagColorCustom: null })} />
              );
            })}
          </div>
          <label className={`swatch custom${s.tagColorCustom ? ' sel' : ' unset'}`} title={t.roomColorCustom}
            style={s.tagColorCustom ? { background: tagColorCss(s.tagColor, s.tagColorCustom) } : undefined}>
            <input type="color" value={pickerValue} aria-label={t.roomColorCustom}
              onChange={(e) => {
                const picked = tagRgbFromHex(e.target.value);
                if (picked) void update({ tagColorCustom: readableTagRgb(picked) });
              }} />
          </label>
        </div>
      </SettingRow>
      {desk && api.cqzDesk ? <Desk state={desk} api={api.cqzDesk} roomShortcuts={roomShortcuts} roomKeys={s.cqzRoomKeys} zh={resolveLang(s.language, navigator.language).startsWith('zh')} /> :
        cqz && (cqz.role !== null || room.phase === 'idle') ? <CqzCard state={cqz} /> : null}
      {desk?.role === 'host' && roomShortcuts && <RoomKeySettings keys={s.cqzRoomKeys} update={update} />}
      {desk && api.platform === 'mac' && <SwitchRow icon={<Desktop24Regular />}
        title={t.lang.startsWith('zh') ? '兼容旧版跨应用快捷键' : 'Use legacy cross-app shortcuts'}
        description={t.lang.startsWith('zh')
          ? '默认关闭，不拦截其他应用的按键。开启后需要辅助功能权限，旧手势可能占用已设按键。重启 CQZ 生效。'
          : 'Off by default: other apps keep their keys. Legacy gestures need Accessibility and may intercept configured keys. Restart CQZ to apply.'}
        checked={s.cqzLegacyMacInput} onChange={(v) => void update({ cqzLegacyMacInput: v })} />}
      {!desk && !cqz?.role ? (room.phase === 'idle' ? <JoinCard /> : <InRoom room={room} allowInternet={s.allowInternet} />) : null}
      <SwitchRow icon={<SpeakerMute24Regular />} title={t.roomMute} description={t.roomMuteDesc}
        checked={s.roomMuted} onChange={(v) => void update({ roomMuted: v })} />
      <SettingRow icon={<TopSpeed24Regular />} title={t.roomLimit} description={t.roomLimitDesc} dim={s.roomMuted}>
        <Slider min={1} max={LIMIT_MAX + 1} step={1} value={toSlider(s.incomingPingLimit)} style={{ width: 200 }}
          onChange={(_, d) => void update({ incomingPingLimit: fromSlider(d.value) })} />
        <span className="value">{t.roomLimitValue(s.incomingPingLimit)}</span>
      </SettingRow>
      <SwitchRow icon={<Image24Regular />} title={t.friendEmotes} description={t.friendEmotesDesc}
        checked={s.friendEmotes} onChange={(v) => void update({ friendEmotes: v })} />
      {!desk && !cqz?.role ? (
        <SwitchRow icon={<Globe24Regular />} title={t.roomInternet} description={t.roomInternetDesc}
          checked={s.allowInternet} onChange={(v) => void update({ allowInternet: v })} />
      ) : null}
      {featureOn(s, 'roomText') ? (
        <>
          <SettingRow icon={<Chat24Regular />} title={t.roomTextStyle} description={t.roomTextStyleDesc}>
            <Dropdown style={{ minWidth: 170 }} value={textStyleLabel(t, s.roomTextStyle)} selectedOptions={[s.roomTextStyle]}
              onOptionSelect={(_, d) => {
                const style = TEXT_STYLES.find((v) => v === d.optionValue);
                if (style) void update({ roomTextStyle: style });
              }}>
              {TEXT_STYLES.map((v) => <Option key={v} value={v} text={textStyleLabel(t, v)}>{textStyleLabel(t, v)}</Option>)}
            </Dropdown>
          </SettingRow>
          {s.roomTextStyle === 'danmaku' ? (
            <>
              <SliderRow limit="danmakuSizePx" icon={<TextFontSize24Regular />} title={t.danmakuSize} value={s.danmakuSizePx}
                format={(v) => `${v} ${lengthUnit}`} onChange={(v) => void update({ danmakuSizePx: v })} />
              <SliderRow limit="danmakuSpeed" icon={<FastForward24Regular />} title={t.danmakuSpeed} description={t.danmakuSpeedDesc}
                value={s.danmakuSpeed} format={(v) => `${v.toFixed(1)}×`} onChange={(v) => void update({ danmakuSpeed: v })} />
            </>
          ) : null}
          <SettingRow icon={<Keyboard24Regular />} title={t.textShortcut} description={t.textShortcutDesc}>
            <KeyCapture parts={hotkeyParts(s.textHotkey, api.platform)} requireModifier error={textKeyError}
              onCapture={async (c) => {
                const result = await update({ textHotkey: c });
                setTextKeyError(result.ok ? null : result.error);
              }} />
          </SettingRow>
        </>
      ) : null}
      {featureOn(s, 'roomPanel') ? (
        <SettingRow icon={<Keyboard24Regular />} title={t.panelKey}
          description={t.panelKeyDesc(vkLabel(s.panelKey, api.platform))}>
          <KeyCapture parts={[vkLabel(s.panelKey, api.platform)]} requireModifier={false} error={panelKeyError}
            onCapture={async (c) => {
              const result = await update({ panelKey: c.vk });
              setPanelKeyError(result.ok ? null : result.error);
            }} />
        </SettingRow>
      ) : null}
      <SwitchRow icon={<ArrowSync24Regular />} title={t.roomRejoin} checked={s.rejoinRoom} onChange={(v) => void update({ rejoinRoom: v })} />
      <SettingRow icon={<Desktop24Regular />} title={t.roomDisplays} description={t.roomDisplaysDesc}>
        <span className="displays">
          {room.displays.map((d) => (
            <span key={d.number}>#{d.number}{d.primary ? ` ${t.roomPrimary}` : ''} · {d.width}×{d.height}</span>
          ))}
        </span>
      </SettingRow>
      {featureOn(s, 'teammate') && s.teammate.askTrigger === 'same' ? (
        <p className="desc roomNote warnText">{t.teammate.settings.askKeySameNote}</p>
      ) : null}
      <p className="desc roomNote">{t.roomPrivacy} {t.roomHelp}</p>
    </>
  );
}
