# Staging sync: the database update

These seven files bring the Remix of QuickApp database (the live one, with the
Tally connector) to the structure of the staging database, as staging was on
17 December 2026 (checked again on 18 December: unchanged).

They were generated from a comparison of the two databases. Staging's own
migration files are in `supabase/migrations/` as a record; they are **not** to
be run one by one here, because many of them depend on staging's history.

The new app version (staging's code in this branch) needs this update. Run the
update first and publish the code soon after.

## How to run

In the SQL editor of the Supabase project, one file at a time, in this order:

| Order | File | What it does |
|---|---|---|
| 1 | `1_structure.sql` | 128 new tables, 300 new columns on 49 existing tables, rules, links between tables, indexes |
| 2 | `2a_functions.sql` | functions, file 1 of 4 |
| 3 | `2b_functions.sql` | functions, file 2 of 4 |
| 4 | `2c_functions.sql` | functions, file 3 of 4 |
| 5 | `2d_functions.sql` | functions, file 4 of 4 (517 functions in all: 385 new, 132 changed) |
| 6 | `3_triggers_access.sql` | 7 views, 135 triggers, access rules, live updates for 3 tables, 15 storage areas with their rules |
| 7 | `4_settings_jobs.sql` | rows the new screens read, the invoice counter, 10 scheduled jobs |

- Each file is one transaction: it is applied completely or not at all.
- Each file first checks that it is in the right database and that the file
  before it has run. If not, it stops with a message and changes nothing.
- Every file can be run again without harm.
- The functions are in four files because the SQL editor refuses a request
  above about 1 MB.
- The editor asks to confirm a "destructive operation". That is expected: the
  files replace functions and the rules listed below.
- A file that cannot get a table within 10 seconds (someone is saving at that
  moment) stops with a lock timeout and changes nothing. Run it again.

Run all seven without a long break: between the files the database is partly
old and partly new.

## What it never does

- It removes no table, no column that holds data, and no record.
- It touches nothing of the Tally connector: no `tally_*` table, function,
  trigger or job is changed.
- It keeps everything only the live database has (15 tables, their rules and
  functions).

## What it removes or replaces

- 10 old uniqueness rules and value checks the new version replaces, and 7
  rules that get a new definition (mostly a longer list of allowed values).
- 3 links between tables that existed twice (the app cannot look up related
  records while there are two).
- 15 access rules staging no longer has. They were wider than what replaces
  them: everyone could change distributor types; every signed-in user
  could change feedback questions and policies, delete distributors, and read
  and change the chat memory of the WhatsApp assistant (`user_context`); the
  old reward redemption rules.
- Older versions of 5 functions whose parameters or result columns changed.
- `leave_balance.remaining_balance` is rebuilt, because it is calculated from
  two columns that now hold half days.

## Records it writes

In the records that exist today only new columns are filled in. The values
they hold today are not changed, and no record is removed (checked by comparing
every record of the test copy before and after a run). The one exception is
the list of the access watch.

- Business plan entries saved twice: the newest stays active, the older ones
  are kept and marked inactive.
- The invoice counter is set back to the highest number in use if it had run
  far ahead of it, so the next bill carries on from the last one.
- Visits that belong to an activity event get the link to that event.
- Settings rows the new screens need, only where they are missing: choice
  lists, loyalty levels, starting settings, 24 feature switches, permissions
  for the new screens (each one also leaves an entry in the change log
  `product_audit_log`), two target types with weight 0, five ready-made team
  games (switched off).
- The list of the access watch (`rls_baseline`) is brought in step with the
  replaced rules.

The scheduled jobs write later, by themselves: period targets from the
business plans (first night), one loyalty level per retailer, leaderboards.
Running the files a second time creates those period targets at once; it
changes nothing else.

## Where it differs from staging on purpose

- **Balances.** Staging recalculates what a retailer owes from the ledger
  (`trg_reconcile_on_*`, `trg_log_payment_to_ledger`). Those five triggers are
  not created; the live trigger `trg_credit_ledger_sync` stays. Switching over
  would change the balance of about one retailer in nine.
- **Zoho.** The nine triggers that send changes to Zoho Books, and their
  five functions, are left out. Zoho is not linked here.
- **Jobs that call outside the database** are not scheduled:
  `report-dispatcher-15min`, `process-journeys-5min`, `journey-retry-due-5min`,
  `whatsapp-webhook-warmup`, `zoho-pull-customers-every-15-min`,
  `monthly-competency-calculation`, `auto-end-day-10pm`; nor are
  `db-health-daily-snapshot` and `db-health-prune`. On staging the first seven
  call staging's address with staging's keys.
- **Beat names.** `idx_beats_unique_name_user` is not created: 14 groups of
  beats here share a name.
- **Feedback answers.** `uq_feedback_responses_one_per_question` covers the
  whole table. On staging it covers only part of it, and saving an answer to a
  custom question fails there.
- **Storage.** The storage areas that exist here keep their own rules; 16 of
  staging's rules for them (three of them public read access) are not taken.
- **Connector installer.** The storage area `tally-connector` and its one rule
  (system administrators may download) exist only here. They come from
  `supabase/migrations/20261218120000_tally_connector_download.sql`, not from
  staging, which has no Tally connector.
- **Upload limits.** Every storage area here has an upload limit of its own:
  the 27 that had none got 50 MB
  (`supabase/migrations/20261218153000_storage_folders_keep_50mb_limit.sql`),
  because the project's limit went from 50 MB to 300 MB for the connector
  installer and an area without a limit takes the project's. On staging 18
  areas have none. An area taken over from staging later needs a limit too.
- **Duplicate check on retailers** stays limited to changes of phone, GST
  number, location, name and address, as it is here. On staging it runs on
  every change, which here would also run on each balance pulled from Tally.
- **Tables of staging that are not created:** its backups and transfer tables
  (`_claude_port_transfer`, `_variant_promotion_backup_20261105`,
  `dit_running_balance_backup_20261022`, `bak_mahaveer_*`),
  `variant_promotion_map` and `product_mrp_overrides`.
- **Staging's own settings are not copied:** games, actions and tiers, saved
  reports, WhatsApp templates, Google Ads settings, push and fleet settings,
  help agents, price books, tax masters, the employee directory, banners,
  exchange rates.

## How it was tested

On a local PostgreSQL copy of the live structure with invented records,
applied as an owner without superuser rights, twice, in order and out of
order. On the result: every function checked and called as five kinds of
user, a full working day replayed (orders, payments, cancelling, stock,
packing, delivery, invoices, the Tally connector's polls and answers), every
scheduled job run once, every existing record saved again, and every table
lookup and function call of the old and the new app checked. The live
database was read (never written) to check its records against each new rule.

## Applied to the live database

Applied on 18 December 2026 at 05:48 UTC (11:18 in India) to the Remix of
QuickApp database. All seven files ran in one transaction instead of seven,
so the database was never partly old and partly new. They were sent through a
temporary, token-protected intake table, checked there against the checksums
below before running, and the intake was removed afterwards. Nothing was
added to the migration list of the database: these files are the record.

Checked on the live database right after:

- The structure is the same as the rehearsed result: tables, columns,
  defaults, rules, indexes, triggers, access rules, functions, views and
  rights.
- 586,997 records in 510 tables were compared before and after. None was
  removed. None was altered apart from six rows of `rls_baseline` (as
  designed), the rows the running connector writes at every poll and every
  pull of masters, and one user's logout.
- No Tally table, function, trigger or rule changed, and the connector kept
  reporting in.
- The invoice counter went from 52,400 to 524, the highest number in use; the
  next invoice gets 525.

Two things the rehearsal on a copy could not show:

- The transaction held its locks for about 12 seconds (under 3 on the copy).
  Requests that needed a locked table waited. One poll of the Tally connector
  waited longer than the 8 seconds the API allows and was refused; the
  connector polled again a few seconds later. The refused poll had claimed no
  job, so none was lost. Run an update of this size at a quiet moment.
- pg_cron did not notice the ten new jobs: they were in `cron.job`, but the
  hourly one did not start at 06:00 UTC. The likely cause is the size of the
  transaction, which overflows the queue on which pg_cron hears that its job
  list changed. `select cron.alter_job(<id of one job>, active := true);`
  changes nothing in the job and makes pg_cron read its list again; it was run
  once at 06:11 UTC. After a large update that adds jobs, run it and check in
  `cron.job_run_details` that a new job starts.

## Checksums (SHA-256)

```
a118db92ae824b4a051b3f66a45df119d5adee427e1b3f5ed9a4ea4b850572e6  1_structure.sql
d29c19e44231f1b73aa76a5ab9f883743635b0b0df51328f6dae4bf9be4b8815  2a_functions.sql
bfbc3197c08cd54ca6e726dad3856b24ed19212c9c334404b5f41f321f3b5743  2b_functions.sql
21446510890ace6d4ddf67588d32ee7e1fe8fa9c44534fdef67c24993c6d01e0  2c_functions.sql
833adf7141dd1d8d8fcc0ea4efdb6a7a1b930cf591a05e67e9abba2ce9da570b  2d_functions.sql
e899e41cd105b49ee7271b57cb9143d6c9f84acedb44679d24bde891c783f09b  3_triggers_access.sql
727ef36d04e6ab39058177636041d87ff0535e3029eeee95ce2f5c322a7942ac  4_settings_jobs.sql
```

The files are kept with LF line endings (`.gitattributes` in this folder), so
the checksums are the same on every computer.
