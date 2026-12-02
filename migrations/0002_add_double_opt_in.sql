-- Double opt-in for newsletter subscribers.
-- Existing subscribers are treated as confirmed (DEFAULT 1).
-- New signups are inserted with confirmed = 0 until they click the email link.
ALTER TABLE subscribers ADD COLUMN confirmed INTEGER NOT NULL DEFAULT 1;

-- When the last confirmation email was sent, used to throttle resends.
ALTER TABLE subscribers ADD COLUMN confirm_sent_at DATETIME;
