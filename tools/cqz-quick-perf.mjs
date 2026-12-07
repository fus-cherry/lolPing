import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const dir = await mkdtemp(join(tmpdir(), 'cqz-menu-perf-'));
try {
  const js = join(dir, 'bench.cjs');
  await build({ entryPoints: ['src/main/cqz/desk.ts'], bundle: true, platform: 'node', format: 'cjs', outfile: js });
  const { CqzDesk } = createRequire(import.meta.url)(js);
  const desk = new CqzDesk();
  const unwrap = (r) => { if (!r.ok) throw Error(r.error); return r.value; };
  const rooms = Array.from({ length: 16 }, (_, i) => unwrap(desk.create('Test room ' + i)));
  const total = 4096;
  for (let i = 0; i < rooms.length; i++) {
    const r = rooms[i];
    for (let j = 0; j < 4; j++) {
      const id = 'guest-' + i + '-' + j;
      const req = unwrap(desk.request(r.id, id, 'Test ' + j));
      const m = unwrap(desk.decide(r.id, r.epoch, req.id, true));
      for (let k = 1; k <= 64; k++) unwrap(desk.receive(r.id, id, m.session, k, 'Synthetic message ' + k));
    }
  }
  assert.equal(desk.snapshot().members.length, 64);
  assert.equal(desk.snapshot().inbox.filter((e) => e.kind === 'message').length, total);
  const previous = (id) => {
    const snapshot = desk.snapshot();
    return { name: snapshot.rooms.find((r) => r.id === id)?.name, audience: desk.audience(id),
      people: snapshot.members.filter((m) => m.roomId === id && m.phase === 'online') };
  };
  const fast = (id) => desk.quickRoom(id);
  for (const r of rooms) assert.deepEqual(fast(r.id), previous(r.id));
  const a = [], b = [];
  const record = (series, run, id) => { const begin = performance.now(); run(id); series.push(performance.now() - begin); };
  for (let i = 0; i < 100; i++) { previous(rooms[i % 16].id); fast(rooms[i % 16].id); }
  for (let i = 0; i < 1000; i++) {
    const id = rooms[i % 16].id;
    if (i % 2) { record(a, previous, id); record(b, fast, id); }
    else { record(b, fast, id); record(a, previous, id); }
  }
  const describe = (xs) => {
    xs.sort((a, b) => a - b);
    return { samples: xs.length, p50Ms: +xs[499].toFixed(5), p95Ms: +xs[949].toFixed(5) };
  };
  console.log(JSON.stringify({ platform: process.platform, architecture: process.arch, node: process.version,
    rooms: rooms.length, online: 64, messages: total, generalProjection: describe(a), quickProjection: describe(b) }, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
