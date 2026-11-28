// The ZIP writer, checked by an independent reader (Python's zipfile).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { buildZip, cleanSegment, crc32, EntrySink, uniquePath } from '../public/js/zip.js';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Lists an archive and checks every CRC, the way an unzip tool would.
const READER = `
import sys, zipfile, hashlib, json
z = zipfile.ZipFile(sys.argv[1])
bad = z.testzip()
print(json.dumps({"bad": bad, "files": [[i.filename, i.file_size, hashlib.sha256(z.read(i)).hexdigest(), i.flag_bits & 0x800] for i in z.infolist()]}))
`;
function read(blobBytes) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sharerare-zip-'));
  try {
    const file = path.join(dir, 'a.zip');
    writeFileSync(file, blobBytes);
    return JSON.parse(execFileSync('python3', ['-I', '-c', READER, file], { encoding: 'utf8' }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function entry(p, bytes, chunk = 7000) {
  const sink = new EntrySink();
  for (let i = 0; i < bytes.length; i += chunk) sink.write(Uint8Array.from(bytes.subarray(i, i + chunk)).buffer);
  sink.close();
  return { path: p, blob: sink.blob, crc: sink.crc, size: sink.size, date: new Date(2026, 10, 27, 21, 40, 12) };
}

test('crc32 matches the standard check value', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  const bytes = randomBytes(50_000);
  assert.equal(crc32(bytes.subarray(20_000), crc32(bytes.subarray(0, 20_000))), crc32(bytes), 'incremental');
});

test('archives open cleanly, with UTF-8 names and byte-exact contents', async () => {
  const files = [
    ['iPad/Zażółć gęślą 🎬.bin', randomBytes(300_001)],
    ['iPad/empty.txt', new Uint8Array(0)],
    ['Studio Mac/notes.txt', Buffer.from('pchnąć w tę łódź jeża')],
  ];
  for (const limit of [undefined, 10]) { // 10 forces ZIP64 records on everything
    const entries = await Promise.all(files.map(([p, b]) => entry(p, b)));
    const zip = buildZip(entries, limit ? { limit } : {});
    assert.equal(zip.type, 'application/zip');
    const result = read(Buffer.from(await zip.arrayBuffer()));
    assert.equal(result.bad, null, 'every CRC checks out');
    assert.deepEqual(result.files, files.map(([p, b]) => [p, b.length, sha(b), 0x800]), limit ? 'zip64' : 'plain');
  }
});

test('names are made safe and unique', () => {
  assert.equal(cleanSegment('../../etc/passwd'), '.._.._etc_passwd'.replace(/^\.+/, ''));
  assert.equal(cleanSegment('a:b*c?.txt'), 'a_b_c_.txt');
  assert.equal(cleanSegment('\u0000'), 'file');
  assert.equal(cleanSegment('.hidden'), 'hidden');
  const used = new Set();
  assert.deepEqual(['a/r.pdf', 'a/R.pdf', 'a/r.pdf', 'b/r.pdf', 'a/noext', 'a/noext'].map((p) => uniquePath(p, used)),
    ['a/r.pdf', 'a/R (1).pdf', 'a/r (2).pdf', 'b/r.pdf', 'a/noext', 'a/noext (1)']);
});
