-- A vehicle already in a custodian car park can't be hunted. A case that arrives for it (a second
-- creditor, or the same one again after the vehicle left and came back into its hands) waits for
-- staff: "in_custody". Until now such a case went straight to `active` and no one could see it:
-- agents' lists leave out vehicles in custody, and Merkez had no view of it.
--
-- SQLite can't change a CHECK constraint in place: the table is rebuilt with the new kind.
CREATE TABLE review_items_new (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('plate_conflict', 'missing_vin', 'delivery', 'in_custody')),
  subject_id TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  resolved_by TEXT,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);
INSERT INTO review_items_new (id, kind, subject_id, detail, status, resolved_by, created_at, resolved_at)
  SELECT id, kind, subject_id, detail, status, resolved_by, created_at, resolved_at FROM review_items;
DROP TABLE review_items;
ALTER TABLE review_items_new RENAME TO review_items;
CREATE INDEX review_items_open ON review_items (status, created_at);
CREATE INDEX review_items_subject ON review_items (subject_id, status);

-- Cases that went active on a vehicle in custody (the bug above) now wait for staff, with the
-- review that says why. Nothing was ever claimed on them: custody hides a vehicle from agents.
INSERT INTO review_items (id, kind, subject_id, detail, created_at)
  SELECT lower(hex(randomblob(4)) || '-' || hex(randomblob(2)) || '-4' || substr(hex(randomblob(2)), 2)
           || '-' || substr('89ab', 1 + (abs(random()) % 4), 1) || substr(hex(randomblob(2)), 2)
           || '-' || hex(randomblob(6))),
         'in_custody', c.id, json_object('custody_since', v.custody_since), c.updated_at
  FROM cases c JOIN vehicles v ON v.id = c.vehicle_id
  WHERE c.status = 'active' AND v.custody_since IS NOT NULL;
UPDATE cases SET status = 'pending_identity'
  WHERE status = 'active'
    AND vehicle_id IN (SELECT id FROM vehicles WHERE custody_since IS NOT NULL);
