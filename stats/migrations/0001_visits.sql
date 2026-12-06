-- One row per installation: decides whether a report starts a new visit.
CREATE TABLE devices (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  version TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  grp TEXT NOT NULL DEFAULT '',
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);

-- One row per visit: the app was opened after at least 30 minutes away.
CREATE TABLE visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device TEXT NOT NULL,
  at INTEGER NOT NULL,
  day TEXT NOT NULL,
  platform TEXT NOT NULL,
  version TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  grp TEXT NOT NULL DEFAULT ''
);
CREATE INDEX visits_at ON visits (at);
CREATE INDEX visits_day ON visits (day);
CREATE INDEX visits_device ON visits (device, at);
