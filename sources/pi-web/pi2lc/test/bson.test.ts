import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bsonSize } from '../src/bson.ts'
void test('a document takes the bytes that BSON gives it', () => {
  assert.equal(bsonSize({}), 5)
  assert.equal(bsonSize({ a: 'x' }), 14)
  assert.equal(bsonSize({ s: 'a\r\n"\u0001é😀' }), 24)
  assert.equal(bsonSize({ é: 'x' }), 15)
  assert.equal(bsonSize({ a: undefined, b: 'x' }), 14)
  assert.equal(bsonSize({
    n: 1,
    d: 1.5,
    b: true,
    z: null,
    big: 2147483648,
    list: ['a', 2],
    inner: { k: 'v' }
  }), 91)
})
void test('the escapes of JSON do not count', () => {
  const text = '\r\n'.repeat(1000)
  assert.equal(bsonSize({ s: text }), 2013)
  assert.ok(Buffer.byteLength(JSON.stringify({ s: text })) > 4000)
})
