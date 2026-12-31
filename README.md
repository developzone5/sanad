<p align="center">
  <img src="logo.png" alt="Sanad" width="120" />
</p>

<h1 align="center">Sanad سند</h1>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#your-first-task">Your first task</a> ·
  <a href="#update">Update</a> ·
  <a href="#coming-from-1x">Coming from 1.x</a> ·
  <a href="#common-problems">Common problems</a> ·
  <a href="#arabic">العربية</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <a href="https://github.com/developzone5/sanad/actions/workflows/tests.yml"><img alt="Tests" src="https://github.com/developzone5/sanad/actions/workflows/tests.yml/badge.svg" /></a>
</p>

Sanad takes a ticket to a reviewed pull request in Claude Code: a plan you approve, independent reviewers, a link to try the app, and no push without your yes.

You gain a change that you understand, that somebody else tried to break, and that you tried yourself before it goes out.

## What happens with a ticket

An invented example, from a library:

> LIB-42: A reader may extend a loan once, by 7 days. Not when the book is already late.

1. **The plan.** Sanad reads the ticket and your code. It opens every picture, file and link of the ticket too, and asks you for one that it cannot open. Then it gives you the link of a page to learn the task from: who gets what today and after it; **every line of the ticket in its own words**, with the step that does it or the place where it works already; a picture of each window of the design, two in a row, because a tool lists them and none may be missing; the cases that the ticket does not name; the way of the request through the code, with its code open at the stop with the fault; the solution step by step, with what goes out and what comes in its place; and one technical decision, both ways in code with what each costs. A question is there only when neither the ticket nor your project answers it, and your reply writes itself. A risk or an idea that the ticket does not name stands in a part of its own, **Outside the ticket**: Sanad builds it only when you press the button there. A tool refuses the plan while a line of the ticket, or a place that writes or shows a value, is missing in it. Then two helpers read it before you: one knows only the page, the other holds it against the ticket and the code.
   - E1: the book is due on the 10th, extended on the 10th. New date: the 17th.
   - E2: the same book, extended on the 11th. Refused, because it is late.
2. **Your go.** You read, ask, and correct. Sanad waits, in a small task too, and no commit passes before your answer. For a big task the plan proposes several pull requests, one after the other. You decide, and "no split" is an answer too.
3. **The build.** Sanad writes the code and the tests, the way your project does it.
4. **The two reviewers.** They did not write the code. One asks: is the job done, everywhere? The other asks: what breaks it? Each fault is fixed, or refused with a proof. A small task has one reviewer for both. Meanwhile another helper starts your app with throwaway data and tries E1 and E2.
5. **The link to try.** The page now begins with what was really done: each window of the design beside the same one in your app, what was seen for E1 and E2, each fault and how it was solved, and all the code that changed, file by file, with its old and new lines from Git. For each role it has a link to the changed page that Sanad opened itself, a test account, and at most three steps. Then Sanad waits: you try it.
6. **The walk through the code.** Sanad shows you each back-end file that changed, one at a time: the lines, what they do, why so and not the other way, and one short question. It waits for you at each one. Something is not right? Say so, and it is fixed. After that come the pages, where "skip" is enough. You have seen enough? Write `push` at any moment, and it goes out.
7. **The push.** Sanad asks you, and names what goes where. Your yes sends it. You wrote `push` once already, at any moment after the plan? Then it asks as soon as the check is green. It asks again before it opens the pull request. After a later change, such as a comment of a colleague, the pull request is one commit again: Sanad asks, and names the commits that it replaces, the files that differ, and the branches that still stand on the old ones. It never replaces a commit that somebody else put there, and never takes back what others merged in between. It never merges: you do.

## What you need

Sanad works on Windows, macOS and Linux.

- **Claude Code 2.1.324 or newer.** See yours:

  ```shell
  claude --version
  ```

- **Node.js 22 or newer.** See yours:

  ```shell
  node --version
  ```

- **Git.**

Good to have:

- **GitHub CLI (`gh`)**, to open and read pull requests.
- **Chrome or Edge**, to open your app and give you the link.
- **Docker**, only when your project needs it, such as for its database.

## Install

```shell
claude plugin install sanad --marketplace developzone5/sanad
```

See that it works:

```shell
claude plugin details sanad
```

It shows `Sanad (sanad)` with its version, and five helpers: `reader`, `judge`, `reviewer-one`, `reviewer-two` and `runner`. Every new session of Claude Code now uses Sanad. Nothing is added to your projects.

## Your first task

1. Open a terminal in the folder of your project, and start Claude Code:

   ```shell
   claude
   ```

2. Type your ticket in your own words, or paste its text or its link. No special command is needed:

   ```text
   LIB-42: A reader may extend a loan once, by 7 days. Not when the book is already late.
   ```

3. Open the link of the plan and read it. Something is wrong? Say it. All is right? Type:

   ```text
   go
   ```

4. At the end, open the page and the link of the app, and do the steps. Say that you tried it, and Sanad walks through the code with you.
5. All is right? Type:

   ```text
   push
   ```

6. Claude Code asks for the push. Read where it goes, then answer.
7. You are done with the app? Type:

   ```text
   I am done with the app
   ```

One session without Sanad? Type this. The guard at the push stays on:

```text
do not use Sanad
```

## Update

```shell
claude plugin marketplace update sanad
```

