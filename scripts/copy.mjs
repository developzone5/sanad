// copy.mjs: a throwaway copy of the project on one commit, outside the project. prove takes rules out there, and check asks there what
// was red before the change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git } from './lib.mjs';

/** Makes the copy. Gives its folder `dir`, a folder beside it for the outputs, and how to take both away. */
export function copyOf(top, commit = 'HEAD', more = []) {
  const place = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'sanad-copy-')),
    dir = path.join(place, 'copy'),
    links = [];
  const end = () => {
    for (const link of links) fs.unlinkSync(link); // the link only; the real packages stay
    git(top, ['worktree', 'remove', '--force', dir]);
    if (fs.existsSync(dir)) console.log(`${dir} is still there`);
    else fs.rmSync(place, { recursive: true, force: true });
  };
  git(top, ['worktree', 'add', '-q', '--detach', dir, commit]);
  try {
    // The packages and `more` folders are borrowed, not copied.
    const files = git(dir, ['ls-files', '-z']).split('\0'),
      homes = files.filter((f) => /(?:^|\/)(?:package\.json|pyproject\.toml|requirements\.txt)$/.test(f)).map((f) => path.dirname(f));
    for (const folder of homes.flatMap((home) => ['node_modules', '.venv', 'venv'].map((name) => path.join(home, name))).concat(more)) {
      const link = path.resolve(dir, folder),
        real = path.resolve(top, folder);
      if (!fs.existsSync(real) || fs.existsSync(link)) continue;
      fs.mkdirSync(path.dirname(link), { recursive: true });
      fs.symlinkSync(real, link, 'junction');
      links.push(link);
    }
  } catch (e) {
    end();
    throw e;
  }
  return { dir, runs: path.join(place, 'run'), end };
}
