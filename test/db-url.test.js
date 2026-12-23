import test from 'node:test';
import assert from 'node:assert/strict';
import { findDatabaseUrl } from '../api/_lib/db-url.js';

test('database url: plain name wins, STORAGE_ prefix is accepted, null when missing', () => {
  assert.equal(findDatabaseUrl({ DATABASE_URL: 'a', STORAGE_DATABASE_URL: 'b' }), 'a');
  assert.equal(findDatabaseUrl({ STORAGE_DATABASE_URL: 'b' }), 'b');
  assert.equal(findDatabaseUrl({ DATABASE_URL: '' }), null);
});
