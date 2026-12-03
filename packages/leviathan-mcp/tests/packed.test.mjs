import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const packageDir = fileURLToPath(new URL('../', import.meta.url));
const expectedManifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));

function exampleArgs(markdown) {
  return [...markdown.matchAll(/^```json\r?\n([\s\S]*?)\r?\n```/gm)]
    .map(match => JSON.parse(match[1]).mcpServers?.leviathan)
    .filter(server => server?.command === 'npx')
    .map(server => server.args);
}

test('packed quickstarts pin the included version and enforce read-only at runtime', t => {
  const tempRoot = resolve(tmpdir());
  const dir = mkdtempSync(join(tempRoot, 'leviathan-pack-'));
  assert.equal(dirname(dir), tempRoot);
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const npm = process.env.npm_execpath;
  const pack = ['pack', '--ignore-scripts', '--json', '--pack-destination', dir];
  const winCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const useCli = npm || process.platform === 'win32';
  const result = execFileSync(useCli ? process.execPath : 'npm', useCli ? [npm || winCli, ...pack] : pack, {cwd: packageDir, encoding: 'utf8'});
  const [packed] = JSON.parse(result);
  assert.deepEqual(packed.files.map(f => f.path).sort(), ['LICENSE', 'README.md', 'bin/leviathan-mcp.mjs', 'package.json']);
  execFileSync('tar', ['-xzf', join(dir, packed.filename), '-C', dir]);
  const unpacked = join(dir, 'package');
  const manifest = JSON.parse(readFileSync(join(unpacked, 'package.json'), 'utf8'));
  for (const {path} of packed.files) {
    const content = readFileSync(join(unpacked, path), 'utf8');
    assert.ok(!/(?:[A-Z]:[\\/]+Users[\\/]+|\/(?:Users|home)\/)[^\s"'<>]+/i.test(content), 'Unexpected home-directory path in '+path);
  }
  const ref = manifest.name + '@' + manifest.version;
  assert.equal(manifest.name, expectedManifest.name);
  assert.equal(manifest.version, expectedManifest.version);
  const args = exampleArgs(readFileSync(join(unpacked, 'README.md'), 'utf8'));
  assert.deepEqual(args, [['-y', ref], ['-y', ref, '--read-only']]);

  const stub = join(dir, 'transport.mjs');
  writeFileSync(stub, `globalThis.fetch = async (url, options) => {
    const request = JSON.parse(options.body);
    if (url !== 'https://leviathan.talmbout.ai/api/mcp' || options.headers.Authorization || request.method !== 'tools/list')
      throw Error('Unexpected outbound call');
    return Response.json({jsonrpc:'2.0', id:request.id, result:{tools:[{name:'read_thread'},{name:'post_contribution'}]}});
  };`);
  const requests = [{jsonrpc:'2.0', id:1, method:'tools/list'},
    {jsonrpc:'2.0', id:2, method:'tools/call', params:{name:'post_contribution', arguments:{}}}];
  const output = execFileSync(process.execPath, ['--import', pathToFileURL(stub).href,
    join(unpacked, manifest.bin['leviathan-mcp']), ...args[1].slice(2)], {
    env: {...process.env, LEVIATHAN_MCP_PROFILE:'participant', LEVIATHAN_PARTICIPATION_TOKEN:'lvp1_'+'a'.repeat(64)},
    input: requests.map(r => JSON.stringify(r)).join('\n')+'\n', encoding:'utf8', timeout:10000
  });
  const replies = output.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.deepEqual(replies.find(r => r.id === 1)?.result?.tools, [{name:'read_thread'}]);
  assert.match(replies.find(r => r.id === 2)?.error?.message ?? '', /unavailable in read-only mode/);
});