```shell
claude plugin update sanad@sanad
```

Then start a new session.

## Coming from 1.x

You update with the same two commands. Then you type tasks as before.

**What is new**

- One page for each task. It explains the plan before the build, and shows at the end what was really done.
- A link to try the app. You get it only after Sanad opened it itself.
- Two reviewers with different jobs, always the same two, and a helper that tries your app.
- One guard. It stops the push until the check, the review and the last page are done.
- A second PC, when you have one, is used by itself. It needs no copy of your project there.

**What is gone**

- The commands, such as `/sanad:gate` and `/sanad:ship`. You only write the task.
- The panel of experts, and the second engine, Codex.
- The reply style "Plain and short", the welcome, and the check of C# formatting at each commit. The normal check of a .NET project looks at the format.
- The setup step. Sanad does not change your Claude settings any more.

**What to take out by hand**

The update leaves some things of 1.x on your PC. Take out the first two, when you have them. The rest hurts nobody.

1. **Windows: the task that stops Docker containers.** It stops containers that nobody seems to use, also those of your running task, and their throwaway data is lost.

   ```shell
   schtasks /delete /tn "Sanad Docker Idle Stop" /f
   ```

   The task that opens Docker Desktop has no use any more:

   ```shell
   schtasks /delete /tn "Sanad Docker Desktop" /f
   ```

2. **The push lock**, only when you installed it in a project. After 14 days Claude Code deletes the old version, and then this lock refuses every push. Open the file `.git/hooks/pre-push` of the project. It holds the words `sanad-push-lock`? Then delete it, from the project folder:

   ```shell
   rm .git/hooks/pre-push
   ```

3. **The files for Codex.** They point to the old version. Without it, they do not work in Codex.

   ```shell
   rm ~/.codex/agents/sanad-*.toml
   ```

   Delete also these folders in `~/.agents/skills`: `sanad`, `gate`, `ship`, `braintrust`, `demo`.
4. **The reply style.** You chose "Plain and short" yourself? It is not there any more. Type this in a session:

   ```text
   /output-style default
   ```

5. **The settings.** 1.x added permissions and "no AI name in commits" to `~/.claude/settings.json`. They still fit, so keep them. To change one, type this in a session:

   ```text
   /permissions
   ```

6. **The `sanad.*` settings of Git.** Sanad reads only `sanad.language`, `sanad.remoteHost` and `sanad.remoteAddress` now. See what you have:

   ```shell
   git config --global --get-regexp "^sanad\."
   ```

   Take one out, for example:

   ```shell
   git config --global --unset-all sanad.engine
   ```

## Go back to 1.x

Take the new version out:

```shell
claude plugin uninstall sanad@sanad --keep-data
```

```shell
claude plugin marketplace remove sanad
```

Install 1.6.5, the last version of 1.x:

```shell
claude plugin install sanad --marketplace developzone5/sanad@5706fe94469871c3251789cb0c951d7e4c4487a3
```

