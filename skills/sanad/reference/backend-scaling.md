<!-- Author: Eng. Mohammed Almutairi - Developzone.net -->
<!-- Loaded before DB writes, migrations, transactions, workers or exports: by /sanad Step 3 and /gate (DB proofs); handed to the braintrust's Database optimizer in its evidence pack. -->

# Backend scaling — concurrency, queries, transactions, migrations, workers

Written for **.NET / EF Core / MySQL / Docker (multi-instance)**; map the names to your stack. These are rules.

## Concurrency & retry safety (multi-instance)

With N replicas, in-process locks and app-side checks do not work across instances. The DB is the only serialization point.

- No check-then-act in app code (`if(!exists) Add`, `if(stock>0) decrement`): two concurrent requests both pass. Enforce it in the DB: UNIQUE/CHECK constraints, one guarded `UPDATE ... WHERE id=@id AND stock>0` that asserts affected-rows==1, or row locks inside the tx. Catch duplicate-key errors and return a domain result, not a 500.
- A state-changing handler that can be retried (payment, webhook, message consumer, POST-redirect) MUST be idempotent: a caller-supplied idempotency/event key, stored under a UNIQUE constraint, duplicates stopped inside the same write transaction. Outbound third-party calls pass an idempotency key; a timeout is UNKNOWN (verify, never blindly resend).
- **A retrying execution strategy replays the whole unit, also after an AMBIGUOUS commit** (the server committed, the acknowledgement was lost). A non-idempotent unit (an INSERT with a generated key, a `count = count + 1`) then runs twice. Every unit under a retrying strategy is naturally idempotent or verifies before replay (EF: `ExecuteInTransactionAsync(..., verifySucceeded)` checking a row only that attempt could write, or a stored idempotency key). Prove it on the real provider: an interceptor that throws once AFTER the commit, and one that throws BEFORE it (2 tests).
- **A unit that writes a parent row and inserts an FK child updates the parent FIRST.** The child's FK check takes a shared lock on the parent; insert-then-update lets two concurrent units deadlock (1213). Prove it with N parallel calls on the real provider.
- **Relational-only branches get a real-provider test.** InMemory skips transactions, retries, locks and FK checks. If the repo has opt-in real-DB tests (grep `*MySql*Tests`, an env-var-gated Fact), add it there; never accept "no real-DB harness exists" without that grep.

## Query & transaction scaling

- Transactions stay short and CPU-only: no HTTP, file I/O, email, queue publish or delay while one is open. Do external work before or after the commit; never hold row locks across the network. Expect deadlock and lock-wait timeout: a bounded retry around the unit, contended rows locked in a fixed order.
- Columns in a new or changed query's WHERE/JOIN/ORDER BY on a growing table get an index in the SAME migration (equality columns first, then range/sort). Keyset pagination (`WHERE id > @last ORDER BY id`) over deep OFFSET. No functions around indexed columns in WHERE.
- Exports and reports stream; never an unbounded set in memory. Bulk writes are set-based. Exports escape against CSV/Excel injection.
- Background workers take a fresh scoped DB context per unit (no captured singleton), catch per iteration so one failure does not kill the host, honor cancellation tokens, and are safe on every replica (DB claim/lease).

## Migrations under startup AutoMigrate MUST be crash-loop-safe

**MySQL auto-commits each DDL statement, but EF records a migration only after ALL its steps finish.** A migration that fails partway on a live table (a `CREATE INDEX` that times out at real data volume, unseen on a tiny local DB) keeps its earlier steps but is NOT recorded. Each retry runs it from the top and hits `DROP INDEX ... key doesn't exist` or `Duplicate key/column` → the app never reaches "listening" → CrashLoopBackOff → the OLD build keeps serving → new routes 404.

- Every step is idempotent: guard `DROP INDEX`/`CREATE INDEX`/`ADD COLUMN` with an `information_schema` check (prepared-statement pattern), dedup before any UNIQUE index on data not yet unique, and make the migration converge when re-run.
- **"Local applies clean" is NOT proof**: the failure depends on data volume.
- A migration already crash-looping on staging is the ONE allowed reason to edit an applied migration's `Up()` (it was never recorded, so an idempotent rewrite converges). Prove it: simulate the partial state and re-run to green.
- **"Local works, staging 404s most pages / features missing" = a mid-chain AutoMigrate crash-loop serving the old build, NOT a code bug.**

## Verify fast — stack notes

- Bind-mounted dev containers (`.:/app` + a file watcher): torn DLLs from a shared `bin/obj` crash the container. Isolate host output as [engineering-bar.md](engineering-bar.md) says, or `stop` the app container before a host run. Never run the app container and a host `F5` together.
- The CLI test runner has a fixed cost per run (host boot, assembly load, discovery: ~8s here) that `--filter` cannot remove. An IDE test runner (VS Test Explorer) keeps the host warm, so it is the fastest repeat loop for a human.
