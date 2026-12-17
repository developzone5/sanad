// v16-fix-fake-docker.mjs — a docker of the test's own for the review-services tests (2026-12-16, Codex review of PR 114,
// families 40, 50, 51 and 52). It keeps containers, volumes and networks with their compose labels, answers the calls
// review-services.mjs makes (on this PC, or as one ssh line), and records every call with its input and folder. No real
// docker, ssh or second PC is ever started: review-services.mjs takes this runner in place of its own.
import fs from 'node:fs';

const P = 'com.docker.compose.project', S = 'com.docker.compose.service';

/** The words of one ssh line, as a shell splits them: a "quoted part" is one word, its quotes dropped. */
export const sshWords = (line) => (String(line).match(/"[^"]*"|\S+/g) || []).map((x) => x.replace(/^"|"$/g, ''));

/**
 * `noise`: text a shell prints before every listing (or a function that gives it at each call). `upStatus`: the exit code of `compose up`. `skip`: services that
 * `up` does not start. `health`: the health every container reports. `fail`: kinds whose removal fails ('containers',
 * 'volumes', 'networks'); the array may be changed between calls. `failIds`: ids whose removal fails while the others
 * of the same call are removed (docker's own way). `endpoint`: what `docker context inspect` answers on this PC.
 * `mkdirStatus` / `tarStatus`: how the folder line on the second PC ends. `oldPrune`: a docker older than 23 that refuses
 * the `all` filter of `volume prune`. `onCall(words, call)`: runs before each call is answered (a test changes the world
 * there). Each call is kept as { argv, input, inputFile, cwd, env, words, endpoint }: `words` are docker's own words after
 * `docker` and its `-H <endpoint>`.
 */
export function fakeDocker({ noise = '', upStatus = 0, skip = [], health = 'healthy', fail = [], failIds = [], endpoint = 'unix:///var/run/docker.sock', mkdirStatus = 0, tarStatus = 0, oldPrune = false, onCall = null } = {}) {
  let n = 0;
  const next = () => (++n).toString(16).padStart(64, '0');
  const containers = [], volumes = [], networks = [], calls = [], removed = [], folders = new Map();
  const add = (list, id, project, service = '') => { list.push({ id, labels: { [P]: project, ...(service ? { [S]: service } : {}) } }); return id; };
  const labels = (r) => Object.entries(r.labels).map(([k, v]) => `${k}=${v}`).join(',');
  const world = { endpoint };
  const run = (argv, opts = {}) => {
    const line = argv[0] === 'ssh' ? sshWords(argv.at(-1)) : argv;
    const call = { argv, input: opts.input || '', inputFile: opts.inputFile || '', cwd: opts.cwd || '', env: opts.env, words: [], endpoint: '' };
    calls.push(call);
    if (line[0] === 'mkdir') {
      // The folder line on the second PC: `mkdir <folder> && tar -x -f - -C <folder>`, the archive on its input.
      const name = line[1];
      if (onCall) onCall(line, call);
      if (mkdirStatus || folders.has(name)) return { status: mkdirStatus || 1, stdout: '', stderr: `cannot make ${name}` };
      folders.set(name, { archive: '' });
      if (line[2] !== '&&' || line[3] !== 'tar') return { status: 0, stdout: '', stderr: '' };
      if (tarStatus) return { status: tarStatus, stdout: '', stderr: 'tar failed' };
      folders.get(name).archive = opts.inputFile && fs.existsSync(opts.inputFile) ? fs.readFileSync(opts.inputFile).toString('latin1') : '';
      return { status: 0, stdout: '', stderr: '' };
    }
    if (line[0] !== 'docker') return { status: 127, stdout: '', stderr: `not docker: ${line[0]}` };
    let w = line.slice(1);
    if (w[0] === '-H') { call.endpoint = w[1]; w = w.slice(2); }
    call.words = w;
    if (onCall) onCall(w, call);
    const filters = w.flatMap((x, i) => {
      if (w[i - 1] !== '--filter' || !x.startsWith('label=')) return [];
      const eq = x.indexOf('=', 6);
      return [[x.slice(6, eq), x.slice(eq + 1)]];
    });
    const json = w.includes('--format') && w[w.indexOf('--format') + 1] === '{{json .}}';
    const listed = (list) => list.filter((r) => filters.every(([k, v]) => r.labels[k] === v));
    const shell = typeof noise === 'function' ? noise() : noise;
    const out = (rows, key) => ({ status: 0, stdout: shell + rows.map((r) => `${json ? JSON.stringify({ [key]: r.id, Labels: labels(r) }) : r.id}\n`).join(''), stderr: '' });
    const drop = (list, kind, ids) => {
      if (fail.includes(kind)) return { status: 1, stdout: '', stderr: `cannot remove the ${kind}` };
      let bad = false;
      for (const id of ids) {
        if (failIds.includes(id)) { bad = true; continue; }
        const k = list.findIndex((r) => r.id === id);
        if (k >= 0) { removed.push(id); list.splice(k, 1); } else bad = true;
      }
      return bad ? { status: 1, stdout: '', stderr: 'some could not be removed' } : { status: 0, stdout: '', stderr: '' };
    };
    if (w[0] === 'context' && w[1] === 'inspect') return { status: 0, stdout: `${world.endpoint}\n`, stderr: '' };
    if (w[0] === 'compose') {
      if (upStatus) return { status: upStatus, stdout: '', stderr: 'pull failed' };
      const project = w[w.indexOf('-p') + 1];
      for (const s of w.slice(w.indexOf('--wait') + 1).filter((x) => !x.startsWith('-'))) if (!skip.includes(s)) add(containers, next(), project, s);
      add(volumes, `${project}_data`, project);
      add(networks, next(), project);
      return { status: 0, stdout: '', stderr: '' };
    }
    if (w[0] === 'ps') return out(listed(containers), 'ID');
    if (w[0] === 'volume' && w[1] === 'ls') return out(listed(volumes), 'Name');
    if (w[0] === 'network' && w[1] === 'ls') return out(listed(networks), 'ID');
    if (w[0] === 'inspect') {
      const ids = w.filter((x) => containers.some((c) => c.id === x));
      const withId = String(w[w.indexOf('-f') + 1] || '').startsWith('{{.Id}}');
      return { status: 0, stdout: shell + ids.map((id) => `${withId ? `${id} ` : ''}running ${health}\n`).join(''), stderr: '' };
    }
    if (w[0] === 'rm') return drop(containers, 'containers', w.slice(1).filter((x) => !x.startsWith('-')));
    if (w[0] === 'volume' && w[1] === 'rm') return drop(volumes, 'volumes', w.slice(2));
    if (w[0] === 'volume' && w[1] === 'prune') {
      if (oldPrune && w.includes('all=true')) return { status: 1, stdout: '', stderr: 'invalid filter \'all\'' };
      if (fail.includes('volumes')) return { status: 1, stdout: '', stderr: 'cannot remove the volumes' };
      return drop(volumes, 'volumes', listed(volumes).map((r) => r.id));
    }
    if (w[0] === 'network' && w[1] === 'rm') return drop(networks, 'networks', w.slice(2));
    return { status: 0, stdout: '', stderr: '' };
  };
  return { run, calls, containers, volumes, networks, removed, add, next, fail, failIds, folders, world };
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
