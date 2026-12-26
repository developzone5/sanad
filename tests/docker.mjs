// A stand-in for Docker. It writes down what it is told, and `compose run` runs the command on this machine. No test needs a real one.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const folder = process.env.FAKE_DOCKER, args = process.argv.slice(2), said = args.join(' ');
const { COMPOSE_FILE = '', COMPOSE_PROJECT_NAME: project } = process.env;
const file = (name) => path.join(folder, name);
const load = (name) => (fs.existsSync(file(name)) ? JSON.parse(fs.readFileSync(file(name), 'utf8')) : []);
const save = (name, value) => fs.writeFileSync(file(name), JSON.stringify(value));
const end = (code, text = '') => { if (text) console.log(text); process.exit(code); };
fs.appendFileSync(file('docker.log'), said + '\n');

if (fs.existsSync(file('off')) && !said.includes(' config ')) {
  console.error('failed to connect to the docker API at npipe:////./pipe/docker_engine');
  end(1);
}
if (args[0] === 'compose') {
  const own = COMPOSE_FILE.split(path.delimiter).find((f) => f.endsWith('-own.yml'));
  if (own) fs.writeFileSync(file('own.yml'), fs.readFileSync(own)); // two at once: on Windows a copy locks the file, this does not
  if (said.includes(' config ')) end(0, fs.readFileSync(file('config.json'), 'utf8').replaceAll('PROJECT', project).replaceAll('CWD', JSON.stringify(process.cwd()).slice(1, -1)));
  if (args[1] === 'build') save('images', [...load('images'), /image: (sanad2\S+)/.exec(fs.readFileSync(own, 'utf8'))[1]]);
  if (args[1] === 'pull') save('images', [...load('images'), 'postgres:16']);
  if (args[1] === 'up') save('running', [...load('running'), project]);
  if (args[1] === 'up' && load('left').length) save('left', ['nothing']);
  if (args[1] === 'run') {
    if (load('left').includes('data')) end(1, '--- FAIL: the data of another run (0.00s)');
    const { status } = spawnSync(args.slice(args.indexOf('tests') + 1).join(' '), { shell: true, stdio: 'inherit' });
    if (status && load('left').length) save('left', ['data']); // a test that fails leaves data in this database
    end(status);
  }
  end(0);
}
if (said.startsWith('info')) end(0, '8');
if (said.includes('Config.Volumes')) end(0, '{"/data/of/the/image":{}}');
if (said.startsWith('image inspect')) end(load('images').includes(args.at(-1)) ? 0 : 1, load('images').includes(args.at(-1)) ? 'id-1' : '');
if (said.startsWith('ps -aq')) end(0, load('running').filter((name) => said.endsWith('=' + name)).join('\n'));
if (said.startsWith('ps -a')) end(0, load('running').join('\n'));
if (args[0] === 'rm') save('running', load('running').filter((name) => !args.includes(name)));
end(0);
