<p align="center">
  <img src="logo.png" alt="Sanad" width="120" />
</p>

<h1 align="center">Sanad سند</h1>

<p align="center">
  <b>A gated engineering loop for Claude Code and Codex. Nothing ships without proof.</b>
</p>

<p align="center">
  <a href="#install">Install</a> ·
  <a href="#what-the-machine-needs">What the machine needs</a> ·
  <a href="#your-first-session">First session</a> ·
  <a href="#update">Update</a> ·
  <a href="#change-sanad-itself">Change Sanad</a> ·
  <a href="#arabic">العربية</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue.svg" /></a>
  <img alt="Claude Code" src="https://img.shields.io/badge/Claude%20Code-skills%20%7C%20agents%20%7C%20hooks-7c3aed.svg" />
  <a href="https://github.com/developzone5/sanad/actions/workflows/tests.yml"><img alt="Tests" src="https://github.com/developzone5/sanad/actions/workflows/tests.yml/badge.svg" /></a>
  <a href="https://github.com/developzone5/sanad/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/developzone5/sanad?style=flat" /></a>
</p>

---

## What Sanad is

Sanad is a gated engineering loop for Claude Code (and Codex). Every task walks the same steps, and each step has a check that must pass. Nothing ships without proof: each "it builds" or "it passes" comes with the real command and its real output.

The name is Arabic. A *sanad* is the chain of people who passed on a report. The report is trusted only when every link in the chain is checked.

## What it does

- Finds every place your request touches, by a search, before any code.
- Shows you a short plan before it writes code.
- Proves a fix with a test that fails before the fix and passes after it.
- Sends the change to independent reviewers: AI agents that did not write it.
- Tries the changed page in a real browser.
- Never pushes without your yes, and never merges.

## Install

Run one command:

```shell
claude plugin install sanad --marketplace developzone5/sanad
```

Then start a new Claude Code session. Nothing is added to your project repositories.

## What the machine needs

**Claude Code.** The native installer needs no Node.js.

macOS and Linux:

```shell
curl -fsSL https://claude.ai/install.sh | bash
```

Windows (PowerShell):

```powershell
irm https://claude.ai/install.ps1 | iex
```

**Node.js 20 or newer.** Sanad's guards and tools are Node.js scripts.

**Git.**

