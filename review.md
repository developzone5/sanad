# ولي الأمر يرى اختبارات ابنه بعد النقل

## 1. الحكم
لا يصح أن يُدمج الآن: الطالب المنقول يفقد اختبارًا فاته، وولي أمره لا يعرف.
> Not ready yet. One case still hides a missed exam from the parent.

## 2. التعليقات السابقة
| C1 | "the parent cannot see the missed exam" | ولي الأمر لا يرى الاختبار الذي فات ابنه | ✘ الاختبار يختفي بعد النقل كما كان | `ParentService.cs:40` |
| C1 | "admission exams without a time limit" | اختبار القبول بدون وقت كان يوقف قبول الطالب | ✔ الآن يُقبل الطالب، والاختبار لا يمنعه | `ExamService.cs:12` |
| C2 | "thanks, looking into it" | شكر، ووعد بالنظر فيه | معلومة |

## 3. الأخطاء
### 2. ولي الأمر لا يرى اختبارًا فات ابنه قبل النقل
الطالب فاته اختبار في شعبته القديمة، ثم نُقل. ولي أمره يفتح الاختبارات فلا يجده. الصحيح أن يراه مع كلمة «فاته».
`ParentService.cs:40`
```cs
- .Where(e => current.Contains(e.SectionId)) // ينظر إلى الشعبة الحالية فقط، فيختفي القديم
+ .Where(e => current.Contains(e.SectionId) || missed.Contains(e.Id)) // ويضيف ما فات الطالب قبل النقل
```
> A student who missed an exam before the transfer loses it here: the parent's list only reads the current section. Please include the exams missed in the old one, as the student's page does.

## 4. الملاحظات الصغيرة
| 1 | رسالة الخطأ تظهر بالإنجليزي في صفحة عربية |

## 5. أسئلة، وأشياء أقدم من هذا التغيير
| O1 | هل يُمنع حذف طالب له واجب لم يُصحح؟ |

<!-- The rules of the form. Leave them out of the file.
In the language of the developer; in English: ## 1. The verdict, ## 2. What was said before, ## 3. The faults, ## 4. Small notes, ## 5. Questions, and what is older. Everyday words: who does what, what they see. A person is called by the role: the parent, the teacher. A name from the code stands only in code.
1. One or two sentences: who is harmed when it is merged now, or why it can be merged. The verdict itself comes from the notes. Behind > the first line of the comment on GitHub, in English. It can be merged: a friendly sentence of approval.
2. Below stand all comments, C1 and so on. A row for each thing that one asks: its words, copied; the translation; ✔ and how it is solved in the code now, or ✘ and what is left, with the place that you opened. ✘ stops the merge, but not ✘ صغير: (✘ small:). Nothing is asked: معلومة (Info).
3. Each Blocker and Bug that stands, below as "notes for part 3", under its number. The wrong lines as the pull request has them (-), and the right ones (+), each with what it does for the person. Behind > the comment to post, in English, short and friendly: what goes wrong for whom, and what to do. The page puts all of them into one comment.
4 and 5. A row for each of the others below, also the refused ones: a sentence that says what goes wrong for whom. The page shows the words of the reviewer opposite.
-->
