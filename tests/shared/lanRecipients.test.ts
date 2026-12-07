import { describe, expect, it } from 'vitest';
import { parseCqzBuildRole, planLanAudience, resolveLanAudience } from '../../src/shared/lanRecipients';

const a = { id: 'pair-a', name: '客端' };
const b = { id: 'pair-b', name: '客端' };
const c = { id: 'pair-c', name: '新客端' };

describe('LAN recipients', () => {
  it('skips selection only with exactly one online pair', () => {
    expect(planLanAudience([])).toEqual({ kind: 'offline' });
    const direct = planLanAudience([a]);
    expect(resolveLanAudience(direct, [], [a, b])).toEqual({ ok: true, ids: [a.id] });
    expect(resolveLanAudience(direct, [], [b])).toEqual({ ok: false, reason: 'changed' });
  });

  it('requires an explicit selection and distinguishes duplicate display names', () => {
    const audience = planLanAudience([a, b]);
    expect(resolveLanAudience(audience, [], [a, b])).toEqual({ ok: false, reason: 'empty' });
    expect(resolveLanAudience(audience, [b.id], [a, b])).toEqual({ ok: true, ids: [b.id] });
    expect(resolveLanAudience(audience, [b.id, a.id, b.id], [a, b])).toEqual({ ok: true, ids: [b.id, a.id] });
  });

  it('does not include newly paired devices or silently send to only some selected devices', () => {
    const audience = planLanAudience([a, b]);
    expect(resolveLanAudience(audience, 'all', [a, b, c])).toEqual({ ok: true, ids: [a.id, b.id] });
    expect(resolveLanAudience(audience, 'all', [a, c])).toEqual({ ok: false, reason: 'changed' });
    expect(resolveLanAudience(audience, [c.id], [a, b, c])).toEqual({ ok: false, reason: 'changed' });
  });
});

describe("parseCqzBuildRole", () => {
  it("accepts only host and guest in the signed package manifest", () => {
    expect(parseCqzBuildRole(JSON.stringify({ cqzBuildRole: "host" }))).toBe("host");
    expect(parseCqzBuildRole(JSON.stringify({ cqzBuildRole: "guest" }))).toBe("guest");
    for (const manifest of ["{}", "null", "false", "invalid", JSON.stringify({ cqzBuildRole: "classic" })]) {
      expect(parseCqzBuildRole(manifest)).toBeNull();
    }
  });
});
