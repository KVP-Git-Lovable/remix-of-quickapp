## What changes

<!-- In plain words: what this pull request changes, and why. -->

## How it was tested

<!-- Tick what you ran; say what you could not test. -->

- [ ] `npm run typecheck`, `npm run lint`, `npm run build`, `npm test`
- [ ] Server functions: `npm run test:functions`
- [ ] Tally connector: `npm run test:connector`
- [ ] Database tests (`supabase/tests/`)
- [ ] Tried by hand in the read-only test session (`npm run preview:readonly`)
- [ ] New or changed tests for this change (`docs/QA_PIPELINE.md`, "How to add tests for a new feature")

## Risk

<!-- Tick what applies and say how it was handled. -->

- [ ] Changes the database: a new migration, a policy (RLS), a trigger or a database function
- [ ] Changes what goes to or comes from TallyPrime
- [ ] Changes a server function in `supabase/functions/` (a push to the branch connected to Lovable deploys it to the live project)
- [ ] Changes sign-in, roles or who can see which records
- [ ] Changes offline saving or syncing
- [ ] Changes prices, schemes, stock or payment amounts

## Before merging

- [ ] The required checks pass
- [ ] No key, password, customer name or other customer data in the change (this repository is public)
- [ ] AGENTS.md is updated if a rule of the architecture changed
