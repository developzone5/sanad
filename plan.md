# سارة تمدد الكتاب بعد موعده، والمكتبة تقبل

## 1. المشكلة
[LIB-7 Extend a loan](https://example.com/LIB-7)
| الجهة | باك اند: شرط التمديد. فرونت اند: رسالة الرفض |
سارة استعارت كتابًا، وموعده يوم 10. ضغطت «تمديد» في يوم 11، والمكتبة قبلت. وعلي ينتظر نفس الكتاب.
**نفس السبب في مكان ثاني:** التمديد من صفحة الموظف، وهو في هذه المهمة.

| الشخص | من هو | اليوم | بعد الحل |
|---|---|---|---|
| سارة (قارئة) | استعارت الكتاب | ✘ تمدد بعد الموعد | ✔ يظهر لها سبب الرفض |
| علي (قارئ) | ينتظر الكتاب | ✘ ينتظر أسبوعًا زيادة | ✔ يأخذه في موعده |

## 2. التذكرة
### Steps | الخطوات
| T1 | القارئ يفتح إعاراته ويضغط «تمديد» | اليوم `Loans.tsx:40` |
| T2 | بعد الموعد يظهر له سبب الرفض | الخطوة 2 | يشمل القارئ الخارج من حسابه: يسجل دخوله، ثم يرى إعاراته. |
| T3 | الموعد يبقى كما هو | الخطوة 1 |

### Requirements | الشروط
| T4 | لا تمديد بعد الموعد | الخطوة 1 |
| T5 | الموظف يقدر يمدد في أي وقت | Q1 |

### Impact | الأثر
| T6 | الكتب ترجع متأخرة | معلومة |
| T7 | جدول: في الأسبوع الأول تأخر 12 كتابًا | معلومة |
| T8 | القراء ينتظرون | معلومة |

### late.png | صورة الرفض
![صورة الرفض](C:/temp/late.png)
| T9 | صورة الرسالة | فتحتها: رسالة حمراء تحت الكتاب |
| انتهى موعد الكتاب | عنوان الرسالة | الخطوة 2 |
| أيقونة ساعة | قبل العنوان | الخطوة 2 |

## 3. لم تذكره التذكرة
| E3 | سارة تضغط «تمديد» من صفحتين مفتوحتين | التمديد الثاني يُرفض، ولا يزيد أسبوعان | `LoanService.cs:31` | الخطوة 1 |

### من يكتب القيمة ومن يعرضها
| `DueDate` | عند الإعارة `LoanService.cs:12`، وعند التمديد `LoanService.cs:33`، وعند إغلاق المكتبة `ClosingService.cs:9` | صفحة القارئ `Loans.tsx:22`، وصفحة الموظف `Desk.tsx:51` |

## 4. الطريق في الكود
1. **الصفحة** ترسل طلب التمديد، وفيه رقم الإعارة.
   `Loans.tsx:40`
   ```tsx
   await api.post(`/loans/${id}/extend`); // ترسل الطلب كما هو
   ```
2. ✘ **الخدمة** تمدد بدون أن تنظر إلى الموعد. الصحيح أن ترفض بعد يوم 10.
   `LoanService.cs:31`
   ```cs
   var loan = await FindAsync(id); // تجيب إعارة سارة
   loan.DueDate = loan.DueDate.AddDays(7); // الخطأ: تزيد أسبوعًا حتى لو انتهى الموعد
   ```
3. **قاعدة البيانات** تحفظ الموعد الجديد.

## 5. الحل
### 1. الرفض بعد الموعد
**لماذا:** الكود القديم يزيد أسبوعًا دائمًا. الآن يسأل أولًا: هل انتهى الموعد؟
`LoanService.cs:32`
```cs
- loan.DueDate = loan.DueDate.AddDays(7); // يزيد أسبوعًا دائمًا
+ if (loan.DueDate < today)
+   throw new RuleException("late"); // انتهى موعد سارة، فيقف التمديد هنا
+ loan.DueDate = loan.DueDate.AddDays(7); // قبل الموعد فقط يزيد أسبوعًا
```
| سارة | ✘ التمديد بعد الموعد |
| علي | ✔ الكتاب في موعده |

### 2. رسالة الرفض
**لماذا:** هذه الخطوة في الفرونت اند. بدونها تضغط سارة ولا يظهر لها شيء.
`Loans.tsx:40`
```tsx
  await api.post(`/loans/${id}/extend`); // الطلب نفسه لا يتغير
+ if (failed === 'late') return <Alert icon={Clock} title={t('loans.late')} />; // تظهر الرسالة كما في صورة التذكرة
```
| سارة | ✔ رسالة: انتهى موعد الكتاب |
| علي | الكتاب في موعده |

### كلمات الكود
| `FindAsync` | تجيب إعارة واحدة من القاعدة برقمها |
| `AddDays` | تزيد أيامًا على التاريخ |

## 6. القرار التقني
### الشرط في مكان واحد، وليس في كل صفحة
صفحتان تطلبان التمديد: صفحة القارئ وصفحة الموظف.
**التكلفة:** كم مكانًا نعدل إذا تغير الشرط؟
✘ **الشرط في كل صفحة** 2: مكانان، وإذا نسينا واحدًا يرجع الخطأ.
```tsx
if (loan.dueDate < today) return; // كل صفحة تكتب الشرط بنفسها
```
✔ **الشرط في الخدمة** 1: مكان واحد مهما زادت الصفحات.
```cs
if (loan.DueDate < today) throw new RuleException("late"); // كل طلب يمر من هنا
```
**القاعدة:** إذا كان الشرط يحمي البيانات، اكتبه في الباك اند مرة واحدة، والصفحة تعرض نتيجته فقط.
**تأكد:** لو أضفنا تطبيق جوال، كم مكانًا نعدل؟
- ✘ مكانين | الجوال يطلب من نفس الخدمة، فالشرط يحميه.
- ✔ لا شيء | الطلب يمر من الخدمة نفسها.

## 7. أسئلة
### Q1 موظف يمدد كتابًا ينتظره قارئ آخر. نقبل؟
> Staff can extend a loan at any time.
سكتت: لا تقول ماذا يصير إذا كان قارئ آخر ينتظر الكتاب.
§ `LoanService.cs:58` الحجز اليوم يمنع القارئ، ولا يذكر الموظف
- ★ نعم، مع تنبيه | علي ينتظر أسبوعًا زيادة، والموظف يعرف ذلك قبل أن يضغط | Yes. Staff can extend a loan that somebody waits for, after a warning.
- لا، يُرفض | علي يأخذ الكتاب في موعده، والموظف لا يقدر يستثني أحدًا | No. A loan that somebody waits for is never extended.

### خارج التذكرة
| انتبه | الموظف يشوف رقم جوال علي في قائمة الانتظار | الرقم يظهر لكل موظف، والتذكرة لا تذكره | نخفيه في تذكرة ثانية | Hide the phone number in the waiting list too. |

## 8. ما يفحصه سند
### التجارب
| | الحالة | المفروض يظهر |
|---|---|---|
| E1 | سارة تمدد في يوم 10 | الموعد يصير يوم 17 |
| E2 | سارة تمدد في يوم 11 | تظهر الرسالة، والموعد يبقى يوم 10 |
| E3 | سارة تضغط «تمديد» مرتين من صفحتين | الموعد يزيد أسبوعًا واحدًا فقط |

### الملفات
| `LoanService.cs` | شرط الموعد |
| `Loans.tsx` | رسالة الرفض |

<!-- The rules of the form. Leave them out of the file.
Words: everyday words in the language of the developer, as a colleague says them aloud. Whole sentences with the name of the person: "Ahmed replied to Sara, and no alert reaches him", never "a reply for each admin". One idea in a sentence. A name from the code stands only in code or in a cell of its own. What somebody sees, not `null`.
In English: ## 1. The problem, ## 2. The ticket, ## 3. Not in the ticket, ## 4. The way in the code, ## 5. The solution, ## 6. The technical decision, ## 7. Questions, ## 8. What Sanad checks; Side (الجهة), Same cause elsewhere (نفس السبب في مكان ثاني), Step 1 (الخطوة 1), Today (اليوم), Info (معلومة), Opened (فتحتها), Told in T4 (مذكور في T4), Without it (بدونها), Part 2 (الجزء 2), Why (لماذا), new (جديد), Cost (التكلفة), Rule (القاعدة), Check (تأكد), Silent (سكتت), Contradicts (تتعارض), No link (بلا رابط), Nothing (لا شيء), No value (لا قيمة), No decision (لا قرار), Outside the ticket (خارج التذكرة), Watch (انتبه), Idea (اقتراح).

1. The one who acts stands first. The others: who gets something, or should. Behind each name in brackets the role in a word or two. The page repeats it behind the name by itself, so write only the name everywhere else. ✘ is wrong today, ✔ is right after it. "Same cause elsewhere" names each place that is in this task, and each one that stays out, with the reason.
2. A row for every number that `review ticket` gave, in its section, with the name of the section as it stands there. The page shows the words of the ticket opposite your cell, so the cell is the translation of this one line: whole, in plain words, nothing added. A table: one sentence that says what it shows. Lines above the first heading of the ticket: rows above the first heading here. What covers the line:
   - Step 2: a step of part 5 does all that the line says. Read the line again beside the step before you write it.
   - Today `<file>:<line>`: it works already, and you saw the line that does it.
   - Q1: only a question of part 7 can settle it.
   - Info: it asks for nothing (how to see the fault, the impact, test data). Never in a section that asks for something.
   - Opened: <what it shows>, for a file or a link. A picture stands on the page, with a row for each thing in it: title, text, icon, color, number. A link to a recording whose words stand in the ticket: Told in T4-T6. It cannot be opened: ask the developer before the plan. Never guess.
   The page puts each sentence on a line of its own. Things in an order: a sentence `<name>: a, b, c`, and the page numbers them.
   The design has windows: `review design` takes the picture of each and prints its line. It stands below the heading of the section that names the design: `![D1 <name>](<file>) | Step 2 | <only what the picture cannot show>`. No row says in words what the picture shows. A picture of the app as it is: Today `<file>:<line>` in the second place.
   A case that follows from a line stands in the fourth cell of that line ("includes ..."), never in part 3 and never in part 7.
3. Cases that you found in the code and the data and that no line answers: empty, deleted, old data, several at once, no right to it, the last day, after the end. The same cause in another place is such a case too, when no line names that place. Each has the number of its example in part 8, and is tried before the push. Then each value that the change decides by, down to the column: who writes it and in which case (also a job, an import, a promotion, a bulk update), who shows it, in both the back-end and the pages. A rule of the project that a step starts to use brings its conditions along, so it is such a value too: which rows counted here until today, and fall out now, for example when a term ended? A page that keeps an old copy shows it too: when does it ask again? The page leaves these values out, they are for you and the judge: what the developer must know of them is a case above. `review uses <name>` prints all this before you write; the tool searches the shared branch for the name and refuses what you left out. The word means something else in some files: one line below the table, Another thing (شيء ثاني): `<file>`, `<file>`, <what it is there>; for a name that stands in very many files only you look.
4. 2 to 7 stops: page, controller, service, database. Real lines, copied, five at most for a stop. ... stands for a piece left out. Only the last stop may have no code. ✘ at the one with the fault, or where something is missing; its comment begins with الخطأ: (The fault:). The same fault at two stops: ✘ at the first, the other one says it in words. Code of another project: `<project>: <file>:<line>`.
5. The code as it will be: - goes out, + comes in, a space before what stays. Lines that belong together have one comment, at the last of them; what stays needs none. A step that no line and no case asks for goes out. A value that a page does not show today needs a step in the page too.
6. The decision that costs most when it is taken wrongly: a query in a loop, where a rule stands, a lock, a cache, a migration. Both ways in code. The number is what each costs, for the sizes of the example; nothing to count: leave it out, and say what goes wrong. The question is one you would ask a friend: "How many things can the manager change in Ali's account?", never "how many write operations open?". The rule tells what to do next time, in the same words: "When somebody only needs to see data, give them a rule to see it, and leave the one to change it alone". More decisions: more headings, or below ### Smaller decisions (قرارات أصغر) a table | what about | we use | instead of | why | the rule |, five cells in each row. Nothing technical is decided: No decision: <why>.
7. Only what neither the ticket nor the project answers, or where they contradict each other. First the words of the ticket and its pictures, then how the project treats the same case today: the answer there is the answer here. What the ticket says is built, and never asked, not even in which pull request. The reply is in English. The question comes from a case of the code: the line of the ticket nearest to it. The steps are built for ★, so a yes changes nothing in the plan. Nothing to ask: leave the question out.
   Outside the ticket: what you noticed and nobody asked for. Watch: a risk, also one that the ticket itself brings, such as private data that somebody gets to see. Idea: all else. What you saw, what happens when it is left, your advice, and the English words that add it. The developer added one: its step as the sixth cell. What the ticket or the design says never stands here: it is built.
   The task can be split, or needs more than about 400 lines of product code: a question proposes several pull requests with a table | Part 1 | its name and what it brings | what it stands on |. Each leaves the project working. A line of the ticket that comes later: Part 2.
8. The first and the last allowed value, and each case of part 3. Each example can be read alone.
-->
