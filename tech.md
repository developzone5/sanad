# خطة تقنية `<TICKET-1>`

`GET /api/path`

| الفرونت يرسل | الباك يرجّع |
|---|---|
| `field` `field` | `field` `field` |

## باك اند

| القرار | نستخدم | بدل | ليش |
|---|---|---|---|
| <what it is about, such as: reading the list> | <what we use, such as: MySQL directly> | <the way not taken, such as: Redis> | <the technical reason, a few words> |

| | |
|---|---|
| `<File.cs>` | <what changes in it> |
| `<NewFile.cs>` | جديد: <what it holds> |

## فرونت اند

<the same: its decisions, then its files>

<!-- The rules of the form. Leave them out of the file.
- The reader is a developer who builds one of the two sides. Only technical decisions stand here: no user, no role, no story, no problem of the ticket. "The list changes every minute", never "a student who moved".
- The words are short and everyday, the names of technologies stay as they are. Somebody understands each row alone, at one look.
- 2 to 5 decisions for each side, only those that somebody would ask about: the database or a cache such as Redis, where a list is filtered and counted, a new request or the one that is there, a new column or a value worked out when asked, a migration, a lock when two write at once; in the page: where a state is kept, which component or library, when a request goes out.
- Nothing is invented: every file, field and technology comes from the code or the ticket. A new field is the proposal of this page.
- Only one side changes? Its part alone, without the request.
- In the language of the developer. In English: # Technical plan, | The front-end sends | The back-end returns |, ## Back-end, ## Front-end, | Decision | We use | Instead of | Why |, new.
-->