Then start a new session. It stays on 1.6.5. To come back to the newest version, run the first two commands again, then the one from [Install](#install).

## Options

### The language of the page

Sanad writes the page in the language you write in. You want another one, or a style of your own? Say it in your own words:

```shell
git config --global sanad.language "Simple Arabic, short sentences"
```

The terminal stays in short English. Claude Code also shows each command that runs. To see only the answers, type `/tui fullscreen` once, which starts the session anew, then `/focus`.

### A pull request of a colleague

Write `review` and its number or link. Two reviewers read it, each on their own, and you get a page in the look of the plan: whether it can be merged and why, each earlier comment with its translation and whether it is solved, each fault with the wrong code and the right one, and one comment in English, ready to post. Small notes are folded.

### A technical plan for two sides

Before the plan you see the fault yourself: a link into the app as it is now, the login, two clicks. Whoever saw it understands the plan.

Do you build the back-end and a colleague the front-end? Then you get a technical plan beside the plan, one page to send: what each side does, the request between them, and each technical decision with its reason and the way that was not taken. The button in the corner of each page changes between dark and light, and keeps your choice. For any other task say "Make a technical plan". Your own page holds the technical decisions in every task: what Sanad used, instead of what, why, and the rule for any project. After the build it names those that came up on the way too, and a reviewer looks for each one in the code. Sanad checks that every file in it is really there.

### A second PC

It keeps your own PC free. The checks, the tests and the app run there, on the last commit. You open the app on your own PC as before.

It needs SSH with a key, Git, Node.js 22, and the tools of your project, such as .NET, Python or Docker. Then one command, with the name of that PC in your SSH settings:

```shell
git config --global sanad.remoteHost my-second-pc
```

Does the name not always work? Save the address too. It is tried when the name does not answer:

```shell
git config --global sanad.remoteAddress 192.0.2.7
```

- Sanad makes its own folder there, `sanad-2/<project>`, and sends the commits itself. No login to GitHub is needed there.
- Only a commit is built and tested. Before it, nothing heavy runs on your own PC either: Claude commits first, and all commits become one before the push.
- No `.env` file, login or setting is sent. Only the start file goes there, with its throwaway values.
- It does not answer, or something is missing there? Everything runs on your own PC, and one line says why.
- It is nearly full? Your own PC takes the next check when it has clear room.
- There are five copies of the code. The app of a task and its tests each get their own, so neither waits for the other.
- The check starts the database of its tests itself, from the start file, and takes it down. `prove` comes after the check of the same commit. A job waits when the memory there is short, and one line says why. A check that still waits when you commit again takes the new commit by itself. Nothing else runs there? Then it starts anyway.
- The guard refuses a direct build, test or type check on your own PC, such as `dotnet test`, and names the way that runs there. Formatters are free. It allows them as before when the second PC is known to be off.
- What a task left there without a living session, such as its containers, is taken down by the next job. Sanad touches only containers that carry its own label.

## Common problems

| What you see | What it means, and what you do |
|---|---|
| `Sanad: Not yet:` and a list | Something is missing before the push. Claude does what the list says. You want to push without one point? Say so in your own words. |
| `Docker is off on this PC` | Your project needs Docker, and Sanad never starts a program of yours. Start Docker, then say that it runs. |
| `No link:` and a reason | Nothing opened that a person can look at. That is right for a library. Else the reason says what to correct. |
| `no Chrome or Edge starts here` | Install one of them. Until then the examples are tried without a page, and you get no link. |
| `blocked, because it is not on this PC` | Your app asked for an address on the internet, and Sanad's browser does not go there. Claude corrects the start file. |
| `the packages of web/ are not installed here` | Install them as your project says, for example with `npm install`. |
| `runs on this PC, because the second PC does not answer` | The work goes on here. Wake the second PC, or save its address as above. |
| `the second PC cannot start node` | Install Node.js 22 there. |
| `waits on the second PC` and a reason | An order, or too little memory there. It starts by itself, after 20 minutes at the latest. |
| `builds, tests or checks types on the developer's own PC` | The guard sends the work to the second PC. Claude does what the line says. |
| `red before this change too` and tests | They fail in the same way without your change, so they stop nothing. |
| `I do not know how to check` and a file | Tell Claude the command that runs the tests of that folder. It keeps it for every later task. |
| An older version after the update | Start a new session, then look again with `claude plugin details sanad`. |

## For the curious

Sanad works by one page, [SANAD.md](SANAD.md). Each new session reads it. A command that throws away uncommitted changes copies them first and says where; the copies stay for 7 days. The app of a task stops when you say you are done, when its commit is pushed, or by itself two hours after the last commit or the last look at it.

### The start file

One small script per project starts its app: `start.mjs` in Sanad's folder for the project, outside the project. The runner writes it the first time, and again only when it no longer works. `node <this folder>/scripts/remote.mjs app` runs it, and names its place when there is none.

```js
// ports: page server db testdb
export default async ({ port, service, program, answers, sh, tests, say, docs }) => {
  const database = async (name, how) => {
    const id = await service(name, `-p 127.0.0.1:${port[name]}:5432 --tmpfs /var/lib/postgresql/data -e POSTGRES_PASSWORD=try postgres:17`, how); // as for docker run
    await answers(() => sh(`docker exec ${id} pg_isready -h 127.0.0.1`)); // a function that says true, or an address
  };
  tests({ TEST_DB: `postgres://postgres:try@127.0.0.1:${port.testdb}/postgres` }); // the settings that the tests need: each run starts the services they name, only for itself
  const server = `http://127.0.0.1:${port.server}`,
    page = `http://localhost:${port.page}`,
    env = { PORT: port.server, DB: `postgres://postgres:try@127.0.0.1:${port.db}/postgres` };
  await Promise.all([
    database('testdb'),
    // builds at once, and runs when what it needs is there
    program('server', { cwd: 'api', files: /^api\//, needs: database('db', { keep: true }), build: 'npm run build', run: 'npm start', env, url: server + '/health' }),
    // the name that the code of the page reads for the address of its server
    program('page', { cwd: 'web', run: `npx vite --port ${port.page} --strictPort`, env: { VITE_API_URL: server }, url: page }),
  ]);
  say('student@try.local with the password try'); // an address in here is printed as "port 3000/path", never as a link
  // No page in this project? Then the docs page of the server, the login only when it has one:
  // docs(server + '/docs', { username: 'admin', password: 'try' });
};
```

**The address of the server stands in `env` of the page, under the exact name that the code of the page reads.** Then no `.env` file of the project can send a login somewhere else: a variable that the program has when it starts wins over every `.env`, `.env.local` or `.env.development` file. So it is in Vite, in Next.js and with dotenv. Two cases need more:
- The program loads its file with `override: true`, or reads the address from a file of its own. Then give the address in the way that this program takes last, such as an option of its command.
- The address is built into the page (`npm run build`). Then the same `env` must stand on that build too: one `program` with `build` and `run` gives it to both.

And when an address is forgotten, Sanad's browser blocks it, as described below.

The server runs in a container of its own image? Then it is a `service` with `build`, in the place of `program('server', …)`:

```js
service('server', `-p 127.0.0.1:${port.server}:80 --add-host host.docker.internal:host-gateway`, {
  build: '--target production api', // as for docker build: options, then the folder. It takes the commit, never a loose file
  files: /^api\//, // a commit that changes these builds the image and starts the container again
  needs: database('db'),
  copy: { '/try/start.sh': 'npm run migrate && npm start' }, // files that go into the container: their place there and their text
  run: 'sh /try/start.sh', // instead of what the image starts by itself
  env: { DB: `postgres://postgres:try@host.docker.internal:${port.db}/postgres` }, // from a container, this PC has this name
  url: server + '/health',
}),
```

- `keep: true` makes the first data of a database once. The first start builds its tables and its data as always, then Sanad keeps a copy on the PC where the app runs. Each later start, of any task, takes a fresh copy of it in seconds. The copy is made again when the start file, the data kept with `--always`, or a migration, seed or schema file changes. So what fills the database in the start file does nothing when its rows are there.
- `--tmpfs` names the folder of the data. Sanad puts it into a volume of the container: the data stays when Docker starts again, and goes with the container. The database of the tests stays in memory, and MySQL, MariaDB and Postgres get settings that never wait for the disk: measured, that halves the time of its tests.
- The first line names the ports. Their numbers are free ones, and other ones for each task.
- All starts at once in one `Promise.all`; `needs` holds back only what must wait.
- A new commit builds and starts again only what has `files` that it changed. A page server takes new files by itself, so it has none.
- Mount no folder with `-v`: Docker on the second PC may not be able to read it. Use `copy`, also for a ready image such as `postgres:17`.
- At the end every container and every image that was built here is removed.
- It is sent to the second PC: throwaway values only, every connection at 127.0.0.1 or switched off.
- The project has a setting for its login limit? Switch the limit off here.

**Data without a restart.** `remote.mjs app fill [<service>] <file>` puts a file of data, such as SQL, into the database of the running app. Only a container of this task takes it, never another address and never the database of the tests. It comes back when the app starts again; with `--always` for every task of the project. Other data that is kept under the same name is never replaced silently: `--instead` does it. Postgres, MySQL, MariaDB and SQL Server work by themselves, with the user, the password and the database that the container was given. Another service says in its options how it takes data:

```js
service('store', `-p 127.0.0.1:${port.store}:27017 mongo:8`, { fill: 'mongosh --quiet' }); // reads the file as its input, in the container
```

### The sign-in file

A project with a port named `page` keeps a second small file beside it, `signin.mjs`: the sign-in of each role through the real page. The runner writes it once. `app wait` signs in with every role, and only then the app counts as started. A refused sign-in is tried again for a minute, because the app may still be making its accounts. Take accounts that own demo data; one more is one more line. It holds throwaway accounts only, and stays on your PC.

```js
const signIn = (email) => async (page) => {
  await page.context().addInitScript(() => localStorage.setItem('tour', 'seen')); // when something covers the page at the first visit
  await page.goto('/login');
  await page.fill('input[type=email]', email);
  await page.fill('input[type=password]', 'try');
  await page.click('button[type=submit]');
  await page.waitForURL((url) => url.pathname !== '/login'); // what only a user sees who is signed in
};
export default { student: signIn('student@try.local'), teacher: signIn('teacher@try.local') };
```

`page` is a page of [Playwright](https://playwright.dev/docs/api/class-page). Sanad fetches its small package `playwright-core` once from npm into its own folder, never into a project, and uses the Chrome or Edge that is installed, without a window and with an empty profile. With `open(role)` of `scripts/browser.mjs` a script of the runner gets a page that is signed in, and needs only the clicks. `shoot(<selector>, <file>)` takes a picture of one window, cut to it; with `{ design: '<file of the design>' }` (and `''` as the selector: the window it draws) it opens that file alone, in a browser of its own that knows nothing of the app and may load only fonts and the scripts of cdnjs. No Chrome or Edge: one line says so, and the examples are tried with requests only.

**A link is an address that Sanad opened, in the role that uses it.** `app wait student /loans "Loans of today"` signs in as `student`, opens the page and looks for these words, which only this page shows. Then it prints `Open: http://localhost:<port>/loans as student`. "No access", a 404, an empty page or another page is no link. The role `-` is a visitor. A project without a page gives its docs page with `docs(...)`, and Sanad must see real content there, not only an answer. Nothing opens: `app wait` prints `No link:` and why. The address of a bare server is never a link.

**This browser reaches only this PC.** Every other address has no name in it, also behind a redirect or a proxy. One line names what was blocked: `browser: blocked, because it is not on this PC: ...`. So a page that takes its scripts from the internet stays empty here, as the docs page of some servers does: `No link` is right for it.

### Change Sanad itself

1. Make a branch of this repository, and change it.
2. Try it in one session, from the folder of a project. Only that session uses your version, also when Sanad is installed:

   ```shell
   claude --plugin-dir <folder of your copy>
   ```

3. Run the tests, in the folder of your copy:

   ```shell
   npm test
   ```

4. Raise `version` in `.claude-plugin/plugin.json`. Without it nobody gets your change by an update.
5. Open a pull request. GitHub runs the tests on Windows and Linux, and on a Mac when somebody starts it there.

Only the owner raises a size limit in `tests/limits.test.mjs`.

## License

[MIT](LICENSE) © 2026 Mohammed Almutairi · [Developzone.net](https://developzone.net)

---

<a name="arabic"></a>

<div dir="rtl" markdown="1">

# سند بالعربية

سند يأخذ المهمة حتى تصبح طلب دمج مُراجَعًا: خطة توافق عليها، ومراجعون مستقلون، ورابط تجرّب به التطبيق، ولا يخرج شيء دون موافقتك.

تكسب تغييرًا تفهمه، حاول غيرك أن يكسره، وجرّبته بنفسك قبل أن يخرج.

## ماذا يحدث مع المهمة

مثال من الخيال، من مكتبة:

> المهمة 42: يستطيع القارئ أن يمدّد الإعارة مرة واحدة، 7 أيام. ولا يستطيع إذا تأخر الكتاب.

1. **الخطة.** يقرأ سند المهمة والكود، ويفتح كل صورة وملف ورابط فيها، ويطلب منك ما لا يقدر على فتحه. ثم يعطيك رابط صفحة تتعلم منها المهمة: ماذا يصل كل شخص اليوم وبعد الحل، و**كل سطر في المهمة بنصه** ومعه الخطوة التي تنفذه أو مكانه الموجود اليوم، والحالات التي لم تذكرها المهمة، وطريق الطلب في الكود لتخمّن أين الخطأ، والحل خطوة خطوة: ما انحذف وما جاء بداله، وقرار تقني واحد بالطريقتين في الكود وتكلفة كل واحدة. ولا يسألك إلا إذا سكتت المهمة وسكت مشروعك، وردك يُكتب وحده. وترفض أداة سند الخطة إذا نقص منها سطر من المهمة، أو مكان يكتب قيمة أو يعرضها. ثم يقرؤها قبلك مساعدان: واحد لا يعرف إلا الصفحة، وواحد يقارنها بالمهمة والكود.
   - المثال الأول: موعد الكتاب يوم 10، والتمديد يوم 10. الموعد الجديد يوم 17.
   - المثال الثاني: الكتاب نفسه، والتمديد يوم 11. يُرفض، لأنه متأخر.
2. **موافقتك.** تقرأ وتسأل وتصحّح، وسند ينتظر، حتى في المهمة الصغيرة، ولا يحفظ أي تعديل في Git قبل ردك. والمهمة الكبيرة تقترح خطتها عدة طلبات دمج، واحدًا بعد الآخر. القرار لك، ولك أن ترفض التقسيم.
3. **البناء.** يكتب سند الكود والاختبارات بطريقة مشروعك.
4. **المراجعان.** لم يكتبا الكود. الأول يسأل: هل اكتمل العمل في كل مكان؟ والثاني يسأل: ما الذي يكسره؟ كل خطأ يُصلَح، أو يُرفض بدليل. وللمهمة الصغيرة مراجع واحد يقوم بالعملين. وفي الوقت نفسه يشغّل مساعد ثالث تطبيقك ببيانات مؤقتة، ويجرّب المثالين.
5. **رابط التجربة.** تبدأ الصفحة الآن بما تم فعلًا: ماذا ظهر في كل مثال، وكل خطأ وكيف حُلّ، وكل الكود الذي تغيّر، ملفًا بعد ملف، بأسطره القديمة والجديدة من جيت. وفيها لكل دور رابط الصفحة التي تغيّرت، فتحه سند بنفسه، وحساب تجربة، وثلاث خطوات على الأكثر. ثم ينتظر سند: تجرّب، ثم تطلب الإرسال.
6. **الإرسال.** يسألك سند، ويذكر ماذا يذهب وإلى أين. لا يُرسل شيء إلا بموافقتك. ثم يسألك مرة أخرى قبل فتح طلب الدمج. وبعد أي تعديل لاحق يعود الطلب التزامًا واحدًا: يسألك سند، ويذكر الالتزامات التي يستبدلها والملفات التي تختلف والفروع التي ما زالت مبنية على القديم. ولا يستبدل أبدًا التزامًا وضعه شخص آخر، ولا يلغي ما دمجه الآخرون في هذه الأثناء. سند لا يدمج أبدًا: الدمج لك.

## ماذا تحتاج

يعمل سند على ويندوز وماك ولينكس.

**1. كلود كود، الإصدار 2.1.324 أو أحدث.** اعرف إصدارك:

<div dir="ltr" markdown="1">

```shell
claude --version
```

</div>

**2. نود، الإصدار 22 أو أحدث.** اعرف إصدارك:

<div dir="ltr" markdown="1">

```shell
node --version
```

</div>

**3. برنامج جيت.**

ومن المفيد أن يكون عندك:

- أداة جيت هَب، لفتح طلبات الدمج وقراءتها.
- متصفح كروم أو إيدج، ليفتح سند تطبيقك ويعطيك الرابط.
- برنامج دوكر، فقط إذا احتاجه مشروعك، مثلًا لقاعدة البيانات.

## التثبيت

<div dir="ltr" markdown="1">

```shell
claude plugin install sanad --marketplace developzone5/sanad
```

</div>

تأكد أنه يعمل:

<div dir="ltr" markdown="1">

```shell
claude plugin details sanad
```

</div>

يظهر اسم سند وإصداره وخمسة مساعدين:

<div dir="ltr" markdown="1">

```text
reader, judge, reviewer-one, reviewer-two, runner
```

</div>

من الآن كل جلسة جديدة تستعمل سند. ولا يُضاف شيء إلى مشاريعك.

## مهمتك الأولى

**1.** افتح نافذة الأوامر في مجلد مشروعك، وابدأ:

<div dir="ltr" markdown="1">

```shell
claude
```

</div>

**2.** اكتب مهمتك بكلماتك، أو الصق نصها أو رابطها. لا تحتاج إلى أمر خاص:

```text
المهمة 42: يستطيع القارئ أن يمدّد الإعارة مرة واحدة، 7 أيام. ولا يستطيع إذا تأخر الكتاب.
```

**3.** افتح رابط الخطة واقرأها. هل فيها خطأ؟ قل ذلك. هل كلها صحيحة؟ اكتب:

```text
ابدأ
```

**4.** في النهاية افتح الصفحة ورابط التطبيق، ونفّذ الخطوات. هل كل شيء صحيح؟ اكتب:

```text
أرسل
```

**5.** يظهر سؤال قبل الإرسال. اقرأ إلى أين يذهب التغيير، ثم أجب.

**6.** هل انتهيت من التطبيق؟ اكتب:

```text
انتهيت من التطبيق
```

هل تريد جلسة واحدة دون سند؟ اكتب الجملة التالية كما هي. ويبقى الحارس عند الإرسال يعمل:

<div dir="ltr" markdown="1">

```text
do not use Sanad
```

</div>

## التحديث

<div dir="ltr" markdown="1">

```shell
claude plugin marketplace update sanad
```

```shell
claude plugin update sanad@sanad
```

</div>

ثم ابدأ جلسة جديدة.

## الانتقال من 1.x

تحدّث بالأمرين نفسيهما. ثم تكتب مهامك كما كنت.

**الجديد**

- صفحة واحدة لكل مهمة. تشرح الخطة قبل البناء، وتعرض في النهاية ما تم فعلًا.
- رابط لتجربة التطبيق. لا تحصل عليه إلا بعد أن يفتحه سند بنفسه.
- مراجعان لكل منهما عمل مختلف، وهما نفسهما دائمًا، ومساعد يجرّب تطبيقك.
- حارس واحد. يوقف الإرسال حتى يكتمل الفحص والمراجعة والصفحة الأخيرة.
- الجهاز الثاني، إن كان عندك، يُستعمل وحده. ولا يحتاج إلى نسخة من مشروعك.

**ما لم يعد موجودًا**

- الأوامر الخاصة. تكتب المهمة فقط.
- مجموعة الخبراء، والمحرّك الثاني كودكس.
- أسلوب الرد القصير، ورسالة الترحيب، وفحص تنسيق سي شارب عند كل حفظ في جيت. والفحص العادي لمشاريع دوت نت ينظر إلى التنسيق.
- خطوة الإعداد. لم يعد سند يغيّر إعدادات كلود كود.

**ما تزيله بيدك**

يترك التحديث أشياء من 1.x على جهازك. أزل أول اثنين إن وجدتهما. والباقي لا يضر.

**1. ويندوز: المهمة التي توقف حاويات دوكر.** توقف الحاويات التي تبدو غير مستعملة، ومنها حاويات مهمتك الحالية، فتضيع بياناتها المؤقتة.

<div dir="ltr" markdown="1">

```shell
schtasks /delete /tn "Sanad Docker Idle Stop" /f
```

</div>

والمهمة التي تفتح برنامج دوكر لم يعد لها عمل:

<div dir="ltr" markdown="1">

```shell
schtasks /delete /tn "Sanad Docker Desktop" /f
```

</div>

**2. قفل الإرسال،** فقط إذا ركّبته في مشروع. بعد 14 يومًا يحذف كلود كود الإصدار القديم، ثم يرفض هذا القفل كل إرسال. افتح هذا الملف في المشروع:

<div dir="ltr" markdown="1">

```text
.git/hooks/pre-push
```

</div>

هل فيه الكلمة التالية؟

<div dir="ltr" markdown="1">

```text
sanad-push-lock
```

</div>

إذن احذفه من مجلد المشروع:

<div dir="ltr" markdown="1">

```shell
rm .git/hooks/pre-push
```

</div>

**3. ملفات كودكس.** تشير إلى الإصدار القديم. وبدونه لا تعمل في كودكس.

<div dir="ltr" markdown="1">

```shell
rm ~/.codex/agents/sanad-*.toml
```

</div>

واحذف أيضًا هذه المجلدات:

<div dir="ltr" markdown="1">

```text
~/.agents/skills/sanad
~/.agents/skills/gate
~/.agents/skills/ship
~/.agents/skills/braintrust
~/.agents/skills/demo
```

</div>

**4. أسلوب الرد.** هل اخترت الأسلوب القصير بنفسك؟ لم يعد موجودًا. اكتب هذا في جلسة:

<div dir="ltr" markdown="1">

```text
/output-style default
```

</div>

**5. الإعدادات.** أضاف 1.x صلاحيات إلى إعدادات كلود كود، ومنع ذكر الذكاء الاصطناعي في جيت. ما زالت مناسبة، فاتركها. لتغيير صلاحية اكتب هذا في جلسة:

<div dir="ltr" markdown="1">

```text
/permissions
```

</div>

**6. إعدادات سند في جيت.** يقرأ سند الآن ثلاثة فقط:

<div dir="ltr" markdown="1">

```text
sanad.language
sanad.remoteHost
sanad.remoteAddress
```

</div>

اعرف ما عندك:

<div dir="ltr" markdown="1">

```shell
git config --global --get-regexp "^sanad\."
```

</div>

وأزل واحدًا، مثلًا:

<div dir="ltr" markdown="1">

```shell
git config --global --unset-all sanad.engine
```

</div>

## الرجوع إلى 1.x

أزل الإصدار الجديد:

<div dir="ltr" markdown="1">

```shell
claude plugin uninstall sanad@sanad --keep-data
```

```shell
claude plugin marketplace remove sanad
```

</div>

ثبّت 1.6.5، وهو آخر إصدار من 1.x:

<div dir="ltr" markdown="1">

```shell
claude plugin install sanad --marketplace developzone5/sanad@5706fe94469871c3251789cb0c951d7e4c4487a3
```

</div>

ثم ابدأ جلسة جديدة. يبقى جهازك على 1.6.5. للعودة إلى الأحدث نفّذ أول أمرين مرة أخرى، ثم أمر التثبيت.

## خيارات

### لغة الصفحة

يكتب سند الصفحة باللغة التي تكتب بها. هل تريد لغة أخرى أو أسلوبًا خاصًا؟ اكتبه بكلماتك:

<div dir="ltr" markdown="1">

```shell
git config --global sanad.language "Simple Arabic, short sentences"
```

</div>

وتبقى نافذة الأوامر بإنجليزية قصيرة.

### طلب دمج من زميل

اكتب `review` مع رقم الطلب أو رابطه. يقرؤه مراجعان، كل واحد وحده، وتأتيك صفحة بنفس شكل الخطة: هل يُدمج ولماذا، وكل تعليق سابق مع ترجمته وهل انحل، وكل خطأ بالكود الخاطئ والصحيح، وتعليق واحد بالإنجليزي جاهز للنشر. والملاحظات الصغيرة مطوية.

### خطة تقنية لطرفين

قبل الخطة ترى الخطأ بنفسك: رابط الموقع كما هو الآن، والدخول، وضغطتان. ومن رأى الخطأ فهم الخطة.

هل تبني الباك اند وزميلك يبني الفرونت اند؟ تأتيك مع الخطة خطة تقنية، صفحة واحدة ترسلها: ماذا يفعل كل طرف، والطلب بينهما، وكل قرار تقني مع سببه والبديل الذي لم نختره. والزر في زاوية كل صفحة يبدّل بين الغامق والفاتح ويتذكر اختيارك. وتأتي الخطة التقنية أيضًا إذا كان في المهمة طلب جديد أو جدول أو كاش. وفي غيرها قل: «خطة تقنية». ويتأكد سند أن كل ملف فيها موجود فعلًا.

### جهاز ثانٍ

يخفف الحمل عن جهازك. تعمل عليه الفحوص والاختبارات والتطبيق، على آخر حفظ في جيت. وتفتح التطبيق من جهازك كالعادة.

يحتاج إلى دخول آمن بمفتاح، وجيت، ونود 22، وأدوات مشروعك. ثم أمر واحد، فيه اسم ذلك الجهاز في إعدادات الدخول عندك:

<div dir="ltr" markdown="1">

```shell
git config --global sanad.remoteHost my-second-pc
```

</div>

هل لا يعمل الاسم دائمًا؟ احفظ العنوان أيضًا. يُجرَّب عندما لا يرد الاسم:

<div dir="ltr" markdown="1">

```shell
git config --global sanad.remoteAddress 192.0.2.7
```

</div>

- يصنع سند مجلده هناك، ويرسل التغييرات بنفسه. ولا يحتاج هناك إلى حساب جيت هَب.
- لا يُبنى ولا يُختبر إلا ما حُفظ في جيت. وقبل ذلك لا يعمل شيء ثقيل على جهازك: يحفظ كلود أولًا، ثم تصير كلها حفظًا واحدًا قبل الإرسال.
- لا يُرسل أي ملف أسرار أو حساب أو إعداد. يذهب ملف البدء فقط، بقيمه المؤقتة.
- هل لا يرد، أو ينقصه شيء؟ يعمل كل شيء على جهازك، وسطر واحد يقول السبب.
- هل امتلأ تقريبًا؟ يأخذ جهازك الفحص التالي إذا كانت فيه سعة.
- هناك خمس نسخ من الكود. لتطبيق المهمة نسخة ولاختباراتها نسخة، فلا ينتظر أحدهما الآخر.
- الفحص يشغّل قاعدة بيانات اختباراته بنفسه ثم يزيلها، وبعده إثبات القواعد. وإذا قلّت الذاكرة هناك ينتظر العمل، وسطر واحد يقول السبب. وإذا لم يعمل شيء آخر يبدأ فورًا.
- يرفض الحارس البناء والاختبار وفحص الأنواع مباشرة على جهازك، ويذكر الأمر الذي يعمل هناك. أما أدوات التنسيق فمسموحة. وإذا عُرف أن الجهاز الثاني مغلق يسمح بها كالسابق.
- ما بقي هناك من مهمة انتهت جلستها يزيله العمل التالي. ولا يلمس سند إلا الحاويات التي تحمل علامته.

## مشكلات شائعة

| ماذا ترى | ما معناه، وماذا تفعل |
|---|---|
| `Sanad: Not yet:` | ينقص شيء قبل الإرسال، وتحته قائمة. ينفّذ كلود ما فيها. هل تريد الإرسال دون نقطة منها؟ قل ذلك بكلماتك. |
| `Docker is off on this PC` | يحتاج مشروعك إلى دوكر، وسند لا يشغّل برامجك أبدًا. شغّله، ثم قل إنه يعمل. |
| `No link:` | لم تُفتح صفحة ينظر إليها أحد، وبعدها السبب. هذا صحيح للمكتبات البرمجية. وفي غيرها يقول السبب ما يُصحَّح. |
| `no Chrome or Edge starts here` | ثبّت واحدًا منهما. وحتى ذلك تُجرَّب الأمثلة دون صفحة، ولا تحصل على رابط. |
| `blocked, because it is not on this PC` | طلب تطبيقك عنوانًا على الإنترنت، ومتصفح سند لا يخرج إليه. يصحّح كلود ملف البدء. |
| `the packages of web/ are not installed here` | ثبّت حزم المشروع كما يقول المشروع. |
| `runs on this PC, because the second PC does not answer` | يستمر العمل هنا. شغّل الجهاز الثاني، أو احفظ عنوانه كما سبق. |
| `the second PC cannot start node` | ثبّت نود 22 على الجهاز الثاني. |
| `waits on the second PC` | ترتيب الأعمال، أو ذاكرة قليلة هناك، وبعدها السبب. يبدأ وحده، بعد 20 دقيقة على الأكثر. |
| `builds, tests or checks types on the developer's own PC` | يحوّل الحارس العمل إلى الجهاز الثاني. ينفّذ كلود ما في السطر. |
| `red before this change too` | اختبارات تفشل بالطريقة نفسها دون تغييرك، فلا توقف شيئًا. |
| `I do not know how to check` | أخبر كلود بالأمر الذي يشغّل اختبارات ذلك المجلد. يحفظه لكل مهمة بعدها. |
| إصدار قديم بعد التحديث | ابدأ جلسة جديدة، ثم اعرض تفاصيل سند مرة أخرى. |

## للفضوليين

يعمل سند بصفحة واحدة، تقرؤها كل جلسة جديدة:

[SANAD.md](SANAD.md)

كل أمر يحذف تغييرات غير محفوظة ينسخها أولًا ويقول أين. وتبقى النسخ 7 أيام. ويتوقف تطبيق المهمة عندما تقول إنك انتهيت، أو بعد إرسال آخر حفظ، أو وحده بعد ساعتين من آخر حفظ في جيت أو آخر نظرة إليه.

### ملف البدء

نص برمجي صغير يشغّل تطبيق المشروع. يكتبه المساعد أول مرة، خارج مشروعك، ثم يعيد كتابته فقط إذا لم يعد يعمل. شكله في القسم الإنجليزي أعلاه:

[The start file](#the-start-file)

- السطر الأول يسمّي المنافذ. أرقامها حرة، وتختلف لكل مهمة.
- يبدأ كل شيء معًا، وينتظر فقط ما يحتاج إلى غيره.
- يعيد التغيير الجديد تشغيل الجزء الذي تغيّرت ملفاته فقط.
- فيه قيم مؤقتة فقط، وكل اتصال يبقى على جهازك أو يُغلق.
- عنوان الخادم يُكتب للصفحة فيه، بالاسم الذي يقرؤه كود الصفحة. فلا يغلبه أي ملف أسرار في المشروع.
- في النهاية تُحذف كل حاوية وكل صورة بُنيت هنا.
- تُبنى قاعدة بيانات التطبيق وبياناتها الأولى مرة واحدة، ثم يحفظ سند نسخة جاهزة منها. تبدأ كل مهمة بعدها من نسخة نظيفة خلال ثوانٍ. وتُبنى من جديد فقط إذا تغيّرت الجداول أو البيانات الأولى.
- تدخل بيانات التجربة إلى قاعدة بيانات التطبيق وهو يعمل، دون إعادة تشغيل. ولا تدخل أبدًا إلى قاعدة الاختبارات أو عنوان آخر. وتعود وحدها عندما يبدأ التطبيق من جديد.

### ملف الدخول

إذا كان لمشروعك صفحة، فبجانب ملف البدء ملف ثانٍ: كيف يدخل كل دور من الصفحة الحقيقية. فيه حسابات مؤقتة فقط، ويبقى على جهازك. شكله في القسم الإنجليزي أعلاه:

[The sign-in file](#the-sign-in-file)

- الرابط عنوان الصفحة التي تغيّرت، فتحه سند بالدور الذي يستعملها ورأى فيه كلماتها. وصفحة منع الدخول أو الصفحة الفارغة ليست رابطًا. وعنوان خادم دون صفحة ليس رابطًا أبدًا.
- يصل متصفح سند إلى جهازك فقط. وسطر واحد يسمّي كل عنوان مُنع.
- لذلك تبقى فارغة كل صفحة تأخذ أجزاءها من الإنترنت.

### تغيير سند نفسه

**1.** اصنع فرعًا من هذا المستودع وغيّره.

**2.** جرّبه في جلسة واحدة من مجلد مشروع. تلك الجلسة وحدها تستعمل نسختك:

<div dir="ltr" markdown="1">

```shell
claude --plugin-dir <folder of your copy>
```

</div>

**3.** شغّل الاختبارات في مجلد نسختك:

<div dir="ltr" markdown="1">

```shell
npm test
```

</div>

**4.** ارفع رقم الإصدار في هذا الملف. وبدون ذلك لا يصل تغييرك إلى أحد بالتحديث:

<div dir="ltr" markdown="1">

```text
.claude-plugin/plugin.json
```

</div>

**5.** افتح طلب دمج. يشغّل جيت هَب الاختبارات على ويندوز وماك ولينكس.

صاحب المشروع وحده يرفع حدود الحجم.

</div>
