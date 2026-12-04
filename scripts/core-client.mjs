import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
export const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
export const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(
  /^host: (.+)$/m,
)[1];
export const coreBinary = path.join(
  root,
  'src-tauri',
  'binaries',
  'multi-ai-core-' + host + (process.platform === 'win32' ? '.exe' : ''),
);
export function coreClient(data, binary = coreBinary, stderr = 'inherit') {
  const proc = spawn(binary, ['--request-only'], {
    env: { ...process.env, MULTI_AI_DATA: data },
    stdio: ['pipe', 'pipe', stderr],
  });
  let seq = 0;
  const waiting = new Map();
  const rejectAll = (error) => {
    for (const q of waiting.values()) q.reject(error);
    waiting.clear();
  };
  const closed = new Promise((resolve) => {
    proc.once('close', (code) => {
      rejectAll(new Error('Core exited ' + code));
      resolve(code);
    });
  });
  proc.on('error', rejectAll);
  createInterface({ input: proc.stdout }).on('line', (line) => {
    const msg = JSON.parse(line),
      q = waiting.get(msg.id);
    if (!q) return;
    waiting.delete(msg.id);
    if (msg.error) q.reject(new Error(msg.error));
    else q.resolve(msg.result);
  });
  return {
    call(action) {
      const id = ++seq;
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        proc.stdin.write(JSON.stringify({ id, action }) + '\n', (error) => {
          if (error) {
            waiting.delete(id);
            reject(error);
          }
        });
      });
    },
    async close() {
      proc.stdin.end();
      return closed;
    },
  };
}
