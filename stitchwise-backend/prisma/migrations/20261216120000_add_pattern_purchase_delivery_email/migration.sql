-- "Your pattern is ready" delivery note.
--
-- Records that the buyer was emailed about this purchase, so the note is sent
-- exactly once per purchase even though the grant path runs on every login.
-- NULL means "not sent yet"; the grant path claims the row before sending and
-- releases it again if the provider refuses the message, so a later login
-- retries instead of silently losing the note.
ALTER TABLE "PatternPurchase" ADD COLUMN "deliveryEmailedAt" DATETIME;
