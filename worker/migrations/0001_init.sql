-- PIXEL RIDE : schéma initial
CREATE TABLE routes (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#ffcc33',
  distance_m REAL NOT NULL,
  gain_m REAL NOT NULL,
  loss_m REAL NOT NULL,
  min_ele REAL NOT NULL,
  max_ele REAL NOT NULL,
  bbox TEXT NOT NULL,
  gpx_key TEXT NOT NULL,
  profile_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE checkpoints (
  id TEXT PRIMARY KEY,
  route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  lat REAL NOT NULL,
  lon REAL NOT NULL,
  dist_m REAL NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_checkpoints_route ON checkpoints(route_id, dist_m);

CREATE TABLE segments (
  id TEXT PRIMARY KEY,
  route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  color TEXT NOT NULL,
  start_m REAL NOT NULL,
  end_m REAL NOT NULL,
  gain_m REAL NOT NULL DEFAULT 0,
  avg_grade REAL NOT NULL DEFAULT 0,
  max_grade REAL NOT NULL DEFAULT 0
);
CREATE INDEX idx_segments_route ON segments(route_id, start_m);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  route_id TEXT NOT NULL REFERENCES routes(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  share_token TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  summary_json TEXT,
  track_key TEXT
);
CREATE INDEX idx_sessions_status ON sessions(status, started_at);
CREATE INDEX idx_sessions_route ON sessions(route_id, started_at);

CREATE TABLE checkpoint_passes (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  checkpoint_id TEXT NOT NULL,
  name TEXT NOT NULL,
  passed_at INTEGER NOT NULL,
  elapsed_s INTEGER NOT NULL,
  PRIMARY KEY (session_id, checkpoint_id)
);

CREATE TABLE segment_results (
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  segment_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER NOT NULL,
  duration_s INTEGER NOT NULL,
  avg_speed REAL NOT NULL,
  PRIMARY KEY (session_id, segment_id)
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  from_rider INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  delivered_at INTEGER,
  read_at INTEGER,
  ip_hash TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_messages_session ON messages(session_id, created_at);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE bans (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  value TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (kind, value)
);
