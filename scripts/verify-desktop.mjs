import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { coreClient, root } from './core-client.mjs';
if (process.platform !== 'darwin') throw new Error('此 UI 核验使用 macOS 辅助功能接口。');
const app =
  process.argv[2] || path.join(root, 'src-tauri/target/release/bundle/macos/Multi-AI.app');
const exe = execFileSync(
  '/usr/libexec/PlistBuddy',
  ['-c', 'Print CFBundleExecutable', path.join(app, 'Contents/Info.plist')],
  { encoding: 'utf8' },
).trim();
const bundled = path.join(app, 'Contents/MacOS');
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-ai-ui-'));
const project = path.join(data, 'Smoke Project');
const profile = path.join(data, 'codex');
const fixtureBin = path.join(data, 'codex-fixture');
let child;
try {
  await fs.mkdir(project);
  await fs.mkdir(path.join(data, 'bin'));
  await fs.mkdir(path.join(profile, 'sessions'), { recursive: true });
  await fs.writeFile(
    path.join(profile, 'sessions', 'sample.jsonl'),
    [
      {
        type: 'session_meta',
        payload: { id: 'ui-history', cwd: project, title: 'Imported smoke chat' },
      },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'user', content: 'Imported public message' },
      },
    ]
      .map((v) => JSON.stringify(v))
      .join('\n') + '\n',
  );
  execFileSync('go', [
    '-C',
    path.join(root, 'core'),
    'test',
    '-buildvcs=false',
    '-c',
    '-o',
    fixtureBin,
    '.',
  ]);
  await fs.symlink(fixtureBin, path.join(data, 'bin', 'codex'));
  const cli = coreClient(data, path.join(bundled, 'multi-ai-core'));
  try {
    const projectId = await cli.call({ type: 'project.open', path: project });
    await cli.call({ type: 'project.sync', projectId });
  } finally {
    await cli.close();
  }
  const db = new DatabaseSync(path.join(data, 'workbench.sqlite'));
  try {
    db.prepare('UPDATE accounts SET executable=?').run(path.join(data, 'missing-cli'));
    db.prepare("UPDATE accounts SET executable=?,profile=? WHERE id='codex-a'").run(
      fixtureBin,
      profile,
    );
  } finally {
    db.close();
  }
  child = spawn(path.join(bundled, exe), [], {
    cwd: project,
    env: {
      ...process.env,
      MULTI_AI_DATA: data,
      MULTI_AI_FIXTURE: '1',
      MULTI_AI_CAPTURE_CHAT: '1',
      CODEX_HOME: profile,
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const check = spawn(
    '/usr/bin/swift',
    [path.join(root, 'scripts/desktop-smoke.swift'), String(child.pid)],
    { stdio: 'inherit' },
  );
  const code = await new Promise((resolve, reject) => {
    check.once('error', reject);
    check.once('exit', resolve);
  });
  if (code !== 0) throw new Error('桌面交互核验失败');
  const verify = new DatabaseSync(path.join(data, 'workbench.sqlite'), {
    readOnly: true,
  });
  try {
    const total = verify.prepare('SELECT COUNT(*) AS n FROM accounts').get().n;
    const removed = verify
      .prepare('SELECT COUNT(*) AS n FROM accounts WHERE removedAt IS NOT NULL')
      .get().n;
    if (total !== 7 || removed !== 1) throw new Error('账号添加或移除结果未持久保存');
    const chats = verify
      .prepare('SELECT source,taskId,coalesce(archived,0) archived,pinned FROM conversations')
      .all();
    const turns = verify
      .prepare(
        "SELECT count(*) n FROM events WHERE kind='message' AND text='fixture assistant answer'",
      )
      .get().n;
    if (
      chats.length !== 2 ||
      chats.some((c) => !c.taskId || c.archived) ||
      !chats.some((c) => c.source === 'local' && c.pinned) ||
      turns !== 2
    )
      throw new Error('原生窗口操作后的导入、续聊、置顶或恢复状态有误');
  } finally {
    verify.close();
  }
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    const done = new Promise((resolve) => child.once('exit', resolve));
    child.kill();
    await done;
  }
  await fs.rm(data, { recursive: true, force: true });
}
