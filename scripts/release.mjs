import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = process.env.GITHUB_WORKSPACE || fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json'));
const version = config.version;
const repo = 'corn12138/Multi-AI';
const tag = 'v' + version;
const names = {
  'darwin-aarch64': `Multi-AI_${version}_macOS_arm64.app.tar.gz`,
  'windows-x86_64': `Multi-AI_${version}_Windows_x64-setup.exe`,
};
const dist = path.resolve('release', tag);
function checkVersion() {
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  assert.equal(JSON.parse(fs.readFileSync('package.json')).version, version);
  const cargo = fs.readFileSync('src-tauri/Cargo.toml', 'utf8');
  assert.equal(cargo.match(/^version = "([^"]+)"$/m)?.[1], version);
  if (process.env.GITHUB_REF_TYPE === 'tag') assert.equal(process.env.GITHUB_REF_NAME, tag);
  const log = fs.readFileSync('CHANGELOG.md', 'utf8').split(/^## /m).slice(1);
  const entry = log.find(s => s.split(/\r?\n/, 1)[0] === version);
  assert.ok(entry, 'Missing changelog for ' + tag);
  const notes = entry.slice(version.length).trim();
  assert.ok(notes);
  return notes;
}

function run(program, args, options = {}) {
  return execFileSync(program, args, { stdio: 'inherit', ...options });
}

// Check the uncompressed executables: source paths in Rust panic locations can survive stripping.
function checkPaths(file) {
  const bytes = fs.readFileSync(file);
  for (const p of [os.homedir(), process.cwd()]) {
    for (const needle of new Set([p, p.replaceAll('\\', '/'), p.replaceAll('/', '\\')])) {
      for (const enc of ['utf8', 'utf16le']) {
        assert.ok(!bytes.includes(Buffer.from(needle, enc)), 'Build path found in ' + path.basename(file));
      }
    }
  }
}

function build(target) {
  const platform = {
    'aarch64-apple-darwin': 'darwin-aarch64',
    'x86_64-pc-windows-msvc': 'windows-x86_64',
    'x86_64-pc-windows-gnu': 'windows-x86_64',
  }[target];
  assert.ok(platform, 'Unsupported release target');
  const mac = platform === 'darwin-aarch64';
  const env = { ...process.env, TAURI_ENV_TARGET_TRIPLE: target };
  const flags = [os.homedir(), process.cwd(), process.env.CARGO_HOME, process.env.RUSTUP_HOME]
    .filter(Boolean).map((p, i) => '--remap-path-prefix=' + p + '=' + ['home', 'workspace', 'cargo', 'rustup'][i]);
  env.CARGO_ENCODED_RUSTFLAGS = [env.CARGO_ENCODED_RUSTFLAGS, ...flags].filter(Boolean).join('\x1f');
  run(process.execPath, ['node_modules/@tauri-apps/cli/tauri.js', 'build', '--ci',
    '--target', target, '--bundles', mac ? 'app' : 'nsis', '--', '--locked'], { env });
  const release = path.resolve(env.CARGO_TARGET_DIR || 'src-tauri/target', target, 'release');
  fs.mkdirSync(dist, { recursive: true });
  const asset = path.join(dist, names[platform]);
  if (mac) {
    const bundle = path.join(release, 'bundle/macos');
    const app = path.join(bundle, 'Multi-AI.app');
    run('codesign', ['--verify', '--deep', '--strict', app]);
    for (const bin of ['multi-ai', 'multi-ai-core', 'multi-ai-platform']) {
      const file = path.join(app, 'Contents/MacOS', bin);
      run('lipo', [file, '-verify_arch', 'arm64']);
      checkPaths(file);
    }
    // Omit filesystem owner names, extended attributes and resource forks from public archives.
    run('tar', ['--format', 'ustar', '--uid', '0', '--gid', '0', '--uname', 'root', '--gname', 'wheel',
      '--no-xattrs', '--no-acls', '--no-fflags', '--no-mac-metadata',
      '-czf', asset, '-C', bundle, 'Multi-AI.app'], { env: { ...env, COPYFILE_DISABLE: '1' } });
  } else {
    checkPaths(path.join(release, 'multi-ai.exe'));
    checkPaths(path.resolve('src-tauri/binaries', 'multi-ai-core-' + target + '.exe'));
    const setup = path.join(release, 'bundle/nsis', `Multi-AI_${version}_x64-setup.exe`);
    checkPaths(setup);
    fs.copyFileSync(setup, asset);
  }
}

function manifest(notes) {
  const platforms = {};
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-ai-verify-'));
  try {
    const pub = Buffer.from(config.plugins.updater.pubkey, 'base64').toString('utf8');
    fs.writeFileSync(path.join(temp, 'public'), pub);
    for (const [platform, file] of Object.entries(names)) {
      const asset = path.join(dist, file);
      const signature = fs.readFileSync(asset + '.sig', 'utf8').trim();
      const decoded = Buffer.from(signature, 'base64').toString('utf8');
      fs.writeFileSync(path.join(temp, 'signature'), decoded);
      run('minisign', ['-V', '-q', '-m', asset, '-p', path.join(temp, 'public'), '-x', path.join(temp, 'signature')]);
      const trusted = decoded.split(/\r?\n/).find(s => s.startsWith('trusted comment:'));
      assert.ok(trusted?.split(/\s+/).includes('version:' + version), 'Incorrect signed version');
      platforms[platform] = { signature, url: `https://github.com/${repo}/releases/download/${tag}/${file}` };
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
  const feed = { version, notes, pub_date: new Date().toISOString(), platforms };
  fs.writeFileSync(path.join(dist, 'latest.json'), JSON.stringify(feed, null, 2) + '\n');
  const assets = Object.values(names).flatMap(name => [name, name + '.sig']).concat('latest.json');
  const sums = assets.map(name => createHash('sha256').update(fs.readFileSync(path.join(dist, name))).digest('hex') + '  ' + name);
  fs.writeFileSync(path.join(dist, 'SHA256SUMS'), sums.join('\n') + '\n');
}

function publish(notes) {
  const gh = (...args) => execFileSync('gh', args, { encoding: 'utf8' });
  const files = Object.values(names).flatMap(n => [n, n + '.sig']).concat('latest.json', 'SHA256SUMS');
  const releases = JSON.parse(gh('api', '--paginate', '--slurp', `repos/${repo}/releases?per_page=100`)).flat();
  const existing = releases.find(r => r.tag_name === tag);
  assert.ok(!existing || existing.draft, 'This version is already public');
  const latest = !releases.some(r => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name)
    && r.tag_name.localeCompare(tag, 'en', { numeric: true }) > 0);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multi-ai-release-'));
  try {
    const body = path.join(dir, 'notes.md');
    fs.writeFileSync(body, notes + '\n\nmacOS 解压后将 Multi-AI.app 移到「应用程序」。Windows 运行 x64 安装程序。macOS 包使用临时签名，Windows 安装包未做 Authenticode 签名。\n');
    if (!existing) gh('release', 'create', tag, '--repo', repo, '--verify-tag', '--draft', '--title', 'Multi-AI ' + tag, '--notes-file', body);
    gh('release', 'upload', tag, '--repo', repo, '--clobber', ...files.map(f => path.join(dist, f)));
    // Only switch the public feed after GitHub has received both signed packages and the complete manifest.
    const remote = JSON.parse(gh('release', 'view', tag, '--repo', repo, '--json', 'assets,isDraft'));
    assert.ok(remote.isDraft);
    assert.deepEqual(remote.assets.map(a => a.name).sort(), [...files].sort());
    for (const asset of remote.assets) {
      const hash = createHash('sha256').update(fs.readFileSync(path.join(dist, asset.name))).digest('hex');
      assert.equal(asset.digest, 'sha256:' + hash, 'Upload mismatch: ' + asset.name);
    }
    gh('release', 'edit', tag, '--repo', repo, '--draft=false', '--latest=' + latest, '--notes-file', body);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const notes = checkVersion();
switch (process.argv[2]) {
  case 'check': break;
  case 'notes': process.stdout.write(notes + '\n'); break;
  case 'build': build(process.argv[3]); break;
  case 'manifest': manifest(notes); break;
  case 'publish': publish(notes); break;
  default: throw new Error('Expected check, notes, build, manifest or publish');
}
