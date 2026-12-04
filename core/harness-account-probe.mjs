import { createHash } from 'node:crypto';

export const inject = ['deepseekAccount'];

async function observe(account) {
  const client = {
    version: '0.1.0',
    locale: 'zh-CN',
    timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
  };
  const who = await account.getProfile(client);
  if (who === null) return { state: 'signed-out' };
  if (who.status !== 'ready' || !who.value?.id) return { state: 'unavailable' };
  const balance = await account.getBalance(client);
  // The user can switch identities in Desktop while this process is waiting for the wallet.
  const confirmed = await account.getProfile(client);
  if (confirmed?.status !== 'ready' || confirmed.value.id !== who.value.id)
    return { state: 'unavailable' };
  const projectWallets = (rows) =>
    (Array.isArray(rows) ? rows : []).flatMap((w) =>
      ['CNY', 'USD'].includes(w?.currency) &&
      typeof w.balance === 'string' &&
      w.balance.trim() &&
      Number.isFinite(Number(w.balance))
        ? [{ currency: w.currency, balance: w.balance }]
        : [],
    );
  return {
    state: 'signed-in',
    subject: createHash('sha256').update(String(who.value.id)).digest('hex'),
    label: String(who.value.contact || who.value.name || 'DeepSeek 账号').slice(0, 100),
    wallets: balance?.status === 'ready' ? projectWallets(balance.value) : [],
    bonus: balance?.status === 'ready' ? projectWallets(balance.bonusWallets) : [],
  };
}

export function apply(ctx) {
  void observe(ctx.deepseekAccount)
    .catch(() => ({ state: 'unavailable' }))
    .then((params) => {
      process.stdout.write(
        JSON.stringify({ jsonrpc: '2.0', method: 'multi-ai/account', params }) + '\n',
      );
    });
}
