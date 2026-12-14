// 2026-12-11 (owner, PR #108 open item 9): an idle task registered before PR #108, on a machine without
// docker-idle.json, is removed by setup. staleTasks() is pure: these cases give it scripted task definitions only, so
// no real scheduled task is ever read, registered, changed or deleted by this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const setup = await import(pathToFileURL(path.join(ROOT, 'scripts', 'setup.mjs')).href);
const { taskNames } = setup;
function staleTasks(args) {
  assert.equal(typeof setup.staleTasks, 'function', 'setup.mjs exports staleTasks');
  return setup.staleTasks(args);
}

const IDLE = { name: 'Sanad Docker Idle Stop', ifApp: false, ifConfig: true };
const START = { name: 'Sanad Docker Start', ifApp: true, ifConfig: false };
const xmlRunning = (script) => `<Task><Actions><Exec><Command>powershell.exe</Command><Arguments>-NoProfile -File &quot;${script}&quot;</Arguments></Exec></Actions></Task>`;
const OLD_IDLE = 'C:\\Users\\dev\\.claude\\plugins\\cache\\sanad\\sanad\\0.9.0\\scripts\\docker\\idle-stop.ps1';
const NEW_IDLE = 'C:\\Users\\dev\\.claude\\plugins\\cache\\sanad\\sanad\\1.0.0\\scripts\\docker\\idle-stop.ps1';
const lookupOf = (map) => (name) => (name in map ? map[name] : null);

test('[item 9] no docker-idle.json and an idle task that runs idle-stop.ps1: the task is stale', () => {
  const lookup = lookupOf({ [IDLE.name]: xmlRunning(OLD_IDLE) });
  assert.deepEqual(staleTasks({ names: [IDLE, START], app: true, config: false, lookup }), [IDLE.name]);
  assert.deepEqual(staleTasks({ names: [IDLE], app: false, config: false, lookup: lookupOf({ [IDLE.name]: xmlRunning(NEW_IDLE) }) }), [IDLE.name], 'this folder\'s copy too');
});

test('[item 9] with docker-idle.json the idle task stays', () => {
  const lookup = lookupOf({ [IDLE.name]: xmlRunning(OLD_IDLE) });
  assert.deepEqual(staleTasks({ names: [IDLE], app: true, config: true, lookup }), []);
});

test('[item 9] a task that is not registered is nothing to remove', () => {
  assert.deepEqual(staleTasks({ names: [IDLE], app: true, config: false, lookup: () => null }), []);
  assert.deepEqual(staleTasks({ names: [IDLE], app: true, config: false, lookup: () => undefined }), []);
});

test('[item 9] a task of the same name that runs another script is the user\'s own and stays', () => {
  const lookup = lookupOf({ [IDLE.name]: xmlRunning('C:\\tools\\my-idle.ps1') });
  assert.deepEqual(staleTasks({ names: [IDLE], app: true, config: false, lookup }), []);
  const other = lookupOf({ [IDLE.name]: xmlRunning('C:\\tools\\scripts\\docker\\my-idle-stop.ps1') });
  assert.deepEqual(staleTasks({ names: [IDLE], app: true, config: false, lookup: other }), []);
});

test('[item 9] only idle-stop.ps1 tasks are removed: a start task without the Docker app stays', () => {
  const lookup = lookupOf({ [START.name]: xmlRunning('C:\\x\\scripts\\docker\\start.ps1') });
  assert.deepEqual(staleTasks({ names: [START], app: false, config: true, lookup }), []);
});

test('[item 9] a task whose condition holds is never looked up', () => {
  const asked = [];
  staleTasks({ names: [IDLE, START], app: true, config: true, lookup: (n) => { asked.push(n); return null; } });
  assert.deepEqual(asked, []);
});

test('[item 9] the real task script still marks the idle task with the config condition', () => {
  const names = taskNames(fs.readFileSync(path.join(ROOT, 'scripts', 'docker', 'register-tasks.ps1'), 'utf8'));
  const idle = names.find((t) => t.ifConfig);
  assert.ok(idle, 'register-tasks.ps1 registers a task only when docker-idle.json exists: ' + JSON.stringify(names));
  assert.deepEqual(staleTasks({ names, app: true, config: false, lookup: lookupOf({ [idle.name]: xmlRunning(OLD_IDLE) }) }), [idle.name]);
});

test('[item 9] no names, an empty list: nothing to remove', () => {
  assert.deepEqual(staleTasks({ names: [], app: false, config: false, lookup: () => xmlRunning(OLD_IDLE) }), []);
  assert.deepEqual(staleTasks({ names: undefined, app: false, config: false, lookup: () => xmlRunning(OLD_IDLE) }), []);
});
