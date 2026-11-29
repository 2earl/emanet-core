-- Personal data breaches (KVKK m.12/5; Board decisions 2019/10 and 2019/271): each one recorded
-- with what happened, whom it touched, its likely effects and the measures taken, and when the
-- Board and the people concerned were told. The Board is told within 72 hours of learning of it.
CREATE TABLE breaches (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  learned_at INTEGER NOT NULL,          -- when 2earl learned of it: the 72 hours run from here
  occurred_from INTEGER,
  occurred_to INTEGER,
  what TEXT NOT NULL,                   -- what happened and how it was found
  data TEXT NOT NULL DEFAULT '',        -- categories of data and of people, how many (estimate)
  effects TEXT NOT NULL DEFAULT '',     -- likely consequences for the people
  measures TEXT NOT NULL DEFAULT '',    -- taken and planned, including to limit the effects
  board_notified_at INTEGER,
  board_reference TEXT,
  delay_reason TEXT,                    -- required when the Board was told after 72 hours
  subjects_notified_at INTEGER,
  subjects_method TEXT,                 -- directly, or on the website when they can't be reached
  closed_at INTEGER,
  created_by TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX breaches_open ON breaches (closed_at, learned_at);
