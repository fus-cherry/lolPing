export type RoomPhase = 'open' | 'paused' | 'closed' | 'archived';
export type MemberPhase = 'online' | 'offline';
export type RequestPhase = 'pending' | 'approved' | 'rejected' | 'expired' | 'withdrawn';
export type DeskRoom = { id: string; name: string; phase: RoomPhase; epoch: number; pinned: boolean; muted: boolean; onlyTasks?: boolean };
export type DeskMember = { id: string; roomId: string; name: string; phase: MemberPhase; session: string };
export type DeskRequest = { id: string; roomId: string; actorId: string; name: string; roomEpoch: number; phase: RequestPhase; expires: number };
export type DeskInbox =
  | { id: string; roomId: string; kind: 'message'; actorId: string; text: string; unread: boolean; task: boolean; time: number }
  | { id: string; roomId: string; kind: 'join'; actorId: string; request: DeskRequest; time: number };
export type DeskAudience = {
  roomId: string; roomEpoch: number;
  options: ReadonlyArray<{ id: string; session: string }>;
};
export type DeskSelection = 'all' | readonly string[];
export type DeskError = 'invalid' | 'duplicate' | 'capacity' | 'roomClosed' | 'roomPaused' | 'stale' | 'empty' | 'invalidTarget';
export type DeskResult<T> = { ok: true; value: T } | { ok: false; error: DeskError };
export const CQZ_LIMITS = { openRooms: 16, onlinePerRoom: 16, totalOnline: 64, roomName: 32, pendingPerRoom: 32, requestMs: 90_000 };

export type CqzDispatch = { id: string; roomId: string; text: string; recipients: Record<string, 'waiting' | 'delivered' | 'unconfirmed'> };
export type CqzGuestView = {
  phase: 'idle' | 'connecting' | 'waiting' | 'online' | 'disconnected' | 'rejected' | 'error';
  roomName: string; hostName: string; error: string | null; prompts?: CqzPrompt[];
  history: { id: string; text: string; direction: 'in' | 'out'; state: 'waiting' | 'delivered' | 'unconfirmed' }[];
};
export type CqzDeskNavigation = { id: string; view: 'rooms' | 'inbox'; roomId?: string; compose?: boolean; create?: boolean; eventId?: string };
export type CqzDeskState =
  | { role: 'host'; network: 'starting' | 'online' | 'unavailable' | 'disabled'; rooms: DeskRoom[]; lastRoomId?: string; keepHistory?: boolean; members: DeskMember[]; inbox: DeskInbox[]; sends: CqzDispatch[]; navigation?: CqzDeskNavigation; focusMode?: boolean; prompts?: CqzPrompt[]; signalTargets?: Record<string, string>; signalSummary?: Record<string, number> }
  | { role: 'guest'; guest: CqzGuestView; navigation?: CqzDeskNavigation };
export type CqzDeskReply = { ok: boolean; error?: string; invite?: string; qr?: string; roomId?: string; results?: Record<string, boolean>; draft?: { id: string; audience: DeskAudience } };
export interface CqzDeskApi {
  state(): Promise<CqzDeskState | null>;
  onState(f: (state: CqzDeskState) => void): () => void;
  command(action: string, args?: Record<string, unknown>): Promise<CqzDeskReply>;
}

export type CqzPromptKind = 'ready' | 'vote' | 'confirm';
export type CqzPrompt = {
  id: string; roomId: string; actorId: string; name: string; kind: CqzPromptKind; text: string;
  direction: 'in' | 'out'; phase: 'pending' | 'answering' | 'accepted' | 'declined' | 'expired' | 'cancelled'; expires: number;
};
