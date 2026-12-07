import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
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
const waitingProject = path.join(data, 'Waiting Project');
const profile = path.join(data, 'codex');
const fixtureBin = path.join(data, 'codex-fixture');
let child;
try {
  await fs.mkdir(project);
  await fs.mkdir(waitingProject);
  await fs.mkdir(path.join(data, 'bin'));
  await fs.mkdir(path.join(profile, 'sessions'), { recursive: true });
  await fs.writeFile(
    path.join(profile, 'fixture-account.json'),
    JSON.stringify({
      outcome: 'quota',
      updatedLimits: {
        rateLimits: { primary: { usedPercent: 100, resetsAt: Math.floor(Date.now() / 1000) + 3600 } },
      },
    }),
  );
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
    await cli.call({ type: 'project.route', projectId, route: ['codex-a', 'gemini-b'] });
    const waitingId = await cli.call({ type: 'project.open', path: waitingProject });
    await cli.call({ type: 'project.route', projectId: waitingId, route: ['codex-a'] });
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
    db.prepare("UPDATE accounts SET executable=?,profile=? WHERE id='gemini-b'").run(
      fixtureBin,
      path.join(data, 'gemini-b'),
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
      .prepare(`SELECT c.source,c.taskId,coalesce(c.archived,0) archived,c.pinned,p.name project
        FROM conversations c JOIN projects p ON p.id=c.projectId`)
      .all();
    if (
      chats.length !== 3 ||
      chats.some((c) => !c.taskId || c.archived) ||
      !chats.some((c) => c.source === 'local' && c.pinned)
    )
      throw new Error('原生窗口操作后的导入、续聊、置顶或恢复状态有误');
    for (const chat of chats) {
      const requests = verify
        .prepare("SELECT count(*) n FROM events WHERE taskId=? AND kind='request'")
        .get(chat.taskId);
      assert.equal(requests.n, 1, '交接后用户消息数量有误');
      const runs = verify
        .prepare('SELECT accountId,outcome FROM runs WHERE taskId=? ORDER BY rowid')
        .all(chat.taskId);
      if (chat.project === 'Waiting Project') {
        assert.equal(runs.length, 0, '全部冷却时意外启动了执行器');
        const task = verify.prepare('SELECT state,wake FROM tasks WHERE id=?').get(chat.taskId);
        if (task.state !== 'waiting' || task.wake <= Date.now()) throw new Error('冷却任务未按官方重置时间等待');
        continue;
      }
      const expected = chat.source === 'local' ? ['gemini-b/success'] : ['codex-a/quota', 'gemini-b/success'];
      assert.deepEqual(runs.map((r) => r.accountId + '/' + r.outcome), expected, '接手运行记录有误');
      const answer = verify
        .prepare(`SELECT r.accountId FROM events e JOIN runs r ON r.id=e.runId
          WHERE e.taskId=? AND e.kind='message' AND e.text='fixed'`)
        .all(chat.taskId);
      assert.deepEqual(answer.map((r) => r.accountId), ['gemini-b'], '回复账号与接手记录不一致');
    }
    console.log('运行记录已核对，中途交接 A → B、发送前直接选 B、全部冷却等待，各保留一条用户消息。');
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
