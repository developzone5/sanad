// page.mjs <0|1|2>: gives a new session one part of the page, because Claude Code cuts each output at 10,000 characters.
import { ROOT, textOf, tryGit } from '../scripts/lib.mjs';

const language = tryGit(process.cwd(), ['config', 'sanad.language']) || 'the language they write in.',
  page = textOf(ROOT + '/SANAD.md').replaceAll('{root}', ROOT);
process.stdout.write(page.replace('{language}', () => language).split(/^(?=# )/m)[process.argv[2]]);
