# Architecture

- Tally integration uses a tenant-scoped Supabase queue and Edge Functions; browsers and shared products never call TallyPrime's local HTTP port directly or receive raw agent-table access.
- Tally agent tokens are bearer credentials stored only as SHA-256 hashes; pairing, polling, and acknowledgement functions validate them in code.
- Pulled Tally data updates QuickApp stock, outstanding balances, or receipts only through explicit entity mappings, and acknowledgement never enqueues an outbound job, preventing sync loops.
