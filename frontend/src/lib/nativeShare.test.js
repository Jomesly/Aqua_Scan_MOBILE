import assert from 'node:assert/strict';
import test from 'node:test';
import { Directory } from '@capacitor/filesystem';
import { createNativeSharer, sanitizeExportFilename } from './nativeShare.js';

test('export filenames drop paths and traversal dots, replace special characters, and gain a MIME extension', () => {
  assert.equal(sanitizeExportFilename('../private\\..\\...fish report?#', 'text/csv; charset=utf-8'), 'fish_report__.csv');
  assert.equal(sanitizeExportFilename('fish..report.pdf', 'application/pdf'), 'fish.report.pdf');
});

test('native sharing saves the export in cache and shares its resolved URI', async (t) => {
  const path = 'exports/123_fish_report.csv';
  const uri = 'file:///cache/exports/123_fish_report.csv';
  const writeFile = t.mock.fn(async () => {});
  const getUri = t.mock.fn(async () => ({ uri }));
  const share = t.mock.fn(async () => {});
  const sharer = createNativeSharer({ filesystem: { writeFile, getUri }, share: { share }, now: () => 123 });
  const blob = new Blob(['fish,42\n'], { type: 'text/csv' });

  assert.deepEqual(await sharer.shareBlob({ blob, filename: 'fish report', title: 'Fish report' }), { path, uri });
  assert.deepEqual(writeFile.mock.calls.map((call) => call.arguments), [[{
    path, directory: Directory.Cache, data: 'ZmlzaCw0Mgo=', recursive: true,
  }]]);
  assert.deepEqual(getUri.mock.calls.map((call) => call.arguments), [[{ path, directory: Directory.Cache }]]);
  assert.deepEqual(share.mock.calls.map((call) => call.arguments), [[{
    title: 'Fish report', url: uri, dialogTitle: 'Fish report',
  }]]);
});

test('native sharing rejects an invalid export before writing to cache', async (t) => {
  const writeFile = t.mock.fn();
  const sharer = createNativeSharer({ filesystem: { writeFile } });

  await assert.rejects(sharer.shareBlob({ blob: 'not a blob', filename: 'fish.csv' }), {
    name: 'TypeError', message: 'A valid Blob is required to share.',
  });
  assert.equal(writeFile.mock.callCount(), 0);
});
