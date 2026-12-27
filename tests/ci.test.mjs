// What the CI of a project really runs for a pull request into one base. All projects here are made up.
import { describe, it as test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { lateAfter, newRepo, PROJECT, run, says, temp, write } from './help.mjs';
import { ciFor, reasons, yaml } from '../scripts/ci.mjs';

let count = 0;
/** Why CI does not run this file of a project, or ''. `flow` is its workflow. */
function whyNot(file, flow, more = {}, { base = 'main', changed = [file] } = {}) {
  const top = path.join(temp, 'ci' + ++count), files = { [file]: '', '.github/workflows/ci.yml': flow, ...more };
  for (const [name, text] of Object.entries(files)) write(top, name, text);
  return ciFor(top, { base, changed, tracked: Object.keys(files), read: (f) => files[f] ?? '' })(file);
}
/** A workflow for pull requests that runs these commands. */
const runs = (cmd, { on = '  pull_request:\n', job = '', step = '' } = {}) => `on:\n${on}jobs:\n  test:\n    runs-on: x\n${job}    steps:\n      - uses: actions/checkout@v4\n      - name: Test\n        run: |\n          ${cmd.replaceAll('\n', '\n          ')}\n${step}`;

describe('CI', () => {
test('the yaml of workflows and compose files is read, and what is not known is refused', () => {
  assert.deepEqual(yaml(`# a comment\non: [push, "pull_request"]\nenv: { A: 1, B: 'x: y' }\nbase: &base\n  image: a#b # why\n  tags:\n  - one\n  - two: 2\n    three: |\n      a\n       b\n\n    four: >-\n      c\n      d\nmine:\n  <<: *base\n  image: "c"\n  long: a\n    b\nempty:\n`), {
    on: ['push', 'pull_request'], env: { A: '1', B: 'x: y' }, base: { image: 'a#b', tags: ['one', { two: '2', three: 'a\n b', four: 'c d' }] }, mine: { image: 'c', tags: ['one', { two: '2', three: 'a\n b', four: 'c d' }], long: 'a b' }, empty: '',
  });
  for (const text of ['a: !tag x', 'a: *nobody', 'a: 1\n   b: 2\n  c']) assert.throws(() => yaml(text), text);
});
test('a workflow counts only when it starts for a pull request into this base with these files', () => {
  const on = (text, base = 'main') => whyNot('web/a.test.ts', runs('npx vitest run', { on: text }), {}, { base }), no = /^no workflow starts for a pull request into /;
  for (const text of ['  pull_request:\n', '  pull_request:\n    branches: [main, "release/**"]\n', '  pull_request:\n    paths: ["web/**", "!web/docs/**"]\n', '  pull_request:\n    paths-ignore:\n      - docs/**\n', '  pull_request:\n    types: [opened, synchronize]\n']) assert.equal(on(text), '', text);
  assert.equal(on('  pull_request:\n    branches: [main, "release/**"]\n', 'release/1/2'), '');
  for (const text of ['  push:\n', '  workflow_dispatch:\n', '  pull_request_target:\n', '  pull_request:\n    branches: [staging]\n', '  pull_request:\n    branches: ["**", "!main"]\n', '  pull_request:\n    branches-ignore: [ma*]\n', '  pull_request:\n    paths: ["api/**"]\n', '  pull_request:\n    paths: ["web/**", "!web/*.ts"]\n', '  pull_request:\n    paths-ignore: ["**/*.ts"]\n', '  pull_request:\n    types: [labeled]\n']) assert.match(on(text), no, text);
});
test('it follows the scripts of the project to the test tool, in the folder where the step stands', () => {
  const pkg = (scripts, more) => JSON.stringify({ scripts, ...more }), file = 'web/src/a.test.ts', web = { 'web/package.json': pkg({ test: 'npm run unit -- --coverage', unit: 'vitest run' }, { name: 'page' }), 'package.json': pkg({ test: 'eslint .' }) };
  for (const [cmd, how] of [['npm test', { step: '        working-directory: web\n' }], ['npm test', { job: '    defaults:\n      run:\n        working-directory: ./web\n' }], ['cd web && npm ci\nnpm test'], ['npm --prefix web test'], ['pnpm -r test'], ['pnpm --filter page test'], ['yarn workspace page test'], ['make web-test'], ['bash tools/test.sh'], ['(cd api && npm ci)\ncd web && npm test'], ['pushd web\npushd ../api && npm ci\npopd\nnpm test'], ['(cd web && (cd ../api; npm ci) && npm test)'], ['pushd web > /dev/null\nnpm test\npopd > /dev/null'], ['cd web 2>&1 >/dev/null && npm test'], ['cd "web"\nnpm test'], ['cd ${{ matrix.part }}\nnpm run unit', { job: '    strategy:\n      matrix:\n        part: [api, web]\n' }]])
    assert.equal(whyNot(file, runs(cmd, how), { ...web, Makefile: 'web-test:\n\t@cd web && npm test\n', 'tools/test.sh': 'cd web\nnpm test\n' }), '', cmd);
  for (const cmd of ['(cd web && npm ci)\nnpm test', '(cd web)\nnpm test', '(\n  cd web\n  npm ci\n)\nnpm test', 'pushd web\nnpm ci\npopd\nnpm test', 'pushd web >/dev/null\nnpm ci\npopd >/dev/null\nnpm test', 'cd "$DIR"\ncd ..\ncd web && npm test']) assert.match(whyNot(file, runs(cmd), web), /^no workflow runs this kind of test/, cmd);
  assert.match(whyNot(file, runs('npm test'), web), /^no workflow runs this kind of test for a pull request into main$/, 'the script of another folder');
  const action = { '.github/actions/t/action.yml': 'runs:\n  using: composite\n  steps:\n    - run: npx vitest\n      shell: bash\n', '.github/workflows/r.yml': 'on:\n  workflow_call:\njobs:\n  t:\n    steps:\n      - run: npx vitest\n' };
  assert.equal(whyNot(file, 'on: pull_request\njobs:\n  a:\n    steps:\n      - uses: ./.github/actions/t\n', action), ''); assert.equal(whyNot(file, 'on: pull_request\njobs:\n  a:\n    uses: ./.github/workflows/r.yml\n', action), '');
});
test('a step that may not run, that hides its fault, or that takes only some tests does not count', () => {
  const file = 'web/a.test.ts', all = (cmd, how) => whyNot(file, runs(cmd, how));
  assert.equal(all('npx vitest run', { step: "        if: github.event_name == 'pull_request' && github.base_ref == 'main'\n" }), '');
  for (const [cmd, how] of [['npx vitest', { step: "        if: github.ref == 'refs/heads/main'\n" }], ['npx vitest', { step: '        continue-on-error: true\n' }], ['npx vitest || true'], ['npx vitest | tee log'], ['if [ -n "$X" ]; then\n  npx vitest\nfi'], ['npx vitest', { job: "    needs: changes\n    if: needs.changes.outputs.web == 'true'\n" }], ['echo npx vitest']])
    assert.match(all(cmd, how), /^no workflow runs this kind of test/, cmd);
  for (const [cmd, why] of [['npx vitest --project api', 'has the option --project'], ['npx vitest run api/', 'names other files'], ['npx vitest --shard=1/4', 'has the option --shard'], ['npx vitest run --coverage unit', 'names other files'], ['npx vitest --bail 1 --reporter verbose unit', 'names other files'], ['npx vitest --run $ARGS', 'names its files in a way that only CI knows'], ['npx vitest --silent ${{ inputs.files }}', 'names its files in a way that only CI knows'], ['npx vitest --mine', 'has the option --mine'], ['cd api && npx vitest', null]])
    assert.match(all(cmd), why ? new RegExp(`^the vitest of CI ${why}$`) : /^no workflow/, cmd);
});
test('the settings of vitest and jest: a file that they leave out is not run by CI, and what cannot be read for certain does not count', () => {
  const vitest = (config, file = 'web/a.test.ts', name = 'web/vitest.config.ts') => whyNot(file, runs('cd web && npx vitest run'), { [name]: config }), left = /leaves it out in its settings$/, hidden = /has settings that only it can work out$/;
  const own = (more) => `import { configDefaults, defineConfig } from 'vitest/config';\nexport default defineConfig({ plugins: [react()], test: { ${more} } });\n`;
  for (const more of ["environment: 'jsdom'", "exclude: [...configDefaults.exclude, '**/*.integration.test.ts']", "include: ['**/*.{test,spec}.?(c|m)[jt]s?(x)'], coverage: { include: ['src/**'], exclude: ['a.test.ts'] }"]) assert.equal(vitest(own(more)), '', more);
  // A plugin has lists of its own.
  const beside = (plugin, more) => own(more).replace('react()', plugin); assert.equal(vitest(beside("svgr({ include: '**/*.svg', exclude: ['a.test.ts'] })", "environment: 'jsdom'")), ''); assert.match(vitest(beside("dts({ include: ['src/**/*.ts'] })", "include: ['src/unit/**/*.test.ts']"), 'web/src/db/a.test.ts'), left);
  for (const more of ["exclude: ['**/*.integration.test.ts']", "exclude: [\n  'x', // why\n  \"src/**/*.integration.*\",\n]", "include: ['src/unit/**/*.test.ts']"]) assert.match(vitest(own(more), 'web/src/a.integration.test.ts'), left, more);
  for (const config of [own('exclude: others'), own('include'), own('projects: [1]'), own("exclude: ['!(a)*']"), own('...base'), "import base from '../base';\n" + own(''), 'export default { test: shared }', own('') + own(''), 'const test = {};\nexport default { test };']) assert.match(vitest(config), hidden, config);
  assert.match(vitest("export default { test: { exclude: ['a.*'] } }", 'web/a.test.ts', 'web/vite.config.js'), left); assert.match(vitest('', 'web/__tests__/a.ts'), left, 'vitest itself does not find this name'); assert.match(vitest('export default []', 'web/a.test.ts', 'web/vitest.workspace.ts'), hidden);
  const jest = (config, file = 'web/a.test.ts', name = 'web/jest.config.js') => whyNot(file, runs('cd web && npx jest --ci'), { [name]: config });
  for (const config of ["module.exports = { preset: 'ts-jest', testPathIgnorePatterns: ['/node_modules/', '<rootDir>/dist/'] };", "module.exports = { roots: ['<rootDir>'], testMatch: ['<rootDir>/**/*.test.ts'] };"]) assert.equal(jest(config), '', config);
  for (const config of ["module.exports = { testPathIgnorePatterns: ['a\\\\.test'] };", "module.exports = { testMatch: ['**/*.unit.ts'] };", "module.exports = { testRegex: 'unit' };", "module.exports = { roots: ['<rootDir>/src'] };"]) assert.match(jest(config), left, config);
  assert.match(jest('{"jest":{"testPathIgnorePatterns":["a.test"]}}', 'web/a.test.ts', 'web/package.json'), left); for (const config of ["module.exports = { projects: ['a'] };", "module.exports = { preset: './shared' };", 'module.exports = { preset: "../../jest.preset.js" };', 'module.exports = { preset };'.replace('preset', 'preset: ours')]) assert.match(jest(config), hidden, config); assert.match(jest("module.exports = { ...require('../jest.base') };"), hidden);
});
test('turbo: its filter counts wherever it stands, and several together', () => {
  const pkg = (name) => JSON.stringify({ name, scripts: { test: 'vitest run' } }), repo = { 'package.json': '{}', 'apps/web/package.json': pkg('web'), 'apps/api/package.json': pkg('api') }, ask = (cmd) => whyNot('apps/api/a.test.ts', runs(cmd), repo);
  for (const cmd of ['npx turbo run test', 'npx turbo run test --filter=api', 'npx turbo --filter web run test --filter api', 'npx turbo test --filter=./apps/api -- --coverage']) assert.equal(ask(cmd), '', cmd);
  for (const cmd of ['npx turbo run test --filter=web', 'npx turbo run test --filter web', 'npx turbo --filter=web test', "npx turbo run test --filter='...[origin/main]'", 'npx turbo run test --affected']) assert.match(ask(cmd), /^no workflow runs this kind of test|has the option --affected/, cmd);
  // npm takes its own options behind the script too.
  const root = (cmd) => whyNot('apps/api/a.test.ts', runs(cmd), { ...repo, 'package.json': pkg('root') });
  for (const cmd of ['npm test', 'npm test --silent -- --coverage', 'npm test -w web -w api', 'npm test --workspace=api', 'npm run test --workspaces']) assert.equal(root(cmd), '', cmd);
  for (const cmd of ['npm test -w web', 'npm test --workspace=web', 'npm test --prefix apps/web']) assert.match(root(cmd), /^no workflow runs this kind of test/, cmd); assert.match(root('npm test unit'), /names other files$/);
});
test('.NET, Python and Go: the project, the folder, and the tests that a filter leaves out', () => {
  const net = { 'T/T.csproj': '', 'App.sln': '"T\\T.csproj"', 'Other.sln': 'x' }, slow = { ...net, 'T/ATests.cs': '[Trait("Category", "Slow")]' }, ask = (cmd, more = net) => whyNot('T/ATests.cs', runs(cmd), more);
  for (const cmd of ['dotnet test App.sln', 'dotnet test T', 'dotnet test T/T.csproj -c Release --no-build --filter Category!=Slow']) assert.equal(ask(cmd), '', cmd);
  assert.equal(ask('dotnet test Other.sln'), 'the dotnet test of CI runs another test project');
  assert.equal(ask('dotnet test App.sln --filter Category!=Slow', slow), 'the dotnet test of CI leaves out Slow');
  assert.match(ask('dotnet test App.sln --filter Name~Fast'), /runs only `Name~Fast`$/);
  assert.equal(ask('dotnet test App.sln', { ...net, 'T/ATests.cs': 'Environment.GetEnvironmentVariable("TEST_DB")' }), 'CI does not set TEST_DB');
  const py = (cmd, more) => whyNot('api/tests/test_a.py', runs(cmd), { 'api/pyproject.toml': '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n', ...more });
  for (const cmd of ['cd api\nuv run pytest -n auto', 'python -m pytest api/tests', 'cd api && poetry run pytest -m "not slow"']) assert.equal(py(cmd), '', cmd);
  assert.match(py('cd api && pytest -m "not slow"', { 'api/tests/test_a.py': '@pytest.mark.slow' }), /leaves out slow$/); assert.match(py('pytest api/other'), /names other files$/); assert.match(py('pytest api --ignore=api/tests'), /ignores its folder$/); assert.match(py('pytest api --ignore api/tests --ignore api/other'), /ignores its folder$/); assert.match(py('pytest -k fast'), /has the option -k$/); assert.match(py('cd api && pytest -q $PYTEST_ARGS'), /only CI knows$/); assert.match(ask('dotnet test --no-build $PROJECT'), /only CI knows$/); assert.equal(ask('dotnet test App.sln -v q /p:CollectCoverage=true --logger trx'), '');
  assert.equal(whyNot('pkg/a_test.go', runs('go test -race ./...')), ''); assert.match(whyNot('pkg/a_test.go', runs('go test ./cmd')), /names its own files$/);
});
test('the workflow names only a service of a compose file: what that service runs is read there, or in its Dockerfile', () => {
  const file = 'backend/tests/test_a.py', flow = runs('docker-compose run --rm loans-pytest'), compose = (service) => `x-common: &common\n  build: ./backend\n  volumes:\n    - ./backend:/app\nservices:\n  db:\n    image: postgres:17\n  loans-pytest:\n    <<: *common\n${service}`,
    ask = (service, more = {}, text = '') => whyNot(file, flow, { 'docker-compose.yml': compose(service), [file]: text, ...more });
  assert.doesNotMatch(flow, /[^-]pytest/);
  for (const command of ['pytest', 'sh -c "alembic upgrade head && pytest /app/tests"', '["pytest", "-q"]', 'bash -c "cd /app && python -m pytest"']) assert.equal(ask(`    command: ${command}\n`), '', command);
  assert.equal(ask('    environment:\n      TEST_DB: x\n    command: pytest\n', {}, 'os.environ["TEST_DB"]'), '', 'the service sets it'); assert.equal(ask('    command: pytest\n', {}, 'os.environ["TEST_DB"]'), 'CI does not set TEST_DB');
  assert.equal(ask('', { 'backend/Dockerfile': 'FROM python\nWORKDIR /app\nCMD ["pytest"]\n' }), '');
  assert.match(ask('    command: pytest tests/unit\n', { 'backend/tests/unit/test_b.py': '' }), /names other files$/); assert.match(ask('    command: python main.py\n'), /^no workflow runs this kind/);
  assert.equal(whyNot(file, runs('docker compose -f ops/ci.yml up --exit-code-from t'), { 'ops/ci.yml': 'services:\n  t:\n    build: ../backend\n    command: pytest\n' }), '');
});
test('another CI, a file that cannot be read, and none at all: CI does not run it for certain', () => {
  const top = path.join(temp, 'ci-none'), ask = (files) => ciFor(top, { base: 'main', changed: [], tracked: Object.keys(files), read: (f) => files[f] })('a.test.js');
  assert.equal(ask({}), 'there is no CI file here'); assert.equal(ask({ '.gitlab-ci.yml': 'test: vitest' }), '.gitlab-ci.yml cannot be read for certain'); assert.equal(ask({ '.github/workflows/a.yml': 'on: !x' }), '.github/workflows/a.yml cannot be read for certain');
  assert.deepEqual(reasons((f) => (f === 'a' ? '' : 'none'), ['a', 'b', 'c', 'd', 'e', 'f']), ['none: b, c, d, e and 1 more']);
});
test('check runs all the tests that CI does not run for this base, and only the nearest when CI does', async () => {
  const files = { ...PROJECT }; for (let i = 0; i < 70; i++) files[`tests/page${i}.test.js`] = "import test from 'node:test';\nimport '../late.js';\ntest('page', () => {});\n";
  const check = async (flow, wanted) => { const dir = newRepo({ files: { ...files, '.github/workflows/ci.yml': flow } }); lateAfter(dir, 9); return says(run('scripts/check.mjs', [], { cwd: dir }), wanted, 0); };
  await check(runs('dotnet test'), /passed[^\n]* 71 test\(s\) ran[^]*- 70 more test file\(s\) ran here too, because CI does not run them/);
  await check(runs('npm test', { on: '  pull_request:\n    branches: [staging]\n' }), / 71 test\(s\) ran/);
  await check(runs('npm test'), /passed[^\n]* 1 test\(s\) ran[^]*- 70 more test file\(s\) use the changed code and are left to CI, which runs them for a pull request into main/);
});
});
