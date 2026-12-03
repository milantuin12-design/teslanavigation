-- Track whether the owner of a report has opened admin replies.
-- Additive only: existing conversations and messages are preserved.
ALTER TABLE report_messages ADD COLUMN read_by_user_at TEXT;
CREATE INDEX IF NOT EXISTS report_messages_unread_admin_idx
  ON report_messages(report_id, is_admin, read_by_user_at);
