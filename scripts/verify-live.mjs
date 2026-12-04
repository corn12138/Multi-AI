import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync, backup } from 'node:sqlite';
import { coreClient } from './core-client.mjs';
const native =
  process.env.MULTI_AI_DATA ||
  path.join(
    process.platform === 'win32'
      ? process.env.APPDATA
      : path.join(os.homedir(), 'Library/Application Support'),
    'Multi-AI',
  );
const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'multi-ai-verify-'));
class UsageError extends Error {}
let client;
let stage = '打开本机数据';
try {
  const current = new DatabaseSync(path.join(native, 'workbench.sqlite'), {
    readOnly: true,
  });
  try {
    await backup(current, path.join(temp, 'workbench.sqlite'));
  } finally {
    current.close();
  }
  for (const name of ['profiles', 'bin']) {
    const source = path.join(native, name);
    if (await fs.stat(source).catch(() => null))
      await fs.symlink(
        source,
        path.join(temp, name),
        process.platform === 'win32' ? 'junction' : 'dir',
      );
  }
  client = coreClient(temp, undefined, 'ignore');
  const { accounts } = await client.call({ type: 'state' });
  const input = process.argv.slice(2);
  const names = input.filter((arg) => !arg.startsWith('--'));
  const flags = input.filter((arg) => arg.startsWith('--'));
  if (flags.some((f) => !['--run', '--handoff'].includes(f)))
    throw new UsageError('无法识别的核验参数');
  if (flags.includes('--handoff') && names.length !== 2)
    throw new UsageError('请明确选择两个用于交接验收的账号');
  if (names.some((id) => !accounts.some((a) => a.id === id)))
    throw new UsageError('请传入要核验的账号 ID');
  stage = '核验账号连接';
  const rows = await Promise.all(
    (names.length ? names : accounts.map((a) => a.id)).map(async (id) => {
      const a = await client.call({ type: 'account.refresh', accountId: id });
      return {
        id,
        provider: a.provider,
        state: a.state,
        scope: a.localProfile && !a.profile ? 'native' : 'isolated',
        stale: a.quotaStale,
        windows: a.buckets.length,
      };
    }),
  );
  console.log(
    JSON.stringify(
      rows.map(({ provider, state, scope, stale, windows }, index) => ({
        connection: index + 1,
        provider,
        state,
        scope,
        stale,
        windows,
      })),
      null,
      2,
    ),
  );
  if (flags.length) {
    stage = '核验任务执行';
    const { verifyLiveTasks } = await import('./verify-live-tasks.mjs');
    await verifyLiveTasks(
      client,
      temp,
      rows.filter((r) => r.state === 'ready'),
      flags.includes('--handoff'),
    );
  }
} catch (error) {
  console.error(
    error instanceof UsageError ? error.message : stage + '未完成，请在本机工作台查看连接状态。',
  );
  process.exitCode = 1;
} finally {
  if (client) await client.close();
  await fs.rm(temp, { recursive: true, force: true });
}
