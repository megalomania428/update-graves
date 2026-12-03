// JSON helpers of the Python converter. JavaScript has no integer type apart from
// number, so an integral float counts as an integer here, unlike in Python.
export const LONE_SURROGATE = /[\uD800-\uDFFF]/gu;
const REPLACEMENT_CHARACTER = "\uFFFD";
const SET_COOKIE = "set-cookie";
const COOKIE_HEADERS = ["error", "data", "responseHeaders"];

export const MISSING = Symbol("missing");

export type JsonPath = readonly (string | number)[];

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

// Strings in the order of Python, by UTF-16 units, which is the same for the ASCII keys
// of counters and records.
export function compareText(first: string, second: string): number {
  return first === second ? 0 : first < second ? -1 : 1;
}

function isIndex(key: string | number): key is number {
  return typeof key === "number" && Number.isInteger(key) && key >= 0;
}

export function whole(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) ? value : 0;
}

export function objectOf(value: unknown): Record<string, unknown> {
  return isObject(value) ? value : {};
}

export function withoutSurrogates(value: unknown): unknown {
  // A lone surrogate of a cut text in the database becomes a replacement character.
  if (typeof value === "string") return cleanText(value);
  if (isList(value)) return value.map((item) => withoutSurrogates(item));
  if (isObject(value)) {
    const entries = Object.entries(value).map(([key, item]): [string, unknown] => [
      cleanText(key),
      withoutSurrogates(item),
    ]);
    return Object.fromEntries(entries);
  }
  return value;
}

export function cleanText(text: string): string {
  return text.replace(LONE_SURROGATE, REPLACEMENT_CHARACTER);
}

export function loadObject(text: unknown): Record<string, unknown> {
  if (typeof text !== "string") return {};
  try {
    return objectOf(withoutSurrogates(JSON.parse(text)));
  } catch {
    return {};
  }
}

export function decodeText(raw: Uint8Array): string {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw);
}

export function getPath(root: unknown, path: JsonPath): unknown {
  // The value at a path of object keys and list indexes, or MISSING.
  let current = root;
  for (const key of path) {
    if (typeof key === "string" && isObject(current) && Object.hasOwn(current, key)) {
      current = current[key];
    } else if (isIndex(key) && isList(current) && key < current.length) {
      current = current[key];
    } else {
      return MISSING;
    }
  }
  return current;
}

// A plain assignment of "__proto__" would set the prototype instead of a key.
function setKey(target: Record<string, unknown>, key: string, value: unknown): void {
  const property = { value, enumerable: true, writable: true, configurable: true };
  Object.defineProperty(target, key, property);
}

function childOf(container: unknown, key: string | number, fresh: unknown): unknown {
  if (isObject(container) && typeof key === "string") {
    if (!Object.hasOwn(container, key)) setKey(container, key, fresh);
    return container[key];
  }
  if (isList(container) && isIndex(key)) {
    while (container.length <= key) container.push(null);
    if (container[key] === null) container[key] = fresh;
    return container[key];
  }
  throw new TypeError(`cannot follow ${String(key)} in a JSON path`);
}

export function putPath(root: object, path: JsonPath, value: unknown): void {
  // Sets the value at a path, creating the missing objects and lists on the way.
  let current: unknown = root;
  for (const [index, key] of path.slice(0, -1).entries()) {
    current = childOf(current, key, typeof path[index + 1] === "number" ? [] : {});
  }
  const last = path.at(-1);
  if (isObject(current) && typeof last === "string") {
    setKey(current, last, value);
    return;
  }
  if (isList(current) && last !== undefined && isIndex(last)) {
    while (current.length <= last) current.push(null);
    current[last] = value;
    return;
  }
  throw new TypeError(`cannot set ${String(last)} in a JSON path`);
}

export function dropPath(root: unknown, path: JsonPath): void {
  const holder = getPath(root, path.slice(0, -1));
  const key = path.at(-1);
  if (isObject(holder) && typeof key === "string") Reflect.deleteProperty(holder, key);
}

export function sameJson(first: unknown, second: unknown): boolean {
  // Equal as JSON, and a string equals only a string.
  if (typeof first === "string" || typeof second === "string") return first === second;
  return canonicalJson(first) === canonicalJson(second);
}

function canonicalJson(value: unknown): string | undefined {
  return JSON.stringify(value, (_key: string, item: unknown): unknown => {
    if (!isObject(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => compareText(a, b)));
  });
}

export function withoutCookies(data: Record<string, unknown>): Record<string, unknown> {
  // The cookies an API error response set are not kept.
  const headers = getPath(data, COOKIE_HEADERS);
  if (!isObject(headers)) return data;
  const cookies = Object.keys(headers).filter((key) => key.toLowerCase() === SET_COOKIE);
  if (cookies.length === 0) return data;
  const cleaned = structuredClone(data);
  for (const key of cookies) dropPath(cleaned, [...COOKIE_HEADERS, key]);
  return cleaned;
}
