// A stand-in for ssh: "the second PC" is a folder of its own on this machine. No test reaches a real one.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2), options = [];
while (args[0]?.startsWith('-')) options.push(args.splice(0, 2)[1]);
const [host, command] = args, home = process.env.FAKE_HOME, address = options.find((o) => o.startsWith('HostName='))?.slice(9) ?? host;
fs.appendFileSync(home + '/ssh.log', JSON.stringify({ address, options, command }) + '\n');
if (host !== 'second') process.exit(255);
if ((process.env.FAKE_SLEEPS ?? '').split(' ').includes(address)) setInterval(() => {}, 1000); // it is asleep: no answer, no error
else {
  const env = { ...process.env, SANAD_STATE: '', SANAD_SSH: '["no-ssh-there"]', HOME: home, USERPROFILE: home }; // its own home folder
  for (const name of (process.env.FAKE_UNSET ?? '').split(' ')) delete env[name];
  console.log('Welcome to the second PC'); // a login may print
  const child = spawn(command, { cwd: home, env, shell: true, windowsHide: true, stdio: 'inherit' });
  child.on('close', (code) => process.exit(code ?? 1));
}