**Codex CLI (optional).** Every task's review includes a second AI that did not write the code. On a Claude task that is Codex when it is installed. Without Codex, it is Claude's second reviewer: a fresh session on Sonnet, never on Opus, which writes the code. Using Codex as the main engine is an option: see [Options](#options).

Optional:

- **GitHub CLI (`gh`).** Without it, at the PR step Sanad gives you a link to open the pull request in the browser.
- **Docker.** Only if your project runs in containers.
- **CSharpier.** Only if you commit C# (`.cs`) files.

**Sanad checks the machine itself.** When a session starts, it checks Git and Node.js. This check works even when Node.js is missing. If one is missing, Sanad tells you and offers the official install command. It runs the command only after your yes.

Windows:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

macOS:

```shell
brew install node
xcode-select --install
```

Linux: use your system's package manager (for example `sudo apt install git`).

## Windows, macOS and Linux

Sanad works on all three. GitHub tests all three on every pull request. It installs Sanad the way a developer does, runs the setup step, then runs every test part and the walk tests ([tests.yml](.github/workflows/tests.yml)).

## Your first session

**A welcome, once per machine.** It comes with your first message, in the language of that message. It tells you what Sanad does, how to start, who reviews on this machine, and how to run a second task at the same time (`claude -w <name>`).

**Your language, and your first task explained.** Sanad replies in the language of your latest message; in Arabic, the sentences hold no English words, and names of files or commands sit on their own line. On your first task, Sanad explains each step as it goes. Every task ends with three plain lines: what was asked, what changed, how it was checked.

**The browser check.** For a change to a page, Sanad asks once for the app's address and one test account per role, saved outside the repository (a password is never shown or kept in the repository). It installs its browser tool when missing, then gives you the link, the account and a short checklist. When it cannot run, it says why.

**What the setup step adds to your Claude settings.** The setup step runs at session start. It adds these keys to `~/.claude/settings.json`, and tells you once what it added:

- `permissions`: `allow` for common git commands (status, log, diff, add, commit, fetch and more), build and test commands, and read-only `gh` commands; `deny` for `gh pr merge`, `gh release create`, `git add .` and `git add -A`; `ask` for `git push`.
- `attribution`: no AI attribution in commits and PRs, and no session link.
- `skipWorkflowUsageWarning`: `true`.

The full list is in [settings.json](settings.json). A list gets only the items it is missing; nothing is removed. Every other key stays as it is. Before the file changes, the old file is copied to `~/.claude/backups/sanad-setup-<time>/`. The new settings apply from the next session.

**No general effort settings.** The setup step does not write `effortLevel` or `modelSettings`. Each role keeps its model and effort in its own file (`agents/*.md`). The implementation stage (`skills/sanad-implementation/SKILL.md`) runs at xhigh. A machine that already has those settings keeps them.

**Windows only.** The Docker idle task is registered only when `~/.claude/docker-idle.json` exists. The task that opens Docker Desktop is registered only when Docker Desktop is installed.

## How to start

Write the task in plain words, or give a Jira ticket. You do not need to type a command: every request goes through Sanad.

For a second task at the same time, start another session in its own work folder (a git worktree):

```shell
claude -w <name>
```

## Jira

- **With the Atlassian connector:** give the ticket key, for example `ABC-123`.
- **Without it:** paste the ticket text. Or connect Jira in two steps.

Step 1, in a terminal:

```shell
claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp
```

Step 2: restart Claude Code, type `/mcp`, choose `atlassian`, choose **Authenticate**, and sign in in the browser.

## Stacks

A stack is "proven" when Sanad has playbooks for it ([skills/braintrust/playbooks](skills/braintrust/playbooks)): .NET, React and Next.js; MySQL, SQL Server and PostgreSQL. The experts read only the playbooks of the stack the repository has. The database expert joins only when the stack has a database or an ORM, and the client-state expert only with React or Next.js.

On the first task in a repository, Sanad says whether its stack is proven. If it is not, Sanad finds the test command and the build command by itself, in this order: the project's own files (package.json scripts, Makefile, pyproject.toml, composer.json and the like), then the project's CI file (for example a GitHub workflow), then the usual commands of the language (Maven, Gradle, Cargo, Go, .NET, pytest). It runs what it found once to see that it works, saves it for this machine, and says in one line which commands it uses and where it found them. It asks you only when nothing works, and then once.

## Who reviews

- **Claude reviewers.** Opus reviewers check the risky files: access, data, money and files. Sonnet reviewers re-check each fix. An Opus "boss" routes unclear or sensitive work and makes the final design call; it never writes code. Every role is in [engines.md](skills/sanad/reference/engines.md).
- **Codex**, optional, as the second engine on every task (the `codex` command and the `~/.codex` folder). Without it, Claude's second reviewer takes that seat.
- **A second PC**, as an option. See [Options](#options).

The welcome tells you which of these this machine has.

## Update

When a newer version is out, Sanad shows one line at session start, once per version. To update:

```shell
claude plugin marketplace update sanad
claude plugin update sanad@sanad
```

Then restart Claude Code.

## Go back one version

These steps were tested on a test install, from 1.0.3 back to 1.0.2. `--keep-data` keeps Sanad's data folder, with the learned expert lessons.

```shell
claude plugin uninstall sanad@sanad --keep-data
claude plugin marketplace remove sanad
git clone https://github.com/developzone5/sanad sanad-previous
cd sanad-previous
git log --format="%h %s" -n 2 -- .claude-plugin/plugin.json
```

The second line of the log is the commit of the version before. Check it out, then install from that folder:

```shell
git checkout <that commit>
cd ..
claude plugin install sanad --marketplace ./sanad-previous
```

Then start a new Claude Code session.

Back to the newest version:

```shell
claude plugin uninstall sanad@sanad --keep-data
claude plugin marketplace remove sanad
claude plugin install sanad --marketplace developzone5/sanad
```

## Options

### Codex

Install the Codex CLI. When `~/.codex` exists, the setup step places Sanad's Codex roles (`~/.codex/agents/`) and skills (`~/.agents/skills/`), and adds its keys to `~/.codex/config.toml`.

When Codex is on the machine and no engine is set, Sanad asks for each new task: Claude or Codex. Without Codex, it uses Claude and does not ask. To set it once:

```shell
git config --global sanad.engine codex
```

Use `claude` instead of `codex` to always use Claude. Claude Code's hooks do not run in Codex. There, a task follows the same steps, and a Sanad script checks that each step is done.

### A second PC

One PC is enough. A second PC is an option: a Windows PC you reach over SSH can run the builds and tests, so your own PC stays free. One setting names it:

```shell
git config --global sanad.remoteHost <ssh-name>
```

From then on, Sanad uses it by default: when that PC answers, the builds, tests and proofs of every task run there. If it does not answer, the work runs on this PC, and one line says so. To keep one task on this PC, type `not on <ssh-name>` in your message.

**The clone there.** Sanad makes each repository's clone on that PC itself, once, in a new folder, and saves its path in the repository's git config (`sanad.remoteRepo`). It never uses or overwrites a folder that is there already. To use a clone you made, set its path yourself:

```shell
git config sanad.remoteRepo <path-on-that-pc>
```

**What is sent.** Your exact working tree, uncommitted work included, with no push. Before anything goes, Sanad looks for credential files, env files and secrets. When it finds one, the work stays on this PC, and one line says why. When the only one is in the commit history, Sanad shows you the file names and asks you once.

On one PC, heavy runs use at most half of this PC's cores.

## Change Sanad itself

1. Make a branch of this repository.
2. Try it in a session of its own. In that session the setup step changes nothing on your machine; it only lists what it would change.

   ```shell
   claude --plugin-dir <folder>
   ```

3. Run only the tests of your change:

   ```shell
   node --test <test files>
   ```

4. Raise `version` in `.claude-plugin/plugin.json`. Without it, `claude plugin update` delivers nothing, and the PR check fails.
5. Open a pull request. GitHub runs every test part on Windows, macOS and Linux.

The full rules: [workflow-changes.md](skills/sanad/reference/workflow-changes.md).

## What's inside

```
sanad/
├── .claude-plugin/   the plugin and marketplace files
├── CLAUDE.md         the rulebook, given to every session and helper agent
├── settings.json     the settings the setup step adds
├── hooks/            the guards and session hooks (registered in hooks/hooks.json)
├── skills/           sanad, sanad-implementation, braintrust, gate, ship, demo
├── agents/           the Claude roles, each with its own model and effort
├── codex/            the Codex roles and skills
├── output-styles/    "Plain and short": short, plain replies
└── scripts/          the setup step, the second-PC scripts, the Windows Docker tasks
```

**Skills.** `sanad` is the entry point for every request and runs the loop. `sanad-implementation` is its build stage (internal). `braintrust` seats experts and a separate boss for a hard design question. `gate` checks the Definition of Done and the security list, with real output. `ship` writes a short brief, then a draft PR after your yes. `demo` is a short tour for a screen share (`/sanad:demo`).

**Hooks.** All are registered in [hooks/hooks.json](hooks/hooks.json). They make no model calls.

- `policy-guard.js`: before a shell command. Branch, destructive and publishing rules; a push needs passing proof and a finished review.
- `precommit-guard.js`: before a commit or push. No secrets, credential files or AI attribution.
- `csharpier-guard.js`: before a git command. No unformatted C# files.
- `check-lock-guard.js`: no edit in a repository while a check runs there.
- `second-pc-guard.js`: before a shell command. A bot session the owner's setting does not allow runs no remote tool (ssh, rsync, git to an address instead of a remote's name, PowerShell remoting), whatever host it names.
- `stop-gate.js`: at the end of a turn. A code change needs a real test run.
- `sanad-context.js`: at session start and for each helper agent. Gives the rulebook (`CLAUDE.md`).
- `session-start.js`: at session start. Runs the setup step, then shows the branch, ahead/behind, uncommitted files and the PR.
- The machine check: at session start. Shows the Node.js and Git versions, with a plain shell command.
- `welcome.js`: with your first message on a new machine. The welcome.
- `sanad-switch.js`: with each message you type. "do not use Sanad" turns Sanad off for this session, and "use Sanad again" turns it back on. The push and PR checks stay on.

**Agents** (`agents/`). `routing-boss`, `independent-reviewer`, `second-look`, `note-checker` and `braintrust-expert` run on Opus. `recheck-reviewer`, `routine-reviewer`, `second-reviewer`, `braintrust-expert-sonnet` and `sonnet-worker` run on Sonnet. The main session writes all behavior code; the agents advise or do chores.

## License

[MIT](LICENSE) © 2026 Mohammed Almutairi · [Developzone.net](https://developzone.net)

---

<a name="arabic"></a>

<div dir="rtl">

# سند — بالعربية

## ما هو سند

سند حلقة عمل هندسية لـ Claude Code (ولـ Codex)، ولكل خطوة فيها بوابة. تمرّ كل مهمة بالخطوات نفسها، ولكل خطوة فحص يجب أن ينجح. لا يخرج أي تغيير دون دليل: كل قولٍ بأن الكود «يُبنى» أو «ينجح» يأتي معه الأمر الحقيقي ومخرجاته الحقيقية.

والاسم عربي: السند هو سلسلة الرواة الذين نقلوا الخبر، ولا يُوثَق بالخبر حتى تُفحص كل حلقة في السلسلة.

## ماذا يفعل

- يبحث عن كل موضع يمسّه طلبك، قبل كتابة أي كود.
- يعرض عليك خطة قصيرة قبل أن يكتب الكود.
- يثبت الإصلاح باختبار يفشل قبل الإصلاح وينجح بعده.
- يرسل التغيير إلى مراجعين مستقلين: وكلاء ذكاء اصطناعي لم يكتبوه.
- يجرّب الصفحة التي تغيّرت في متصفح حقيقي.
- لا يدفع (push) شيئًا دون موافقتك، ولا يدمج (merge) أبدًا.

## التثبيت

شغّل أمرًا واحدًا:

<div dir="ltr">

```shell
claude plugin install sanad --marketplace developzone5/sanad
```

</div>

ثم افتح جلسة جديدة في Claude Code. لا يُضاف شيء إلى مستودعات مشاريعك.

## ما يحتاجه الجهاز

**Claude Code.** المثبّت الأصلي لا يحتاج إلى Node.js.

على macOS وLinux:

<div dir="ltr">

```shell
curl -fsSL https://claude.ai/install.sh | bash
```

</div>

على Windows (في PowerShell):

<div dir="ltr">

```powershell
irm https://claude.ai/install.ps1 | iex
```

</div>

**Node.js الإصدار 20 أو أحدث.** حرّاس سند وأدواته سكربتات Node.js.

**Git.**

**Codex CLI (اختياري).** في مراجعة كل مهمة ذكاء ثانٍ لم يكتب الكود. وفي مهمة Claude يكون هو Codex إن كان مثبّتًا. وبدونه يكون المراجع الثاني من Claude: جلسة جديدة على Sonnet، ولا يكون أبدًا على Opus الذي يكتب الكود. أما استخدام Codex محرّكًا رئيسيًا فهو خيار: انظر قسم «خيارات» أدناه.

اختياري:

- **GitHub CLI (`gh`).** بدونه يعطيك سند، عند خطوة طلب الدمج (PR)، رابطًا تفتح به الطلب في المتصفح.
- **Docker.** فقط إن كان مشروعك يعمل في حاويات.
- **CSharpier.** فقط إن كنت تُودِع (commit) ملفات C# (`.cs`).

**يفحص سند الجهاز بنفسه.** عند بدء الجلسة يفحص وجود Git وNode.js، ويعمل هذا الفحص حتى لو لم يكن Node.js مثبتًا. إن نقص أحدهما أخبرك سند واقترح عليك أمر التثبيت الرسمي، ولا يشغّله إلا بعد موافقتك.

على Windows:

<div dir="ltr">

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

</div>

على macOS:

<div dir="ltr">

```shell
brew install node
xcode-select --install
```

</div>

على Linux: استخدم مدير الحزم في نظامك (مثل `sudo apt install git`).

## Windows وmacOS وLinux

يعمل سند على الأنظمة الثلاثة، ويختبرها GitHub كلها مع كل طلب دمج: يثبّت سند كما يثبّته المطوّر، ويشغّل خطوة الإعداد، ثم يشغّل كل أجزاء الاختبارات واختبارات المسار الكامل ([tests.yml](.github/workflows/tests.yml)).

## جلستك الأولى

**ترحيب مرة واحدة لكل جهاز.** يظهر مع رسالتك الأولى، وبلغة تلك الرسالة. يخبرك بما يفعله سند، وكيف تبدأ، ومن يراجع على هذا الجهاز، وكيف تعمل على مهمة ثانية في الوقت نفسه (`claude -w <name>`).

**لغتك، وشرح مهمتك الأولى.** يردّ سند بلغة آخر رسالة منك؛ وبالعربية تكون الجمل خالية من الكلمات الإنجليزية، وتأتي أسماء الملفات والأوامر في سطر مستقل. في مهمتك الأولى يشرح سند كل خطوة وهو يعملها. وتنتهي كل مهمة بثلاثة أسطر بسيطة: ما المطلوب، وما الذي تغيّر، وكيف تم التحقق.

**فحص المتصفح.** عند تغيير صفحة، يسألك سند مرة واحدة عن عنوان التطبيق وحساب تجربة لكل دور، ويحفظها خارج المستودع (لا تُعرض كلمة المرور ولا تُحفظ داخل المستودع). يثبّت أداة المتصفح إن لم تكن موجودة، ثم يعطيك الرابط والحساب وقائمة فحص قصيرة. وإن لم يستطع التشغيل، يخبرك بالسبب.

**ما تضيفه خطوة الإعداد إلى إعدادات Claude.** تعمل خطوة الإعداد عند بدء الجلسة. تضيف هذه المفاتيح إلى `~/.claude/settings.json`، وتخبرك مرة واحدة بما أضافت:

- `permissions`: قائمة `allow` لأوامر git الشائعة (status وlog وdiff وadd وcommit وfetch وغيرها) وأوامر البناء والاختبار وأوامر `gh` التي تقرأ فقط؛ وقائمة `deny` للأوامر `gh pr merge` و`gh release create` و`git add .` و`git add -A`؛ وقائمة `ask` للأمر `git push`.
- `attribution`: لا نسبة للذكاء الاصطناعي في الإيداعات وطلبات الدمج، ولا رابط للجلسة.
- `skipWorkflowUsageWarning`: القيمة `true`.

القائمة الكاملة في [settings.json](settings.json). تُضاف إلى كل قائمة العناصر الناقصة منها فقط، ولا يُحذف شيء، وتبقى المفاتيح الأخرى كما هي. وقبل تغيير الملف تُحفظ نسخة من الملف القديم في `~/.claude/backups/sanad-setup-<time>/`. وتسري الإعدادات الجديدة من الجلسة التالية.

**لا إعدادات جهد عامة.** لا تكتب خطوة الإعداد `effortLevel` ولا `modelSettings`. يحفظ كل دور نموذجه ومستوى جهده في ملفه الخاص (`agents/*.md`)، ومرحلة التنفيذ (`skills/sanad-implementation/SKILL.md`) تعمل بمستوى xhigh. والجهاز الذي فيه هذه الإعدادات من قبل يحتفظ بها.

**على Windows فقط.** لا تُسجَّل مهمة إيقاف Docker عند الخمول إلا إذا وُجد الملف `~/.claude/docker-idle.json`، ولا تُسجَّل مهمة فتح Docker Desktop إلا إذا كان مثبتًا.

## كيف تبدأ

اكتب المهمة بكلمات بسيطة، أو أعطه تذكرة Jira. لا تحتاج إلى كتابة أي أمر: كل طلب يمرّ عبر سند.

لمهمة ثانية في الوقت نفسه، افتح جلسة أخرى في مجلد عمل مستقل (git worktree):

<div dir="ltr">

```shell
claude -w <name>
```

</div>

## Jira

- **مع موصل Atlassian:** أعطه مفتاح التذكرة، مثل `ABC-123`.
- **بدونه:** الصق نص التذكرة، أو اربط Jira بخطوتين.

الخطوة الأولى، في الطرفية:

<div dir="ltr">

```shell
claude mcp add --transport http atlassian https://mcp.atlassian.com/v2/mcp
```

</div>

الخطوة الثانية: أعد تشغيل Claude Code، واكتب `/mcp`، واختر `atlassian`، ثم **Authenticate**، وسجّل الدخول في المتصفح.

## التقنيات

تكون التقنية «مثبتة» إذا كان لدى سند أدلة عمل لها ([skills/braintrust/playbooks](skills/braintrust/playbooks)): ‏.NET وReact وNext.js، وMySQL وSQL Server وPostgreSQL. ولا يقرأ الخبراء إلا أدلة التقنية الموجودة في المستودع، ولا ينضم خبير قاعدة البيانات إلا إذا كان فيها قاعدة بيانات أو أداة ربط بها (ORM)، ولا خبير حالة الواجهة إلا مع React أو Next.js.

في أول مهمة داخل أي مستودع، يخبرك سند هل تقنيته مثبتة أم لا. إن لم تكن، يجد سند أمر الاختبار وأمر البناء بنفسه، بهذا الترتيب: ملفات المشروع نفسه (سكربتات package.json وMakefile وpyproject.toml وcomposer.json وما يشبهها)، ثم ملف CI الخاص بالمشروع (مثل GitHub workflow)، ثم الأوامر المعتادة للغة (Maven وGradle وCargo وGo و.NET وpytest). يشغّل ما وجده مرة واحدة ليتأكد أنه يعمل، ويحفظه لهذا الجهاز، ويخبرك في سطر واحد بالأوامر التي سيستخدمها ومن أين وجدها. لا يسألك إلا إذا لم ينجح شيء، وعندها مرة واحدة فقط.

## من يراجع

- **مراجعو Claude.** يفحص مراجعو Opus الملفات الحساسة: الصلاحيات والبيانات والمال والملفات. ويعيد مراجعو Sonnet الفحص بعد كل إصلاح. و«رئيس» من Opus يوجّه العمل غير الواضح أو الحساس، ويتخذ قرار التصميم الأخير، ولا يكتب كودًا أبدًا. الأدوار كلها في [engines.md](skills/sanad/reference/engines.md).
- **Codex** اختياريًا، محرّكًا ثانيًا في كل مهمة (الأمر `codex` والمجلد `~/.codex`). وبدونه يأخذ المراجع الثاني من Claude مكانه.
- **جهاز ثانٍ**، خيارًا إضافيًا. انظر قسم «خيارات» أدناه.

يخبرك الترحيب أيّ هؤلاء متاح على جهازك.

## التحديث

عند صدور نسخة أحدث، يعرض سند سطرًا واحدًا عند بدء الجلسة، مرة واحدة لكل نسخة. للتحديث:

<div dir="ltr">

```shell
claude plugin marketplace update sanad
claude plugin update sanad@sanad
```

</div>

ثم أعد تشغيل Claude Code.

## الرجوع نسخة واحدة

جُرّبت هذه الخطوات على تثبيت تجريبي، من النسخة 1.0.3 إلى 1.0.2. الخيار `--keep-data` يُبقي مجلد بيانات سند، وفيه دروس الخبراء المتعلَّمة.

<div dir="ltr">

```shell
claude plugin uninstall sanad@sanad --keep-data
claude plugin marketplace remove sanad
git clone https://github.com/developzone5/sanad sanad-previous
cd sanad-previous
git log --format="%h %s" -n 2 -- .claude-plugin/plugin.json
```

</div>

السطر الثاني من السجل هو الإيداع (commit) الذي فيه النسخة السابقة. انتقل إليه، ثم ثبّت من ذلك المجلد:

<div dir="ltr">

```shell
git checkout <that commit>
cd ..
claude plugin install sanad --marketplace ./sanad-previous
```

</div>

ثم افتح جلسة جديدة في Claude Code.

للعودة إلى أحدث نسخة:

<div dir="ltr">

```shell
claude plugin uninstall sanad@sanad --keep-data
claude plugin marketplace remove sanad
claude plugin install sanad --marketplace developzone5/sanad
```

</div>

## خيارات

### Codex

ثبّت Codex CLI. إذا وُجد المجلد `~/.codex`، تضع خطوة الإعداد أدوار سند الخاصة بـ Codex في `~/.codex/agents/` ومهاراته في `~/.agents/skills/`، وتضيف مفاتيحه إلى `~/.codex/config.toml`.

إذا كان Codex على الجهاز ولم تحدّد محرّكًا، يسألك سند في كل مهمة جديدة: Claude أم Codex. وبدون Codex يستخدم Claude ولا يسأل. لتحديده مرة واحدة:

<div dir="ltr">

```shell
git config --global sanad.engine codex
```

</div>

اكتب `claude` بدل `codex` لتستخدم Claude دائمًا. خطافات (hooks) Claude Code لا تعمل في Codex؛ هناك تتبع المهمة الخطوات نفسها، ويتحقق سكربت من سند من إتمام كل خطوة.

### جهاز ثانٍ

جهاز واحد يكفي، والجهاز الثاني خيار: جهاز Windows تصل إليه عبر SSH يمكنه تشغيل البناء والاختبارات، فيبقى جهازك متفرغًا. إعداد واحد يسمّيه:

<div dir="ltr">

```shell
git config --global sanad.remoteHost <ssh-name>
```

</div>

بعد ذلك يستخدمه سند تلقائيًا: إذا ردّ ذلك الجهاز، يجري عليه البناء والاختبارات والإثباتات في كل مهمة. وإن لم يردّ يجري العمل على هذا الجهاز، ويخبرك سطر واحد بذلك. ولإبقاء مهمة واحدة على هذا الجهاز، اكتب في رسالتك:

<div dir="ltr">

`not on <ssh-name>`

</div>

**النسخة هناك.** ينشئ سند نسخة كل مستودع على ذلك الجهاز بنفسه، مرة واحدة، في مجلد جديد، ويحفظ مسارها في إعدادات git الخاصة بالمستودع (`sanad.remoteRepo`). ولا يستخدم مجلدًا موجودًا هناك من قبل ولا يكتب فوقه. لاستخدام نسخة أنشأتها أنت، حدّد مسارها بنفسك:

<div dir="ltr">

```shell
git config sanad.remoteRepo <path-on-that-pc>
```

</div>

**ما يُرسَل.** شجرة العمل كما هي، مع التغييرات غير المودَعة، دون أي push. وقبل الإرسال يبحث سند عن ملفات الاعتماد وملفات البيئة والأسرار. إن وجد شيئًا منها بقي العمل على هذا الجهاز، ويخبرك سطر واحد بالسبب. وإن كان الوحيد منها في سجل الإيداعات القديمة، يعرض عليك سند أسماء الملفات ويسألك مرة واحدة.

وعلى جهاز واحد، لا تستخدم المهام الثقيلة أكثر من نصف أنوية المعالج في هذا الجهاز.

## تعديل سند نفسه

**أولًا:** أنشئ فرعًا (branch) من هذا المستودع.

**ثانيًا:** جرّبه في جلسة مستقلة. في هذه الجلسة لا تغيّر خطوة الإعداد شيئًا في جهازك، بل تذكر فقط ما كانت ستغيّره.

<div dir="ltr">

```shell
claude --plugin-dir <folder>
```

</div>

**ثالثًا:** شغّل اختبارات تغييرك فقط:

<div dir="ltr">

```shell
node --test <test files>
```

</div>

**رابعًا:** ارفع قيمة `version` في `.claude-plugin/plugin.json`. بدون ذلك لا يوصل `claude plugin update` أي شيء، ويفشل فحص طلب الدمج.

**خامسًا:** افتح طلب دمج. يشغّل GitHub كل أجزاء الاختبارات على Windows وmacOS وLinux.

القواعد كاملة في [workflow-changes.md](skills/sanad/reference/workflow-changes.md).

## ما بداخله

<div dir="ltr">

```
sanad/
├── .claude-plugin/   the plugin and marketplace files
├── CLAUDE.md         the rulebook, given to every session and helper agent
├── settings.json     the settings the setup step adds
├── hooks/            the guards and session hooks (registered in hooks/hooks.json)
├── skills/           sanad, sanad-implementation, braintrust, gate, ship, demo
├── agents/           the Claude roles, each with its own model and effort
├── codex/            the Codex roles and skills
├── output-styles/    "Plain and short": short, plain replies
└── scripts/          the setup step, the second-PC scripts, the Windows Docker tasks
```

</div>

**المهارات.** `sanad` هي نقطة الدخول لكل طلب، وهي التي تدير الحلقة. `sanad-implementation` مرحلة البناء فيها (داخلية). `braintrust` تجمع خبراء و«رئيسًا» مستقلًا لسؤال تصميم صعب. `gate` تفحص تعريف الإنجاز وقائمة الأمان، بمخرجات حقيقية. `ship` تكتب ملخصًا قصيرًا، ثم طلب دمج مسودة بعد موافقتك. `demo` جولة قصيرة لعرضها على الشاشة (`/sanad:demo`).

**الخطافات.** كلها مسجّلة في [hooks/hooks.json](hooks/hooks.json)، ولا تستدعي أي نموذج.

- `policy-guard.js`: قبل أي أمر في الطرفية. قواعد الفروع والأوامر الخطرة والنشر؛ ولا يمرّ push إلا بدليل ناجح ومراجعة مكتملة.
- `precommit-guard.js`: قبل أي إيداع أو push. لا أسرار، ولا ملفات اعتماد، ولا نسبة للذكاء الاصطناعي.
- `csharpier-guard.js`: قبل أوامر git. لا ملفات C# غير منسّقة.
- `check-lock-guard.js`: لا تعديل في مستودع ما دام فيه فحص يعمل.
- `second-pc-guard.js`: قبل أي أمر في الطرفية. جلسة البوت التي لا يسمح لها إعداد المالك لا تشغّل أي أداة اتصال عن بعد، مهما كان الجهاز الذي تسميه.
- `stop-gate.js`: في نهاية كل دور. أي تغيير في الكود يحتاج إلى تشغيل حقيقي للاختبارات.
- `sanad-context.js`: عند بدء الجلسة ولكل وكيل مساعد. يعطي كتاب القواعد (`CLAUDE.md`).
- `session-start.js`: عند بدء الجلسة. يشغّل خطوة الإعداد، ثم يعرض الفرع، وما سبق به الفرع البعيد أو تأخر عنه، والملفات غير المودَعة، وطلب الدمج.
- فحص الجهاز: عند بدء الجلسة. يعرض إصداري Node.js وGit بأمر طرفية بسيط.
- `welcome.js`: مع رسالتك الأولى على جهاز جديد. الترحيب.
- `sanad-switch.js`: مع كل رسالة تكتبها. العبارة `do not use Sanad` توقف سند في هذه الجلسة، والعبارة `use Sanad again` تعيده. وتبقى فحوص push وطلبات الدمج تعمل.

**الوكلاء** (`agents/`). يعمل `routing-boss` و`independent-reviewer` و`second-look` و`note-checker` و`braintrust-expert` على Opus. ويعمل `recheck-reviewer` و`routine-reviewer` و`second-reviewer` و`braintrust-expert-sonnet` و`sonnet-worker` على Sonnet. الجلسة الرئيسية وحدها تكتب كود السلوك، والوكلاء يقدّمون المشورة أو ينجزون مهام مساندة.

## الترخيص

[MIT](LICENSE) © 2026 Mohammed Almutairi · [Developzone.net](https://developzone.net)

</div>
