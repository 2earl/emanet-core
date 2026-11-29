-- A case its partner marks as standing: it stays open without being confirmed again, until the
-- partner withdraws it or the vehicle reaches custody. The contract's 24-hour withdrawal duty is
-- what keeps it honest (docs/DESIGN.md §5).
ALTER TABLE cases ADD COLUMN standing INTEGER NOT NULL DEFAULT 0 CHECK (standing IN (0, 1));
