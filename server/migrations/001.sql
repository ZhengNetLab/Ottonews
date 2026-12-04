CREATE TABLE settings (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
CREATE TABLE feeds (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL UNIQUE, kind TEXT NOT NULL,
  topic TEXT NOT NULL, language TEXT NOT NULL, terms_url TEXT NOT NULL, attribution TEXT NOT NULL,
  policy TEXT NOT NULL, retain_days INTEGER NOT NULL, enabled INTEGER NOT NULL,
  etag TEXT, modified TEXT, last_attempt TEXT, last_success TEXT, retry_at TEXT
);
CREATE TABLE feed_runs (
  id INTEGER PRIMARY KEY, feed_id TEXT NOT NULL REFERENCES feeds(id), at TEXT NOT NULL, status TEXT NOT NULL,
  latency INTEGER NOT NULL, retrieved INTEGER NOT NULL DEFAULT 0, usable INTEGER NOT NULL DEFAULT 0,
  full_text INTEGER NOT NULL DEFAULT 0, duplicates INTEGER NOT NULL DEFAULT 0, unique_items INTEGER NOT NULL DEFAULT 0,
  new_urls INTEGER NOT NULL DEFAULT 0, new_recent INTEGER NOT NULL DEFAULT 0,
  total_words INTEGER NOT NULL DEFAULT 0, delay_sum REAL NOT NULL DEFAULT 0, dated INTEGER NOT NULL DEFAULT 0,
  topics TEXT NOT NULL DEFAULT '[]', error TEXT
);
CREATE INDEX feed_runs_at ON feed_runs(feed_id,at);
CREATE TABLE articles (
  id INTEGER PRIMARY KEY, feed_id TEXT NOT NULL REFERENCES feeds(id), guid TEXT NOT NULL, url TEXT NOT NULL,
  title TEXT NOT NULL, description TEXT NOT NULL, content TEXT NOT NULL, source_text TEXT NOT NULL,
  published TEXT, collected TEXT NOT NULL, language TEXT NOT NULL, categories TEXT NOT NULL,
  word_count INTEGER NOT NULL, hash TEXT NOT NULL, quality TEXT NOT NULL, status TEXT NOT NULL,
  cluster_id INTEGER, features TEXT NOT NULL, author TEXT NOT NULL, is_update INTEGER NOT NULL,
  UNIQUE(feed_id,guid,hash)
);
CREATE INDEX article_url ON articles(url);
CREATE INDEX article_hash ON articles(hash);
CREATE INDEX article_pool ON articles(status,published);
CREATE TABLE models (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, day TEXT NOT NULL, cutoff TEXT NOT NULL,
  first_sample TEXT, last_sample TEXT, parameters TEXT NOT NULL, algorithm TEXT NOT NULL,
  UNIQUE(kind,day)
);
CREATE TABLE editions (
  day TEXT PRIMARY KEY, created TEXT NOT NULL, target INTEGER NOT NULL, reason TEXT,
  interest_model INTEGER NOT NULL REFERENCES models(id), language_model INTEGER NOT NULL REFERENCES models(id),
  settings TEXT NOT NULL, candidates TEXT NOT NULL
);
CREATE TABLE versions (
  id INTEGER PRIMARY KEY, day TEXT NOT NULL REFERENCES editions(day), article_id INTEGER NOT NULL REFERENCES articles(id),
  rank INTEGER NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, lemmas TEXT NOT NULL, topic TEXT NOT NULL,
  source TEXT NOT NULL, attribution TEXT NOT NULL, published TEXT NOT NULL, provider TEXT NOT NULL,
  requested_model TEXT NOT NULL, resolved_model TEXT NOT NULL, prompt TEXT NOT NULL,
  predicted REAL NOT NULL, title_predicted REAL NOT NULL, target_min REAL NOT NULL, target_max REAL NOT NULL,
  recommendation TEXT NOT NULL, predicted_interest REAL NOT NULL, reasons TEXT NOT NULL,
  UNIQUE(day,rank), UNIQUE(day,article_id)
);
CREATE TABLE ratings (
  id INTEGER PRIMARY KEY, version_id INTEGER NOT NULL REFERENCES versions(id), value INTEGER NOT NULL CHECK(value BETWEEN 1 AND 5),
  kind TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX ratings_latest ON ratings(kind,version_id,id);
CREATE TABLE sessions (id TEXT PRIMARY KEY, version_id INTEGER NOT NULL UNIQUE REFERENCES versions(id), opened TEXT NOT NULL);
CREATE TABLE vocabulary (
  id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, lemma TEXT NOT NULL, pos TEXT NOT NULL, meaning TEXT NOT NULL,
  note TEXT NOT NULL, forms TEXT NOT NULL, saved TEXT, exported TEXT
);
CREATE TABLE unknown_events (
  id INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES sessions(id), vocabulary_id INTEGER NOT NULL REFERENCES vocabulary(id),
  part TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, surface TEXT NOT NULL, lemma TEXT NOT NULL,
  sentence TEXT NOT NULL, offset INTEGER NOT NULL, translation TEXT NOT NULL, at TEXT NOT NULL, lookup TEXT NOT NULL,
  version_id INTEGER NOT NULL REFERENCES versions(id), language_model INTEGER NOT NULL REFERENCES models(id),
  UNIQUE(session_id,part,start,end)
);
CREATE INDEX unknown_vocab ON unknown_events(vocabulary_id,at);
CREATE TABLE reading_stats (
  language_model INTEGER NOT NULL REFERENCES models(id), session_id TEXT NOT NULL REFERENCES sessions(id), part TEXT NOT NULL,
  total INTEGER NOT NULL, unknown_tokens INTEGER NOT NULL, unknown_lemmas INTEGER NOT NULL,
  PRIMARY KEY(language_model,session_id,part)
);
CREATE TABLE mastery_history (
  language_model INTEGER NOT NULL REFERENCES models(id), vocabulary_id INTEGER NOT NULL REFERENCES vocabulary(id),
  probability REAL NOT NULL, encounters INTEGER NOT NULL, unmarked INTEGER NOT NULL, marked INTEGER NOT NULL,
  first_seen TEXT NOT NULL, last_seen TEXT NOT NULL, PRIMARY KEY(language_model,vocabulary_id)
);
CREATE TABLE ai_cache (key TEXT PRIMARY KEY, task TEXT NOT NULL, response TEXT NOT NULL, resolved_model TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE ai_calls (
  id INTEGER PRIMARY KEY, task TEXT NOT NULL, provider TEXT NOT NULL, requested_model TEXT NOT NULL,
  resolved_model TEXT, at TEXT NOT NULL, input INTEGER, output INTEGER, cost_usd REAL, status TEXT NOT NULL
);
CREATE TABLE jobs (id INTEGER PRIMARY KEY, kind TEXT NOT NULL, day TEXT NOT NULL, started TEXT NOT NULL, finished TEXT, status TEXT NOT NULL, detail TEXT);
CREATE INDEX jobs_recent ON jobs(kind,day,id);
CREATE TABLE leases (kind TEXT PRIMARY KEY, owner TEXT NOT NULL, expires INTEGER NOT NULL);
