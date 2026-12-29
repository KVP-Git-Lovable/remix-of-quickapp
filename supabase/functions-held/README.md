# Functions held back from the live project

A push to the branch connected to Lovable deploys every function in
`supabase/functions/`. The functions in this folder came from the staging
project unchanged, but they answer callers who are not signed in, so they are
kept here, where nothing deploys them. Nothing else in them was altered.

Neither feature can be used on the live project today (no employee is entered
in the employee directory, and Zoho Books is not linked), so holding them back
takes nothing away. The pages that call them show an error until they return.

## employee-portal-api

Used by `/employee-portal` and `/employee-portal/login`. Deployed with
`verify_jwt = false`, it reads and writes with the service role and checks no
caller:

- `search_retailers` returns name, address, phone and location of up to 300
  shops per call, with free-text search, to anyone who has the address.
- `save_visit`, `update_visit` and `delete_visit` write or delete any row of
  `employee_market_visits`; `list_visits` reads any employee's visits.
- `list_partners` lists every employee's name, code and department.
- `login` returns the whole employee row, PIN included, and the PIN is
  optional: with none set, a phone number alone signs in.

Before it goes back: `login` has to hand out a session the other actions
verify (and no PIN), a PIN has to be required, and each action has to be
limited to the signed-in employee.

## zoho-sync-customers

Used by `src/hooks/useZohoSync.ts`. Deployed with `verify_jwt = false`; the
caller's sign-in is read "best-effort" for the audit row only and never
required:

- `mode: "sync"` or `"sync_all"` with `dry_run: true` returns the Zoho payload
  (name, phone, email, address, GST number, PAN) of up to 500 shops per call
  once Zoho Books is linked.
- Without `dry_run` it pushes those shops to Zoho Books and writes the result
  on each shop.
- Even with Zoho not linked, a caller who knows a shop's id can set its
  `zoho_sync_status` to `skipped` and read its name.

Before it goes back: require a signed-in user who may manage the Zoho link, as
`zoho-pull-items` already does (`canManage`). Staging also calls it from the
database for new shops; that caller then needs its own secret.

## Putting one back

Move its folder to `supabase/functions/` and add to `supabase/config.toml`:

```toml
[functions.<name>]
verify_jwt = false
```

Both entries were `verify_jwt = false` on staging.
