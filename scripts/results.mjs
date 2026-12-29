// results.mjs: what the output of a test tool says: how many tests ran, which were skipped and why, and which failed and why.

export function resultOf({ text, code, cmd }) {
  const TOTALS =
      /^(?:\s*Tests:?\s+\d.*|=*\s*\d+ (?:passed|failed|skipped|errors?)\b.*\bin [\d.]+.*|# (?:pass|fail|cancelled|skipped|todo) \d+| *(?:Passed|Failed|Skipped): +\d+|(?:Passed|Failed|Skipped)! .*|Ran \d+ tests? in .*|(?:OK|FAILED) \(.*\)|test result: .*|\s+\d+ (?:passing|failing|pending)\b.*)\s*$/gm,
    totals = (text.match(TOTALS) ?? []).join('\n');
  const count = (words, from = totals) =>
    [...from.matchAll(new RegExp(`(\\d+) (?:${words})|(?:${words})[:=]? *(\\d+)`, 'gi'))].reduce((n, m) => n + Number(m[1] ?? m[2]), 0);
  const reasonOf = (name) => {
    const next = text.split(name + ' [SKIP]')[1]?.split('\n')[1]; // xUnit says it on the next line
    return next ? ` (${next.replace(/^\[.*?\]/, '').trim()})` : '';
  };
  const SKIPPED =
      /^\s*(?:ok \d+ - (.*? # (?:SKIP|TODO)\b.*)|SKIPPED \[\d+\] (.*)|[↓○] (?:skipped |todo )?(.*)|Skipped (.*?) \[.*|--- SKIP: (\S+).*)$/gm,
    skips = [...text.matchAll(SKIPPED)].map((m) => (m[1] ?? m[2] ?? m[3] ?? m[5] ?? m[4] + reasonOf(m[4])).trim()),
    skipped = [...new Set(skips)];
  let n = count('skipped|todo|pending|ignored'),
    failed = count('failed|fail|cancelled'), // node cancels a test at its time limit
    ran = count('passed|pass|ran') + failed;
  if (!ran) {
    // Go names each test. Others say how many there were, and then how many of them went wrong: the last such line counts.
    const go = (word) => text.match(new RegExp(`^\\s*--- ${word}: `, 'gm'))?.length ?? 0,
      ALL =
        /^\W*(?:\w+\W+)?(?:Tests run: |Tests: |OK \(|Executed )?(\d+)(?: (?:tests?|examples?|specs?)(?:,| completed)|, (?:Failures|Assertions)).*$/gm,
      [line = '', all] = [...text.matchAll(ALL)].at(-1) ?? [];
    failed = go('FAIL') + count('failures?|failed|errors?', line);
    n ||= count('pending|skipped|ignored', line);
    ran = go('PASS') + go('FAIL') + Math.max(0, Number(all ?? 0) - n);
  }
  // A run that names no test ran none, whatever its exit code says.
  return {
    ran,
    failed,
    code: code || Number(failed > 0),
    skipped: skipped.length || !n ? skipped : [`${n} of \`${cmd.slice(0, 80)}\``],
  };
}

/** How each tool begins the part about one failed test. Named: its test, and its file when the tool says it. */
const HEADS = [
  /^ *not ok \d+ - (?<test>.*)$/gm,
  /^ FAIL +(?:\|[^|]*\| +)?(?<file>\S+)(?: > (?<test>.*)| \[ .* \])$/gm,
  /^ {2}● (?!Console$)(?<test>.*)$/gm,
  /^ *Failed (?<test>.*?) \[(?:<? ?[\d.,]+ ?\w+ ?)+\]$/gm,
  /^(?:FAILED|ERROR) (?<file>[^\s:]+)(?:::(?<test>.*?))?(?: - (?<why>.*))?$/gm,
  /^ *--- FAIL: (?<test>\S+) \(.*$/gm,
  /^---- (?<test>\S+) stdout ----$/gm,
];
const EXPECTED = /^\s*(?:expected|- expected)(?: value)?: *(\S.*)$/im,
  RECEIVED = /^\s*(?:received|actual|but was)(?: value)?: *(\S.*)$/im;
/** The first line of what a test expected and of what it got, else the first line of its message. */
function whyIn(part) {
  const cut = (text) => text.trim().slice(0, 100),
    block = (name) => new RegExp(`^\\s*${name}: [|>]-?\\n\\s*(\\S.*)$`, 'm').exec(part)?.[1], // a longer value in the output of node
    diff = /^\s*\+ Received\s*$([^]*)/m.exec(part)?.[1] ?? '',
    pairs = [
      [block('expected') ?? EXPECTED.exec(part)?.[1], block('actual') ?? RECEIVED.exec(part)?.[1]],
      [/^\s*- (.*)$/m.exec(diff)?.[1], /^\s*\+ (.*)$/m.exec(diff)?.[1]],
      [/^\s*right: (.*)$/m.exec(part)?.[1], /^\s*left: (.*)$/m.exec(part)?.[1]], // Rust
    ],
    [expected, received] = pairs.find((pair) => pair.every((one) => one !== undefined && !/^[|>]-?$/.test(one))) ?? [];
  if (expected !== undefined) return `expected ${cut(expected)}, received ${cut(received)}`;
  const NOISE = /^(?:-{3}|\.{3}|Error Message:|duration_ms:.*|location:.*|type:.*|failureType:.*|error: \|-|)$/,
    line = part.split('\n').find((l) => !NOISE.test(l.trim())) ?? '';
  return line
    .trim()
    .replace(/^error: /, '')
    .slice(0, 200);
}
/** The failed tests that the output names: { name, file, why }. None when the tool is not known. */
export function failuresOf(output) {
  const text = output.replace(/\r/g, ''),
    heads = HEADS.flatMap((head) => [...text.matchAll(head)]).sort((a, b) => a.index - b.index),
    found = new Map();
  for (const [i, head] of heads.entries()) {
    const part = text.slice(head.index + head[0].length + 1, heads[i + 1]?.index),
      { test, why } = head.groups;
    if (/^\s*failureType: 'subtestsFailed'/m.test(part) || / # (?:SKIP|TODO)\b/.test(test ?? '')) continue; // only its parts failed
    const at =
        /^\s*location: '(.*?):\d+:\d+'/m.exec(part)?.[1].replaceAll('\\\\', '\\') ??
        [...text.slice(0, head.index).matchAll(/^FAIL +(\S+)/gm)].at(-1)?.[1],
      file = head.groups.file ?? at ?? '',
      name = head.groups.file ? [file, test].filter(Boolean).join(' > ') : test;
    if (!found.has(name)) found.set(name, { name, file, why: why ?? whyIn(part) });
  }
  return [...found.values()];
}
/** The lines that name them, ten at most. */
export function namesOf(failures, most = 10) {
  const lines = failures.slice(0, most).map(({ name, why }) => `    ${name.slice(0, 200)}${why ? `\n        ${why}` : ''}`);
  return [...lines, ...(failures.length > most ? [`    and ${failures.length - most} more`] : [])].join('\n');
}
