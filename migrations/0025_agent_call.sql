-- The video call with an applicant (src/journey.ts): staff book a time once the documents are
-- checked, the applicant confirms it or asks for another, staff make the call and record it.
-- A new submission clears the booking; erasing the person clears it too.
ALTER TABLE agents ADD COLUMN call_at INTEGER;
ALTER TABLE agents ADD COLUMN call_booked_by TEXT;
ALTER TABLE agents ADD COLUMN call_booked_at INTEGER;
ALTER TABLE agents ADD COLUMN call_reply TEXT CHECK (call_reply IN ('confirmed', 'another_time'));
ALTER TABLE agents ADD COLUMN call_reply_note TEXT;
ALTER TABLE agents ADD COLUMN call_replied_at INTEGER;
