import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as pause } from 'node:timers/promises';

const source = "exports.parse = text => text.split('\\n');\n";
const test =
  "const { test } = require('node:test'); const assert = require('node:assert/strict'); test('empty rows', () => assert.deepEqual(require('./parser.cjs').parse('a\\n\\nb'), ['a', 'b']));\n";
const allowedCommands = new Set([
  'pwd',
  'ls',
  'ls -la',
  'cat parser.cjs',
  'cat empty.test.cjs',
  'node --test',
  'node --test empty.test.cjs',
  'git diff',
  'git status --short',
]);
function fixtureApproval(description, dir) {
  const [title, ...rest] = description.split('\n');
  if (allowedCommands.has(description.trim())) return true;
  try {
    const input = JSON.parse(rest.join('\n'));
    if (typeof input.CommandLine === 'string')
      return (
        allowedCommands.has(input.CommandLine.trim()) &&
        (!input.Cwd || path.resolve(input.Cwd) === dir)
      );
    const file =
      input.TargetFile || input.AbsolutePath || input.Path || input.file_path;
    return (
      typeof file === 'string' &&
      ['parser.cjs', 'empty.test.cjs'].some(
        (n) => path.resolve(dir, file) === path.join(dir, n),
      )
    );
  } catch {
    return allowedCommands.has(title) && rest.length === 0;
  }
}
async function awaitReview(client, taskId, dir) {
  const until = Date.now() + 240000;
  while (Date.now() < until) {
    const { tasks, approvals } = await client.call({ type: 'state' });
    for (const p of approvals.filter((p) => p.taskId === taskId))
      await client.call({
        type: 'approval',
        id: p.id,
        allow: fixtureApproval(p.description, dir),
      });
    const task = tasks.find((t) => t.id === taskId);
    if (task.state === 'review') return;
    if (task.state !== 'running')
      throw new Error(task.state + ' · ' + task.reason);
    await pause(350);
  }
  await client.call({ type: 'task.pause', taskId });
  throw new Error('真实执行超时');
}
export async function verifyLiveTasks(client, temp, ready, handoff) {
  assert(ready.length > 0, '没有已授权的后台执行账号');
  if (handoff)
    assert(
      ready.length === 2 && ready[0].provider !== ready[1].provider,
      '交接验收需要两个不同服务的就绪账号',
    );
  for (const route of handoff ? [ready] : ready.map((a) => [a])) {
    const dir = await fs.mkdtemp(path.join(temp, 'project-'));
    await fs.writeFile(path.join(dir, 'parser.cjs'), source);
    if (!handoff) await fs.writeFile(path.join(dir, 'empty.test.cjs'), test);
    const git = (args) => {
      const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
    };
    git(['init', '-q']);
    git(['add', '.']);
    git([
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=test@example.invalid',
      'commit',
      '-qm',
      'fixture',
    ]);
    const projectId = await client.call({ type: 'project.open', path: dir });
    await client.call({
      type: 'project.route',
      projectId,
      route: route.map((a) => a.id),
    });
    const goal =
      '修复 parser.cjs，忽略空行并保留非空行。保留回归测试，运行 node --test empty.test.cjs。';
    const taskId = await client.call({
      type: 'task.create',
      projectId,
      title: '空行解析回归',
      goal: handoff
        ? "只添加 empty.test.cjs，使用 node:test 断言 parse('a\\n\\nb') 返回 ['a','b']。运行测试，保留失败现场交给下一位开发者。"
        : goal,
      acceptance: handoff
        ? '首轮需留下可独立复现的失败测试。'
        : 'node --test empty.test.cjs 通过',
    });
    await client.call({ type: 'task.start', taskId });
    await awaitReview(client, taskId, dir);
    const evaluate = () =>
      spawnSync(process.execPath, ['--test', 'empty.test.cjs'], {
        cwd: dir,
        encoding: 'utf8',
      });
    if (handoff) {
      await fs.access(path.join(dir, 'empty.test.cjs'));
      const failure = evaluate();
      assert.notEqual(failure.status, 0, '首轮未留下可复现失败');
      await client.call({
        type: 'task.note',
        taskId,
        text:
          '独立核验 node --test empty.test.cjs\n' + failure.stdout.slice(-1400),
      });
      // This receipt exists only in the disposable verification database.
      const db = new DatabaseSync(path.join(temp, 'workbench.sqlite'));
      try {
        db.prepare(
          'INSERT OR REPLACE INTO cooldowns(taskId,provider,accountId,untilTime,blockedAt) VALUES(?,?,?,?,?)',
        ).run(
          taskId,
          route[0].provider,
          route[0].id,
          Date.now() + 480000,
          Date.now(),
        );
      } finally {
        db.close();
      }
      await client.call({
        type: 'task.revise',
        taskId,
        text: '验收注入首个账号的额度冷却。' + goal,
      });
      await awaitReview(client, taskId, dir);
    }
    const result = evaluate();
    assert.equal(result.status, 0, '独立回归测试未通过');
    assert.notEqual(
      await fs.readFile(path.join(dir, 'parser.cjs'), 'utf8'),
      source,
    );
    const { runs } = await client.call({ type: 'task.detail', taskId });
    assert.deepEqual(
      runs.map((r) => r.accountId),
      route.map((a) => a.id),
      '运行账号与预定验收路由不符',
    );
    await client.call({ type: 'task.accept', taskId });
    console.log(
      route.map((r) => r.provider).join(' → '),
      '已通过真实执行与独立回归',
      handoff ? '（测试注入额度冷却）' : '',
    );
  }
}
