// The Windows helper is generated from windows/x3-helper.cs; make sure the
// committed .cmd matches, has CRLF line endings, and is a valid batch/PS hybrid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildHelper } from '../scripts/build-helper.mjs';

const committed = readFileSync(new URL('../windows/x3-helper.cmd', import.meta.url), 'utf8');

test('x3-helper.cmd is up to date (run npm run build:helper)', () => {
  assert.equal(committed, buildHelper());
});

test('x3-helper.cmd uses CRLF only and is ASCII', () => {
  assert.ok(!/[^\r]\n/.test(committed), 'bare LF found');
  assert.ok(!/[^\x00-\x7f]/.test(committed), 'non-ASCII found');
});

test('batch part ends before the PowerShell comment closes', () => {
  const lines = committed.split('\r\n');
  assert.match(lines[0], /^<# :/);
  assert.ok(lines.indexOf('goto :EOF') < lines.indexOf('#>'));
});
