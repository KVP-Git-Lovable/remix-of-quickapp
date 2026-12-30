# One database, several organizations

The database steps for the organizations, the super admin and the administrator rights, in the order in which they are applied. Each file is one transaction: it runs completely or not at all. The `-UNDO` files take a step back, from the last one to the first (8, 9 and 10 share the undo of 10), and only while there is one organization.

A push does not apply these files. They were tested on a copy of the database's structure with made-up rows.

`check-*.sql` only read. `emergency-front-door-off.sql` is for the case that every page shows errors after step 6 or later.
