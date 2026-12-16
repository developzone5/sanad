// v16-fix-fake-docker.mjs — a docker of the test's own for the review-services tests (2026-12-16, Codex review of PR 114,
// families 40, 50, 51 and 52). It keeps containers, volumes and networks with their compose labels, answers the calls
// review-services.mjs makes (on this PC, or as one ssh line), and records every call with its input and folder. No real
// docker, ssh or second PC is ever started: review-services.mjs takes this runner in place of its own.
const P = 'com.docker.compose.project', S = 'com.docker.compose.service';

/**
 * `noise`: text a shell prints before every listing. `upStatus`: the exit code of `compose up`. `skip`: services that
 * `up` does not start. `health`: the health every container reports. `fail`: kinds whose removal fails ('containers',
 * 'volumes', 'networks'); the array may be changed between calls.
 */
export function fakeDocker({ noise = '', upStatus = 0, skip = [], health = 'healthy', fail = [] } = {}) {
  let n = 0;
  const next = () => (++n).toString(16).padStart(64, '0');
  const containers = [], volumes = [], networks = [], calls = [], removed = [];
  const add = (list, id, project, service = '') => { list.push({ id, labels: { [P]: project, ...(service ? { [S]: service } : {}) } }); return id; };
  const run = (argv, opts = {}) => {
    calls.push({ argv, input: opts.input || '', cwd: opts.cwd || '' });
    const words = argv[0] === 'ssh' ? argv.at(-1).split(' ').map((x) => x.replace(/^"|"$/g, '')) : argv;
    if (words[0] !== 'docker') return { status: 127, stdout: '', stderr: `not docker: ${words[0]}` };
    const w = words.slice(1);
    const filters = w.flatMap((x, i) => {
      if (w[i - 1] !== '--filter' || !x.startsWith('label=')) return [];
      const eq = x.indexOf('=', 6);
      return [[x.slice(6, eq), x.slice(eq + 1)]];
    });
    const listed = (list) => list.filter((r) => filters.every(([k, v]) => r.labels[k] === v)).map((r) => r.id);
    const out = (ids) => ({ status: 0, stdout: noise + ids.map((x) => `${x}\n`).join(''), stderr: '' });
    const drop = (list, kind, ids) => {
      if (fail.includes(kind)) return { status: 1, stdout: '', stderr: `cannot remove the ${kind}` };
      for (const id of ids) { removed.push(id); const k = list.findIndex((r) => r.id === id); if (k >= 0) list.splice(k, 1); }
      return { status: 0, stdout: '', stderr: '' };
    };
    if (w[0] === 'compose') {
      if (upStatus) return { status: upStatus, stdout: '', stderr: 'pull failed' };
      const project = w[w.indexOf('-p') + 1];
      for (const s of w.slice(w.indexOf('--wait') + 1).filter((x) => !x.startsWith('-'))) if (!skip.includes(s)) add(containers, next(), project, s);
      add(volumes, `${project}_data`, project);
      add(networks, next(), project);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (w[0] === 'ps') return out(listed(containers));
    if (w[0] === 'volume' && w[1] === 'ls') return out(listed(volumes));
    if (w[0] === 'network' && w[1] === 'ls') return out(listed(networks));
    if (w[0] === 'inspect') {
      const ids = w.filter((x) => containers.some((c) => c.id === x));
      return { status: 0, stdout: ids.map(() => `running ${health}\n`).join(''), stderr: '' };
    }
    if (w[0] === 'rm') return drop(containers, 'containers', w.slice(1).filter((x) => !x.startsWith('-')));
    if (w[0] === 'volume' && w[1] === 'rm') return drop(volumes, 'volumes', w.slice(2));
    if (w[0] === 'network' && w[1] === 'rm') return drop(networks, 'networks', w.slice(2));
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls, containers, volumes, networks, removed, add, next, fail };
}

/** A compose file with a database, a cache and the app itself. */
export const COMPOSE = [
  'services:',
  '  db:',
  '    image: postgres:16-alpine',
  '    environment:',
  '      POSTGRES_PASSWORD: example',
  '  cache:',
  '    image: docker.io/library/redis:7',
  '  app:',
  '    image: example/app',
  '',
].join('\n');
