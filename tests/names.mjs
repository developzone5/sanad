// names.mjs <base> <head>: for CI. Fails when a commit names an AI as author, committer or maker.
import { git } from '../scripts/lib.mjs';
import { aiIn, isAiName } from '../hooks/secrets.mjs';

const bad = git(process.cwd(), ['log', '--format=%h%x00%an <%ae> %cn <%ce>%x00%B%x01', `${process.argv[2]}..${process.argv[3]}`]).split('\x01')
  .map((c) => c.trim().split('\0')).filter(([sha, who, text]) => sha && (isAiName(who) || aiIn(text)));
for (const [sha] of bad) console.log(`commit ${sha} names an AI`);
process.exitCode = bad.length ? 1 : 0;
