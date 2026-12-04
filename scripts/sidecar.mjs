import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const host = execFileSync('rustc', ['-vV'], { encoding: 'utf8' }).match(
  /^host: (.+)$/m,
)[1];
const target =
  process.argv[2] ||
  process.env.TAURI_ENV_TARGET_TRIPLE ||
  process.env.CARGO_BUILD_TARGET ||
  host;
const arch = { x86_64: 'amd64', aarch64: 'arm64', i686: '386' }[
  target.split('-')[0]
];
const os = target.includes('windows')
  ? 'windows'
  : target.includes('apple-darwin')
    ? 'darwin'
    : null;
if (!os || !arch) throw new Error('Unsupported target ' + target);
const dir = path.join(root, 'src-tauri', 'binaries');
mkdirSync(dir, { recursive: true });
const output = (name) =>
  path.join(dir, name + '-' + target + (os === 'windows' ? '.exe' : ''));
execFileSync(
  'go',
  [
    'build',
    '-buildvcs=false',
    '-trimpath',
    '-ldflags',
    '-s -w',
    '-o',
    output('multi-ai-core'),
    '.',
  ],
  {
    cwd: path.join(root, 'core'),
    stdio: 'inherit',
    env: { ...process.env, CGO_ENABLED: '0', GOOS: os, GOARCH: arch },
  },
);
if (os === 'darwin')
  execFileSync(
    'swiftc',
    [
      '-O',
      '-file-prefix-map',
      root + '=workspace',
      '-target',
      (arch === 'arm64' ? 'arm64' : 'x86_64') + '-apple-macosx12.0',
      'platform/macos/Keychain.swift',
      '-o',
      output('multi-ai-platform'),
    ],
    { cwd: root, stdio: 'inherit' },
  );
