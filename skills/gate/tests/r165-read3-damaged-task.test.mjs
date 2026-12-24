import './safe-env.mjs';
// 2026-12-22 (review of 1.6.5): a task whose task.json was damaged or lost gets a new start time at its next start, and the owner's
// "not on the second PC" was read as another task's: the repository was copied there. The second PC is a stand-in.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { askSecondPc } from './second-pc-fixture.mjs';
import { newRoot, repository, standIn, windowsOnly } from './read2-stand-in.mjs';

const root = newRoot('r165-read3-task-');
test.after(() => { try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* the temp cleaner */ } });

const DAMAGE = {
  'a damaged task.json': (file) => fs.writeFileSync(file, '{"version":1,"repo":'),
  'an empty one': (file) => fs.writeFileSync(file, ''),
  'one that is gone': (file) => fs.rmSync(file),
};

test('[1.6.5 read 3] the owner\'s "not on the second PC" stays when the task\'s record is written new', windowsOnly, async () => {
  for (const [kind, damage] of Object.entries(DAMAGE)) {
    const p = standIn(root), w = repository(root), notes = path.join(w.repo, '..', 'notes');
    askSecondPc(w.repo, { state: p.state, notes, asked: false, off: true });
    const start = () => p.sanad(w.repo, ['start', '--repo', w.repo, '--notes', notes, '--engine', 'claude']);
    damage(path.join(notes, 'task.json'));
    for (const time of ['the first start', 'the next one']) {
      const r = await start();
      assert.match(r.out, /^START: /m, `${kind}: ${r.all}`);
      assert.deepEqual([p.calls(), p.folders(), w.config('sanad.remoteRepo')], [[], [], ''], `${kind}, ${time}: nothing is copied`);
      assert.match(r.out, /^MODE: one PC — the owner said not on /m, `${kind}, ${time}`);
    }
  }
});

test('[1.6.5 read 3] an ask to use the second PC is not carried over, and a task he said nothing about still goes there', windowsOnly, async () => {
  const p = standIn(root), w = repository(root), notes = path.join(w.repo, '..', 'notes');
  askSecondPc(w.repo, { state: p.state, notes });
  const saved = fs.readFileSync(path.join(notes, 'second-pc.json'), 'utf8');
  fs.writeFileSync(path.join(notes, 'task.json'), '{');
  const r = await p.sanad(w.repo, ['start', '--repo', w.repo, '--notes', notes, '--engine', 'claude']);
  assert.equal(fs.readFileSync(path.join(notes, 'second-pc.json'), 'utf8'), saved, 'his words for the earlier task stay as they were');
  assert.match(w.config('sanad.remoteRepo'), /\/sanad-clones\/repo-[0-9a-f]{6}$/, r.all);
});
