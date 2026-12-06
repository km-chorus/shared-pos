-- Staff accounts (2026-12-06): attendants beside the owner. The new role value needs no change in SQLite (roles are
-- stored as text); the flag below makes an attendant change a password the owner chose. ADD COLUMN keeps the table
-- (and its CHECK and case-insensitive rules) as it is.
ALTER TABLE "users" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;
