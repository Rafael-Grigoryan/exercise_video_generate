import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectContainer, trackHandlers } from '../api/_lib/media.js';

// Minimal ISO-BMFF builder: box(type, ...payloads)
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(8 + body.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, body]);
};
const hdlr = (handler) => box('hdlr', Buffer.alloc(8), Buffer.from(handler, 'latin1'), Buffer.alloc(13));
const trak = (handler) => box('trak', box('tkhd', Buffer.alloc(20)), box('mdia', box('mdhd', Buffer.alloc(24)), hdlr(handler)));
const ftyp = (brand) => box('ftyp', Buffer.from(brand, 'latin1'), Buffer.alloc(4));
const mp4 = (...handlers) => Buffer.concat([ftyp('isom'), box('moov', box('mvhd', Buffer.alloc(100)), ...handlers.map(trak)), box('mdat', Buffer.alloc(16))]);

test('container detection', () => {
  assert.equal(detectContainer(mp4('vide')), 'mp4');
  assert.equal(detectContainer(Buffer.concat([ftyp('qt  '), box('moov')])), 'mov');
  assert.equal(detectContainer(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])), 'webm');
  assert.equal(detectContainer(Buffer.from('hello world!!')), 'unknown');
});

test('audio track detection', () => {
  assert.deepEqual(trackHandlers(mp4('vide')), ['vide']);
  assert.deepEqual(trackHandlers(mp4('vide', 'soun')), ['vide', 'soun']);
  assert.equal(trackHandlers(Buffer.concat([ftyp('isom'), box('mdat', Buffer.alloc(4))])), null); // no moov
  assert.equal(trackHandlers(Buffer.from('garbage-bytes')), null);
});
