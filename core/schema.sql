CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY,provider TEXT,label TEXT,state TEXT DEFAULT 'unknown',identity TEXT DEFAULT '',profile TEXT DEFAULT '',executable TEXT DEFAULT '',detail TEXT DEFAULT '',buckets TEXT DEFAULT '[]',observed INTEGER, connection TEXT NOT NULL DEFAULT 'native', removedAt INTEGER, localProfile INTEGER NOT NULL DEFAULT 0, desktopOrg TEXT NOT NULL DEFAULT '', quotaSource TEXT NOT NULL DEFAULT '', nativeSubject TEXT NOT NULL DEFAULT '', quotaStale INTEGER NOT NULL DEFAULT 1,keyRevision INTEGER NOT NULL DEFAULT 0, gatewayMode TEXT NOT NULL DEFAULT '', presetId TEXT NOT NULL DEFAULT '', baseUrl TEXT NOT NULL DEFAULT '', wireProtocol TEXT NOT NULL DEFAULT '', model TEXT NOT NULL DEFAULT '', modelCatalog TEXT NOT NULL DEFAULT '[]', runtimeMode TEXT NOT NULL DEFAULT 'builtin', allowEmptyKey INTEGER NOT NULL DEFAULT 0, hasKey INTEGER NOT NULL DEFAULT 0, customHeaders TEXT NOT NULL DEFAULT '', checked INTEGER, checkResult TEXT NOT NULL DEFAULT '', checkDetail TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT,path TEXT UNIQUE,root TEXT,route TEXT,created INTEGER);
CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY,projectId TEXT REFERENCES projects(id),title TEXT,goal TEXT,acceptance TEXT,state TEXT,reason TEXT DEFAULT '',wake INTEGER,created INTEGER,updated INTEGER,baseline TEXT,retryAccountId TEXT REFERENCES accounts(id));
CREATE TABLE IF NOT EXISTS runs(id TEXT PRIMARY KEY,taskId TEXT REFERENCES tasks(id),accountId TEXT REFERENCES accounts(id),nativeId TEXT DEFAULT '',pid INTEGER,started INTEGER,ended INTEGER,outcome TEXT DEFAULT 'running',sessionScope TEXT NOT NULL DEFAULT '',handoffReason TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY,taskId TEXT REFERENCES tasks(id),runId TEXT,kind TEXT,text TEXT,ref TEXT,at INTEGER);
CREATE INDEX IF NOT EXISTS event_task ON events(taskId,id);
CREATE TABLE IF NOT EXISTS imports(projectId TEXT REFERENCES projects(id),sourceKey TEXT,title TEXT,source TEXT,body TEXT,at INTEGER,PRIMARY KEY(projectId,sourceKey));
CREATE TABLE IF NOT EXISTS locks(root TEXT PRIMARY KEY,taskId TEXT UNIQUE REFERENCES tasks(id));
CREATE TABLE IF NOT EXISTS cooldowns(accountId TEXT PRIMARY KEY REFERENCES accounts(id),untilTime INTEGER,blockedAt INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS reviews(taskId TEXT PRIMARY KEY,changes TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS api_projects(projectId TEXT NOT NULL REFERENCES projects(id), accountId TEXT NOT NULL DEFAULT 'deepseek', PRIMARY KEY(projectId, accountId));
CREATE TABLE IF NOT EXISTS segments(taskId TEXT PRIMARY KEY REFERENCES tasks(id),base TEXT NOT NULL,stop TEXT,previous TEXT NOT NULL DEFAULT '[]',saved TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS project_visibility(projectId TEXT PRIMARY KEY REFERENCES projects(id));
CREATE TABLE IF NOT EXISTS conversations(
  id TEXT PRIMARY KEY, projectId TEXT NOT NULL REFERENCES projects(id), source TEXT NOT NULL,
  sourceKey TEXT, nativeId TEXT, title TEXT NOT NULL, customTitle TEXT, created INTEGER NOT NULL,
  updated INTEGER NOT NULL, pinned INTEGER, archived INTEGER, sourcePinned INTEGER NOT NULL DEFAULT 0,
  sourceArchived INTEGER NOT NULL DEFAULT 0, fingerprint TEXT, issue TEXT NOT NULL DEFAULT '',
  taskId TEXT UNIQUE REFERENCES tasks(id), UNIQUE(projectId,sourceKey)
);
CREATE INDEX IF NOT EXISTS conversation_project ON conversations(projectId,updated);
CREATE TABLE IF NOT EXISTS conversation_messages(
  chatId TEXT NOT NULL REFERENCES conversations(id), position INTEGER NOT NULL, role TEXT NOT NULL,
  text TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(chatId,position)
);
CREATE INDEX IF NOT EXISTS conversation_message_time ON conversation_messages(chatId,at,position);
CREATE TABLE IF NOT EXISTS chat_requests(taskId TEXT NOT NULL REFERENCES tasks(id), requestId TEXT NOT NULL, PRIMARY KEY(taskId,requestId));
CREATE TABLE IF NOT EXISTS project_locations(projectId TEXT NOT NULL REFERENCES projects(id),path TEXT NOT NULL,PRIMARY KEY(projectId,path));
CREATE TABLE IF NOT EXISTS native_histories(runId TEXT PRIMARY KEY REFERENCES runs(id),projectId TEXT NOT NULL REFERENCES projects(id),sourceKey TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS native_history_project ON native_histories(projectId,sourceKey);
CREATE TABLE IF NOT EXISTS chat_run_context(runId TEXT PRIMARY KEY REFERENCES runs(id),requestEvent INTEGER NOT NULL,fingerprint TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS project_sync(projectId TEXT PRIMARY KEY REFERENCES projects(id), checked INTEGER NOT NULL, issue TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pending_key_removal(accountId TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS attachments(
  id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
  path TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS event_attachments(
  eventId INTEGER NOT NULL REFERENCES events(id), attachmentId TEXT NOT NULL REFERENCES attachments(id),
  position INTEGER NOT NULL, PRIMARY KEY(eventId, attachmentId)
);
CREATE INDEX IF NOT EXISTS event_attachment_order ON event_attachments(eventId, position);
CREATE TABLE IF NOT EXISTS plugin_roots(
  path TEXT PRIMARY KEY, added INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plugin_toggles(
  pluginKey TEXT PRIMARY KEY, disabled INTEGER NOT NULL DEFAULT 0
);
