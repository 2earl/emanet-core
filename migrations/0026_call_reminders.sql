-- Reminders about the video call (src/journey.ts): one to the applicant a few hours before a
-- confirmed call, one when a proposed time has gone unanswered for a day. A new booking clears both.
ALTER TABLE agents ADD COLUMN call_reminded_at INTEGER;
ALTER TABLE agents ADD COLUMN call_nudged_at INTEGER;
