import { randomUUID } from 'node:crypto';
import type { CqzPrompt, CqzPromptKind } from '../../shared/cqz/desk';
import { sanitizeText } from '../../shared/roomProtocol';

type ActionPrompt = { row: CqzPrompt; timer: ReturnType<typeof setTimeout>; vote?: boolean };
export const promptKind = (a: unknown): a is CqzPromptKind => a === 'ready' || a === 'vote' || a === 'confirm';
const RESPONSE_MS = 30_000;
export class CqzPrompts {
  private readonly rows = new Map<string, ActionPrompt>();
  constructor(private readonly onChange: () => void) {}

  values(): CqzPrompt[] {
    return [...this.rows.values()].map(({ row }) => ({ ...row }));
  }

  create(roomId: string, actorId: string, name: string, kind: CqzPromptKind, text: string):
  CqzPrompt | null {
    return this.add({ id: randomUUID(), roomId, actorId, name, kind, text: sanitizeText(text),
      phase: 'pending', direction: 'out', expires: Date.now() + RESPONSE_MS });
  }

  receive(id: string, roomId: string, actorId: string, name: string, kind: CqzPromptKind, text: string): boolean {
    const previous = this.rows.get(id);
    if (previous) return previous.row.roomId === roomId && previous.row.actorId === actorId && previous.row.direction === 'in';
    return this.add({ id, roomId, actorId, name, kind, text: sanitizeText(text),
      phase: 'pending', direction: 'in', expires: Date.now() + RESPONSE_MS }) !== null;
  }

  get(id: string): CqzPrompt | undefined {
    const r = this.rows.get(id)?.row;
    return r ? { ...r } : undefined;
  }

  answer(id: string, roomId: string, actorId: string, direction: 'in' | 'out', yes: boolean): boolean {
    const p = this.rows.get(id);
    if (!p || p.row.roomId !== roomId || p.row.actorId !== actorId || p.row.direction !== direction ||
      p.row.phase !== 'pending' || p.row.expires <= Date.now()) return false;
    this.finish(p, yes ? 'accepted' : 'declined');
    return true;
  }

  beginAnswer(id: string, roomId: string, actorId: string, yes: boolean): boolean {
    const p = this.rows.get(id);
    if (!p || p.row.direction !== 'in' || p.row.roomId !== roomId || p.row.actorId !== actorId ||
      p.row.phase !== 'pending' || p.row.expires <= Date.now()) return false;
    p.vote = yes;
    p.row.phase = 'answering';
    this.onChange();
    return true;
  }

  confirmAnswer(id: string, roomId: string, actorId: string, yes: boolean): boolean {
    const p = this.rows.get(id);
    if (!p || p.row.roomId !== roomId || p.row.actorId !== actorId || p.row.direction !== 'in' ||
      p.row.phase !== 'answering' || p.vote !== yes || p.row.expires <= Date.now()) return false;
    this.finish(p, yes ? 'accepted' : 'declined');
    return true;
  }

  cancel(id: string): void {
    const p = this.rows.get(id);
    if (p && (p.row.phase === 'pending' || p.row.phase === 'answering')) this.finish(p, 'cancelled');
  }

  cancelConnection(roomId: string, actorId: string): void {
    for (const p of this.rows.values()) {
      if (p.row.roomId === roomId && p.row.actorId === actorId && (p.row.phase === 'pending' || p.row.phase === 'answering')) this.finish(p, 'cancelled');
    }
  }

  forgetRoom(roomId: string): void {
    let changed = false;
    for (const [id, entry] of this.rows) {
      if (entry.row.roomId !== roomId) continue;
      clearTimeout(entry.timer);
      this.rows.delete(id);
      changed = true;
    }
    if (changed) this.onChange();
  }

  clear(): void {
    for (const p of this.rows.values()) clearTimeout(p.timer);
    this.rows.clear();
  }

  private add(row: CqzPrompt): CqzPrompt | null {
    if ([...this.rows.values()].some((p) => p.row.phase === 'pending' && p.row.roomId === row.roomId &&
      p.row.actorId === row.actorId && p.row.direction === row.direction && p.row.kind === row.kind)) return null;
    if (this.rows.size >= 512) {
      const old = [...this.rows.values()].find((p) => p.row.phase !== 'pending' && p.row.phase !== 'answering');
      if (!old) return null;
      this.rows.delete(old.row.id);
    }
    const timer = setTimeout(() => { const p = this.rows.get(row.id); if (p) this.finish(p, 'expired'); }, RESPONSE_MS);
    timer.unref();
    this.rows.set(row.id, { row, timer }); this.onChange();
    return { ...row };
  }

  private finish(p: ActionPrompt, phase: CqzPrompt['phase']): void {
    if (p.row.phase !== 'pending' && p.row.phase !== 'answering') return;
    clearTimeout(p.timer);
    p.row.phase = phase;
    this.onChange();
  }
}
