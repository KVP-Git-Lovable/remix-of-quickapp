-- ONLY IF EVERY PAGE SHOWS ERRORS RIGHT AFTER STEP 6 OR LATER. Switches off the check that runs before each request of the app.
-- Safe while there is one organization. Afterwards still run the undo files, from the last step done back to 1.
alter role authenticator reset pgrst.db_pre_request;
notify pgrst, 'reload config';
