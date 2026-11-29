const INT32_MIN = -2147483648
const INT32_MAX = 2147483647
function valueSize (value: unknown): number {
  if (typeof value === 'string') {
    return 4 + Buffer.byteLength(value) + 1
  }
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= INT32_MIN && value <= INT32_MAX ? 4 : 8
  }
  if (typeof value === 'boolean') {
    return 1
  }
  return typeof value === 'object' && value !== null ? bsonSize(value) : 0
}
// The size of a BSON document of plain JSON values, counted like calculateObjectSize of
// the bson package: a string takes its UTF-8 bytes, and JSON escapes do not count.
export function bsonSize (value: object): number {
  const items: Array<[string, unknown]> = Array.isArray(value)
    ? value.map((item, index) => [String(index), item])
    : Object.entries(value)
  let size = 4 + 1
  for (const [key, item] of items) {
    if (item !== undefined) {
      size += 1 + Buffer.byteLength(key) + 1 + valueSize(item)
    }
  }
  return size
}
