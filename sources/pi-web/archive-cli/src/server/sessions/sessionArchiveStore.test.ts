import { constants } from "node:fs";
import * as fsPromises from "node:fs/promises";
import { access, appendFile, mkdtemp, mkdir, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSessionArchiveRootDir, SessionArchiveStore, type ArchiveSessionInput } from "./sessionArchiveStore.js";

// Route node:fs/promises through a plain copy of the real module: Node's
// builtin namespaces are frozen, so vi.spyOn cannot redefine their exports
// directly. Tests force the copy fallback by failing `link` with EXDEV.
vi.mock("node:fs/promises", async (importOriginal) => ({ ...(await importOriginal<typeof fsPromises>()) }));

const tempRoots: string[] = [];
// UUIDv7 of 2026-10-22T14:05:31.123Z; pi names the file a few milliseconds later.
const SESSION_ID = "01a163ee-6873-7c4d-8e5f-0a1b2c3d4e5f";
const SESSION_CREATED = "2026-10-22T14:05:31.123Z";
const SESSION_FILE = `2026-10-22T14-05-31-125Z_${SESSION_ID}.jsonl`;
const PROJECT_CWD = "/workspace/demo";

describe("defaultSessionArchiveRootDir", () => {
  it("uses PI_WEB_DATA_DIR when configured", () => {
    expect(defaultSessionArchiveRootDir({ PI_WEB_DATA_DIR: "managed-state" }, "/tmp/pi-web")).toBe(resolve("/tmp/pi-web", "managed-state", "archived-projects"));
  });

  it("preserves the ~/.pi-web default when PI_WEB_DATA_DIR is unset", () => {
    expect(defaultSessionArchiveRootDir({}, "/tmp/pi-web")).toBe(join(homedir(), ".pi-web", "archived-projects"));
  });
});

describe("SessionArchiveStore", () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await Promise.all(tempRoots.splice(0).map((path) => rm(path, { recursive: true, force: true })));
  });

  it("stores sessions in project day directories with a monthly summary under PI_WEB_DATA_DIR", async () => {
    const root = await tempRoot("pi-web-archive-data-dir-");
    const dataDir = join(root, "managed-state");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    vi.stubEnv("PI_WEB_DATA_DIR", dataDir);

    const store = new SessionArchiveStore();
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath, name: "Demo" }));

    const monthDir = join(dataDir, "archived-projects", "workspace-demo--", "2026", "10");
    const archivePath = join(monthDir, "22", SESSION_FILE);
    expect(record).toMatchObject({
      sessionId: SESSION_ID,
      cwd: PROJECT_CWD,
      originalPath: sourcePath,
      archivePath,
      created: SESSION_CREATED,
      modified: record.archivedAt,
      messageCount: 2,
      firstMessage: "",
      name: "Demo",
    });
    expect(await exists(sourcePath)).toBe(false);
    await expect(readFile(archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    expect(JSON.parse(await readFile(join(monthDir, "summary.json"), "utf8"))).toEqual({
      version: 1,
      sessions: [{ sessionId: SESSION_ID, cwd: PROJECT_CWD, archivedAt: record.archivedAt, originalPath: sourcePath, messageCount: 2, name: "Demo" }],
    });
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
    await expect(store.get(SESSION_ID, `${PROJECT_CWD}/`)).resolves.toEqual({ sessionId: SESSION_ID, cwd: PROJECT_CWD, archivePath });
    await expect(store.get(SESSION_ID, "/workspace/other")).resolves.toBeUndefined();
    await writeSession(join(dataDir, "archived-projects", "workspace-broken--", "2026", "10", "22", SESSION_FILE), "not a session header\n");
    await expect(store.get(SESSION_ID, "/workspace/broken")).resolves.toBeUndefined();
  });

  it("moves archived session files back on restore and removes empty archive directories", async () => {
    const root = await tempRoot("pi-web-archive-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));

    await expect(store.isArchived(SESSION_ID, PROJECT_CWD)).resolves.toBe(true);
    await store.restore(SESSION_ID, PROJECT_CWD);

    expect(await readFile(sourcePath, "utf8")).toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    expect(record.archivePath === undefined ? true : await exists(record.archivePath)).toBe(false);
    expect(await exists(join(root, "archived-projects", "workspace-demo--"))).toBe(false);
    await expect(store.list()).resolves.toEqual([]);
    await expect(store.isArchived(SESSION_ID, PROJECT_CWD)).resolves.toBe(false);
    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("not found");
  });

  it("keeps every session of a batch in place when a summary cannot be written", async () => {
    const root = await tempRoot("pi-web-archive-summary-failure-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const otherPath = await writeSession(join(root, "active", "2026-09-01_other.jsonl"), "other\n");
    const archiveRoot = join(root, "archived-projects");
    const monthDir = join(archiveRoot, "workspace-demo--", "2026", "10");
    const realRename = fsPromises.rename;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(to) === join(monthDir, "summary.json")) throw nodeError("EACCES");
      await realRename(from, to);
    });
    const store = new SessionArchiveStore(archiveRoot);
    await expect(store.archiveMany([
      sessionInput({ sessionId: "other", path: otherPath, created: "2026-09-01T00:00:00.000Z" }),
      sessionInput({ sessionId: SESSION_ID, path: sourcePath }),
    ])).rejects.toThrow("EACCES");

    vi.restoreAllMocks();

    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(readFile(otherPath, "utf8")).resolves.toBe("other\n");
    expect(await exists(join(monthDir, "22", SESSION_FILE))).toBe(false);
    expect(await exists(join(archiveRoot, "workspace-demo--", "2026", "09"))).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
    await expect(store.isArchived(SESSION_ID, PROJECT_CWD)).resolves.toBe(false);
  });

  it("keeps every session of a batch in place when a source cannot be removed", async () => {
    const root = await tempRoot("pi-web-archive-unlink-failure-");
    const archivedPath = await writeSession(join(root, "active", "2026-01-01_b.jsonl"), "b\n");
    const writablePath = await writeSession(join(root, "active", "2026-01-01_a.jsonl"), "a\n");
    const lockedPath = await writeSession(join(root, "locked", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    // The batch shares the January summary with a session archived before it.
    const archived = await store.archive(sessionInput({ sessionId: "b", path: archivedPath, created: "2026-01-01T00:00:00.000Z" }));
    const realRename = fsPromises.rename;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(from) === lockedPath) throw nodeError("EACCES");
      await realRename(from, to);
    });
    await expect(store.archiveMany([
      sessionInput({ sessionId: "a", path: writablePath, created: "2026-01-01T00:00:00.000Z" }),
      sessionInput({ sessionId: SESSION_ID, path: lockedPath }),
    ])).rejects.toThrow("EACCES");

    vi.restoreAllMocks();

    await expect(readFile(writablePath, "utf8")).resolves.toBe("a\n");
    await expect(readFile(lockedPath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(readdir(join(root, "active"))).resolves.toEqual(["2026-01-01_a.jsonl"]);
    await expect(store.list()).resolves.toEqual([archived]);
    await expect(store.isArchived(SESSION_ID, PROJECT_CWD)).resolves.toBe(false);
    expect(await exists(join(root, "archived-projects", "workspace-demo--", "2026", "10"))).toBe(false);
  });

  it("reports an undo that fails too and keeps both copies of the session", async () => {
    const root = await tempRoot("pi-web-archive-undo-failure-");
    const archiveRoot = join(root, "archived-projects");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const realRename = fsPromises.rename;
    const realUnlink = fsPromises.unlink;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("summary.json")) throw nodeError("ENOSPC");
      await realRename(from, to);
    });
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      if (String(path).startsWith(archiveRoot)) throw nodeError("EIO");
      await realUnlink(path);
    });
    const store = new SessionArchiveStore(archiveRoot);

    await expect(store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }))).rejects.toThrow(/undoing the operation failed too, stop PI WEB and run pi-web-archive --repair$/);

    vi.restoreAllMocks();
    const archivePath = join(archiveRoot, "workspace-demo--", "2026", "10", "22", SESSION_FILE);
    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(readFile(archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("keeps a session archived when its archive file cannot be removed on restore", async () => {
    const root = await tempRoot("pi-web-archive-restore-failure-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    const archivePath = record.archivePath;
    const realRename = fsPromises.rename;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(from) === archivePath) throw nodeError("EACCES");
      await realRename(from, to);
    });
    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("EACCES");

    vi.restoreAllMocks();

    expect(await exists(sourcePath)).toBe(false);
    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
    await expect(store.isArchived(SESSION_ID, PROJECT_CWD)).resolves.toBe(true);
  });

  it("never overwrites a session file on archive or restore", async () => {
    const root = await tempRoot("pi-web-archive-overwrite-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));

    await writeSession(sourcePath, "newer contents\n");
    await expect(store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }))).rejects.toThrow();
    expect(await readFile(sourcePath, "utf8")).toBe("newer contents\n");
    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("a session already exists");
    expect(await readFile(sourcePath, "utf8")).toBe("newer contents\n");
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: SESSION_ID }]);
  });

  it("archives and permanently deletes sessions in batches", async () => {
    const root = await tempRoot("pi-web-archive-batch-");
    const sourceA = await writeSession(join(root, "active", "2026-01-01_a.jsonl"), "a\n");
    const sourceB = await writeSession(join(root, "active", "2026-01-01_b.jsonl"), "b\n");
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    const records = await store.archiveMany([
      sessionInput({ sessionId: "a", path: sourceA, created: "2026-01-01T00:00:00.000Z" }),
      sessionInput({ sessionId: "b", path: sourceB, created: "2026-01-01T00:00:00.000Z" }),
    ]);

    expect(records.map((record) => record.sessionId)).toEqual(["a", "b"]);
    expect(await exists(sourceA)).toBe(false);
    expect(await exists(sourceB)).toBe(false);
    await expect(store.list()).resolves.toMatchObject([{ sessionId: "a" }, { sessionId: "b" }]);

    const deleted = await store.deleteArchivedMany([
      { sessionId: "a", cwd: PROJECT_CWD },
      { sessionId: "b", cwd: PROJECT_CWD },
      { sessionId: "missing", cwd: PROJECT_CWD },
    ]);
    expect(deleted.deletedSessionIds).toEqual(["a", "b"]);
    expect(deleted.failures).toHaveLength(1);
    expect(deleted.failures[0]).toMatchObject({ sessionId: "missing" });
    expect(deleted.failures[0]?.error).toContain("--repair");
    for (const record of records) {
      expect(record.archivePath === undefined ? true : await exists(record.archivePath)).toBe(false);
    }
    await expect(store.list()).resolves.toEqual([]);
    expect(await exists(join(root, "archived-projects", "workspace-demo--"))).toBe(false);
  });

  it("deletes the sessions of a batch whose files can be removed and reports the others", async () => {
    const root = await tempRoot("pi-web-archive-delete-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const ids = ["a", "b", "c"];
    for (const id of ids) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b, c] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined || c?.archivePath === undefined) throw new Error("Expected archive paths");
    const realUnlink = fsPromises.unlink;
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      if (String(path).endsWith("_b.jsonl")) throw nodeError("EBUSY");
      await realUnlink(path);
    });

    const result = await store.deleteArchivedMany(ids.map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result.deletedSessionIds).toEqual(["a", "c"]);
    expect(result.failures).toEqual([{ sessionId: "b", error: "EBUSY" }]);
    expect(await exists(a.archivePath)).toBe(false);
    expect(await exists(c.archivePath)).toBe(false);
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([b]);
    const summary: unknown = JSON.parse(await readFile(join(dirname(dirname(b.archivePath)), "summary.json"), "utf8"));
    expect(summary).toMatchObject({ sessions: [{ sessionId: "b" }] });
    await expect(store.deleteArchived("b", PROJECT_CWD)).resolves.toBeUndefined();
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("removes the entries of deleted sessions from their summary before their files go", async () => {
    const root = await tempRoot("pi-web-archive-delete-order-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b", "c"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined) throw new Error("Expected archive paths");
    const summaryPath = join(dirname(dirname(a.archivePath)), "summary.json");
    const realUnlink = fsPromises.unlink;
    const summaryIdsAtUnlink: Record<string, string[]> = {};
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      const name = String(path);
      if (name.endsWith("_a.jsonl") || name.endsWith("_b.jsonl")) {
        const summaryText = await readFile(summaryPath, "utf8");
        summaryIdsAtUnlink[name.endsWith("_a.jsonl") ? "a" : "b"] = [...summaryText.matchAll(/"sessionId": "(\w+)"/g)].map((match) => match[1] ?? "");
      }
      if (name.endsWith("_b.jsonl")) throw nodeError("EBUSY");
      await realUnlink(path);
    });

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(summaryIdsAtUnlink).toEqual({ a: ["c"], b: ["c"] });
    expect(result).toEqual({ deletedSessionIds: ["a"], failures: [{ sessionId: "b", error: "EBUSY" }] });
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: "b" }, { sessionId: "c" }]);
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
  });

  it("keeps the sessions of a summary that cannot be written and deletes the other summaries", async () => {
    const root = await tempRoot("pi-web-archive-delete-summary-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const created = { a: "2026-01-01T00:00:00.000Z", b: "2026-02-01T00:00:00.000Z", c: "2026-02-02T00:00:00.000Z", d: "2026-02-03T00:00:00.000Z" };
    for (const [id, time] of Object.entries(created)) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: time }));
    }
    const records = await store.list(PROJECT_CWD);
    const [a, b, c] = ["a", "b", "c"].map((id) => records.find((record) => record.sessionId === id));
    if (a?.archivePath === undefined || b?.archivePath === undefined || c?.archivePath === undefined) throw new Error("Expected archive paths");
    const realRename = fsPromises.rename;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(from).endsWith(".tmp") && String(to).includes(join("2026", "02"))) throw nodeError("ENOSPC");
      await realRename(from, to);
    });

    const result = await store.deleteArchivedMany(["a", "b", "c"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result.deletedSessionIds).toEqual(["a"]);
    expect(result.failures).toEqual([{ sessionId: "b", error: "ENOSPC" }, { sessionId: "c", error: "ENOSPC" }]);
    expect(await exists(a.archivePath)).toBe(false);
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(readFile(c.archivePath, "utf8")).resolves.toBe("c\n");
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: "b" }, { sessionId: "c" }, { sessionId: "d" }]);
  });

  it("leaves a file without an entry when its entry cannot be put back after a failed removal", async () => {
    const root = await tempRoot("pi-web-archive-delete-undo-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const records = await store.list(PROJECT_CWD);
    const b = records.find((record) => record.sessionId === "b");
    if (b?.archivePath === undefined) throw new Error("Expected archive path");
    const realUnlink = fsPromises.unlink;
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      if (String(path).endsWith("_b.jsonl")) throw nodeError("EBUSY");
      await realUnlink(path);
    });
    vi.spyOn(fsPromises, "rename").mockImplementation(() => Promise.reject(nodeError("ENOSPC")));

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toMatchObject({ deletedSessionIds: ["a"], failures: [{ sessionId: "b" }] });
    expect(result.failures[0]?.error).toMatch(/^EBUSY; .*--repair$/);
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("deletes the files of sessions whose entries left a summary that then failed to flush", async () => {
    const root = await tempRoot("pi-web-archive-delete-flush-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b", "c"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b, c] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined || c === undefined) throw new Error("Expected archive paths");
    const monthDir = dirname(dirname(a.archivePath));
    const realRename = fsPromises.rename;
    const realOpen = fsPromises.open;
    let replaced = false;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (String(to).endsWith("summary.json")) replaced = true;
    });
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      if (replaced && String(path) === monthDir) throw nodeError("EIO");
      return realOpen(path, flags, mode);
    });

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toEqual({ deletedSessionIds: ["a", "b"], failures: [] });
    expect(await exists(a.archivePath)).toBe(false);
    expect(await exists(b.archivePath)).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: "c" }]);
  });

  it("deletes the files of sessions whose summary was removed before a later failure", async () => {
    const root = await tempRoot("pi-web-archive-delete-last-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined) throw new Error("Expected archive paths");
    const realUnlink = fsPromises.unlink;
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      await realUnlink(path);
      if (String(path).endsWith("summary.json")) throw nodeError("EIO");
    });

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toEqual({ deletedSessionIds: ["a", "b"], failures: [] });
    expect(await exists(a.archivePath)).toBe(false);
    expect(await exists(b.archivePath)).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("keeps the files and entries of sessions when the summary replacement fails", async () => {
    const root = await tempRoot("pi-web-archive-delete-replace-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined) throw new Error("Expected archive paths");
    vi.spyOn(fsPromises, "rename").mockImplementation(() => Promise.reject(nodeError("ENOSPC")));

    const result = await store.deleteArchivedMany(["a"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toEqual({ deletedSessionIds: [], failures: [{ sessionId: "a", error: "ENOSPC" }] });
    await expect(readFile(a.archivePath, "utf8")).resolves.toBe("a\n");
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([a, b]);
  });

  it("keeps a file and its entry when the entry put back after a failed removal fails to flush", async () => {
    const root = await tempRoot("pi-web-archive-delete-undo-flush-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined) throw new Error("Expected archive paths");
    const monthDir = dirname(dirname(a.archivePath));
    const realUnlink = fsPromises.unlink;
    const realRename = fsPromises.rename;
    const realOpen = fsPromises.open;
    let summaryRenames = 0;
    let failedFlushes = 0;
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      if (String(path).endsWith("_b.jsonl")) throw nodeError("EBUSY");
      await realUnlink(path);
    });
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (String(to).endsWith("summary.json")) summaryRenames += 1;
    });
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      if (summaryRenames >= 1 && String(path) === monthDir) {
        failedFlushes += 1;
        throw nodeError("EIO");
      }
      return realOpen(path, flags, mode);
    });

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(failedFlushes).toBe(1);
    expect(result).toEqual({ deletedSessionIds: ["a"], failures: [{ sessionId: "b", error: "EBUSY" }] });
    expect(result.failures[0]?.error).not.toContain("--repair");
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: "b" }]);
  });

  it("names --repair for every session of a batch when the summary cannot be read back", async () => {
    const root = await tempRoot("pi-web-archive-delete-reread-failure-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b", "c"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b, c] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined || c?.archivePath === undefined) throw new Error("Expected archive paths");
    const summaryPath = join(dirname(dirname(a.archivePath)), "summary.json");
    const realRename = fsPromises.rename;
    const realStat = fsPromises.stat;
    const realUnlink = fsPromises.unlink;
    let summaryRenames = 0;
    let summaryUnreadable = false;
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      if (String(path).endsWith("_b.jsonl") || String(path).endsWith("_c.jsonl")) throw nodeError("EBUSY");
      await realUnlink(path);
    });
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(to) === summaryPath) {
        summaryRenames += 1;
        // The second summary write fails and leaves the summary unreadable.
        if (summaryRenames === 2) {
          summaryUnreadable = true;
          throw nodeError("ENOSPC");
        }
      }
      await realRename(from, to);
    });
    vi.spyOn(fsPromises, "stat").mockImplementation(async (path) => {
      if (summaryUnreadable && String(path) === summaryPath) throw nodeError("EIO");
      return realStat(path);
    });

    const result = await store.deleteArchivedMany(["b", "c"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toMatchObject({ deletedSessionIds: [], failures: [{ sessionId: "b" }, { sessionId: "c" }] });
    for (const failure of result.failures) {
      expect(failure.error).toMatch(/^EBUSY; .*--repair$/);
    }
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(readFile(c.archivePath, "utf8")).resolves.toBe("c\n");
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: "a" }]);
  });

  it("names --repair for every session of a batch when a summary write fails after its replacement and cannot be read back", async () => {
    const root = await tempRoot("pi-web-archive-delete-replaced-reread-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b", "c"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const [a, b] = await store.list(PROJECT_CWD);
    if (a?.archivePath === undefined || b?.archivePath === undefined) throw new Error("Expected archive paths");
    const monthDir = dirname(dirname(a.archivePath));
    const summaryPath = join(monthDir, "summary.json");
    const realRename = fsPromises.rename;
    const realOpen = fsPromises.open;
    const realStat = fsPromises.stat;
    let summaryReplaced = false;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      await realRename(from, to);
      if (String(to) === summaryPath) summaryReplaced = true;
    });
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      if (summaryReplaced && String(path) === monthDir) throw nodeError("EIO");
      return realOpen(path, flags, mode);
    });
    vi.spyOn(fsPromises, "stat").mockImplementation(async (path) => {
      if (summaryReplaced && String(path) === summaryPath) throw nodeError("EIO");
      return realStat(path);
    });

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toMatchObject({ deletedSessionIds: [], failures: [{ sessionId: "a" }, { sessionId: "b" }] });
    for (const failure of result.failures) {
      expect(failure.error).toMatch(/^EIO; .*--repair$/);
    }
    await expect(readFile(a.archivePath, "utf8")).resolves.toBe("a\n");
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: "c" }]);
  });

  it("names --repair for every session of a batch when a refused summary write cannot be read back", async () => {
    const root = await tempRoot("pi-web-archive-delete-refused-reread-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    for (const id of ["a", "b", "c"]) {
      const sourcePath = await writeSession(join(root, "active", `2026-01-01_${id}.jsonl`), `${id}\n`);
      await store.archive(sessionInput({ sessionId: id, path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));
    }
    const records = await store.list(PROJECT_CWD);
    const [a, b] = records;
    if (a?.archivePath === undefined || b?.archivePath === undefined) throw new Error("Expected archive paths");
    const summaryPath = join(dirname(dirname(a.archivePath)), "summary.json");
    const realRename = fsPromises.rename;
    const realStat = fsPromises.stat;
    let summaryRefused = false;
    vi.spyOn(fsPromises, "rename").mockImplementation((from, to) => {
      if (String(to) !== summaryPath) return realRename(from, to);
      summaryRefused = true;
      return Promise.reject(nodeError("ENOSPC"));
    });
    vi.spyOn(fsPromises, "stat").mockImplementation(async (path) => {
      if (summaryRefused && String(path) === summaryPath) throw nodeError("EIO");
      return realStat(path);
    });

    const result = await store.deleteArchivedMany(["a", "b"].map((sessionId) => ({ sessionId, cwd: PROJECT_CWD })));

    vi.restoreAllMocks();
    expect(result).toMatchObject({ deletedSessionIds: [], failures: [{ sessionId: "a" }, { sessionId: "b" }] });
    for (const failure of result.failures) {
      expect(failure.error).toMatch(/^ENOSPC; .*--repair$/);
    }
    await expect(readFile(a.archivePath, "utf8")).resolves.toBe("a\n");
    await expect(readFile(b.archivePath, "utf8")).resolves.toBe("b\n");
    await expect(store.list(PROJECT_CWD)).resolves.toEqual(records);
  });

  it("renames archived sessions with a pi session_info entry and mirrors the name in the summary", async () => {
    const root = await tempRoot("pi-web-archive-rename-");
    const message = JSON.stringify({ type: "message", id: "m1", parentId: null, timestamp: SESSION_CREATED, message: { role: "user", content: "hi" } });
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), `${sessionHeader(SESSION_ID, PROJECT_CWD)}${message}\n`);
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");

    await expect(store.rename(SESSION_ID, PROJECT_CWD, " New\nname ")).resolves.toBe("New name");
    const named = lastJsonLine(await readFile(record.archivePath, "utf8"));
    expect(named).toMatchObject({ type: "session_info", parentId: "m1", name: "New name" });
    expect(named["id"]).toMatch(/^[0-9a-f]{8}$/);
    await expect(store.list(PROJECT_CWD)).resolves.toMatchObject([{ sessionId: SESSION_ID, name: "New name" }]);

    await expect(store.rename(SESSION_ID, PROJECT_CWD, "")).resolves.toBeUndefined();
    expect(lastJsonLine(await readFile(record.archivePath, "utf8"))).toMatchObject({ type: "session_info", parentId: named["id"], name: "" });
    const [renamed] = await store.list(PROJECT_CWD);
    expect(renamed?.name).toBeUndefined();

    const contents = await readFile(record.archivePath, "utf8");
    const realRename = fsPromises.rename;
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(from).endsWith(".tmp")) throw nodeError("ENOSPC");
      await realRename(from, to);
    });
    await expect(store.rename(SESSION_ID, PROJECT_CWD, "Lost name")).rejects.toThrow("ENOSPC");
    vi.restoreAllMocks();
    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(contents);
    const [unchanged] = await store.list(PROJECT_CWD);
    expect(unchanged?.name).toBeUndefined();

    // A refused append, e.g. to a read-only file: nothing to cut off, no stray summary backup.
    vi.spyOn(fsPromises, "appendFile").mockRejectedValue(nodeError("EACCES"));
    await expect(store.rename(SESSION_ID, PROJECT_CWD, "Lost name")).rejects.toThrow("EACCES");
    vi.restoreAllMocks();
    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(contents);
    const [kept] = await store.list(PROJECT_CWD);
    expect(kept?.name).toBeUndefined();
    const monthDir = dirname(dirname(record.archivePath));
    expect((await readdir(monthDir)).filter((name) => name.endsWith(".previous"))).toEqual([]);

    const realAppendFile = fsPromises.appendFile;
    vi.spyOn(fsPromises, "appendFile").mockImplementation(async (path, data) => {
      await realAppendFile(path, data);
      throw nodeError("ENOSPC");
    });
    vi.spyOn(fsPromises, "truncate").mockRejectedValue(nodeError("EIO"));
    await expect(store.rename(SESSION_ID, PROJECT_CWD, "Lost name")).rejects.toThrow("--repair");
    vi.restoreAllMocks();
    // The appended line stays for --repair, the earlier contents are intact.
    const partly = await readFile(record.archivePath, "utf8");
    expect(partly.startsWith(contents)).toBe(true);
    expect(partly.length).toBeGreaterThan(contents.length);
  });

  it("prefers exact session IDs over prefix matches and canonicalizes cwd", async () => {
    const root = await tempRoot("pi-web-archive-prefix-");
    const rawCwd = `${root}/workspace/../workspace`;
    const sourceLong = await writeSession(join(root, "active", "2026-01-01_abc123.jsonl"), "long\n");
    const sourceShort = await writeSession(join(root, "active", "2026-01-01_abc.jsonl"), "short\n");
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    await store.archiveMany([
      sessionInput({ sessionId: "abc123", cwd: rawCwd, path: sourceLong, name: "Prefix match", parentSessionPath: "/sessions/root.jsonl" }),
      sessionInput({ sessionId: "abc", cwd: rawCwd, path: sourceShort }),
    ]);

    await expect(store.get("abc", rawCwd)).resolves.toMatchObject({ sessionId: "abc", cwd: resolve(rawCwd) });
    await expect(store.get("abc1", rawCwd)).resolves.toMatchObject({ sessionId: "abc123", cwd: resolve(rawCwd) });
    await expect(store.list(rawCwd)).resolves.toMatchObject([
      { sessionId: "abc123", cwd: resolve(rawCwd), name: "Prefix match", parentSessionPath: "/sessions/root.jsonl" },
      { sessionId: "abc", cwd: resolve(rawCwd) },
    ]);
    await expect(store.isArchived("abc1", rawCwd)).resolves.toBe(true);
    await expect(store.isArchived("missing", rawCwd)).resolves.toBe(false);
  });

  it("copies session files across filesystems and keeps their times", async () => {
    const root = await tempRoot("pi-web-archive-copy-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const mtime = new Date("2026-10-23T08:00:00.000Z");
    await utimes(sourcePath, mtime, mtime);
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EXDEV"));
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));

    if (record.archivePath === undefined) throw new Error("Expected archive path");
    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    expect((await stat(record.archivePath)).mtime.toISOString()).toBe(mtime.toISOString());
    await expect(readdir(join(root, "active"))).resolves.toEqual([]);
    await expect(readdir(dirname(record.archivePath))).resolves.toEqual([SESSION_FILE]);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("leaves no partial copy when copying across filesystems fails", async () => {
    const root = await tempRoot("pi-web-archive-copy-failure-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EXDEV"));
    const realCopyFile = fsPromises.copyFile;
    vi.spyOn(fsPromises, "copyFile").mockImplementation(async (from, to, mode) => {
      await realCopyFile(from, to, mode);
      throw nodeError("ENOSPC");
    });
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    await expect(store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }))).rejects.toThrow("ENOSPC");

    vi.restoreAllMocks();
    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    expect(await exists(join(root, "archived-projects", "workspace-demo--"))).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("restores session files across filesystems and keeps their times", async () => {
    const root = await tempRoot("pi-web-archive-restore-copy-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const mtime = new Date("2026-10-23T08:00:00.000Z");
    await utimes(sourcePath, mtime, mtime);
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EXDEV"));

    await store.restore(SESSION_ID, PROJECT_CWD);

    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    expect((await stat(sourcePath)).mtime.toISOString()).toBe(mtime.toISOString());
    expect(await exists(join(root, "archived-projects", "workspace-demo--"))).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("keeps a session file created by another process when a restore copy is refused", async () => {
    const root = await tempRoot("pi-web-archive-restore-foreign-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    const realOpen = fsPromises.open;
    const realCopyFile = fsPromises.copyFile;
    // pi creates the session at its old path just before the read of the archived file fails.
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      if (String(path).endsWith(".copying") && flags === "r") {
        await writeSession(sourcePath, "pi wrote this\n");
        throw nodeError("EIO");
      }
      return realOpen(path, flags, mode);
    });
    vi.spyOn(fsPromises, "copyFile").mockImplementation(async (from, to, mode) => {
      if (String(to) === sourcePath) {
        await writeSession(sourcePath, "pi wrote this\n");
        throw nodeError("EIO");
      }
      await realCopyFile(from, to, mode);
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("EIO");

    vi.restoreAllMocks();
    await expect(readFile(sourcePath, "utf8")).resolves.toBe("pi wrote this\n");
    await expect(readdir(join(root, "active"))).resolves.toEqual([SESSION_FILE]);
    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("removes only the partial file it created when a restore copy fails", async () => {
    const root = await tempRoot("pi-web-archive-restore-partial-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    const realOpen = fsPromises.open;
    const realCopyFile = fsPromises.copyFile;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") {
        vi.spyOn(handle, "write").mockRejectedValue(nodeError("ENOSPC"));
      }
      return handle;
    });
    vi.spyOn(fsPromises, "copyFile").mockImplementation(async (from, to, mode) => {
      await realCopyFile(from, to, mode);
      if (String(to) === sourcePath) throw nodeError("ENOSPC");
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("ENOSPC");

    vi.restoreAllMocks();
    expect(await exists(sourcePath)).toBe(false);
    await expect(readdir(join(root, "active"))).resolves.toEqual([]);
    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("removes the restored copy when the descriptor of the new file cannot be inspected once", async () => {
    const root = await tempRoot("pi-web-archive-restore-stat-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    const realOpen = fsPromises.open;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") vi.spyOn(handle, "stat").mockRejectedValueOnce(nodeError("EIO"));
      return handle;
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("EIO");

    vi.restoreAllMocks();
    expect(await exists(sourcePath)).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
    await store.restore(SESSION_ID, PROJECT_CWD);
    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
  });

  it("removes the restored copy when the descriptor of the new file cannot be closed", async () => {
    const root = await tempRoot("pi-web-archive-restore-close-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    const realOpen = fsPromises.open;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") {
        const realClose = handle.close.bind(handle);
        vi.spyOn(handle, "close").mockImplementationOnce(async () => {
          await realClose();
          throw nodeError("EIO");
        });
      }
      return handle;
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("EIO");

    vi.restoreAllMocks();
    expect(await exists(sourcePath)).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
    await store.restore(SESSION_ID, PROJECT_CWD);
    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
  });

  it("keeps the restored file and names its path when its owner cannot be determined", async () => {
    const root = await tempRoot("pi-web-archive-restore-owner-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    const realOpen = fsPromises.open;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") vi.spyOn(handle, "stat").mockRejectedValue(nodeError("EIO"));
      return handle;
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow(`a file stays at ${sourcePath}`);

    vi.restoreAllMocks();
    expect(await exists(sourcePath)).toBe(true);
    await expect(readFile(record.archivePath ?? "", "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("restores the file when only the read-only source descriptor cannot be closed", async () => {
    const root = await tempRoot("pi-web-archive-restore-source-close-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    const realOpen = fsPromises.open;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path).endsWith(".copying") && flags === "r") {
        const realClose = handle.close.bind(handle);
        vi.spyOn(handle, "close").mockImplementationOnce(async () => {
          await realClose();
          throw nodeError("EIO");
        });
      }
      return handle;
    });

    await store.restore(SESSION_ID, PROJECT_CWD);

    vi.restoreAllMocks();
    await expect(readFile(sourcePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    expect(await exists(record.archivePath)).toBe(false);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("keeps the restored file and names its path when it cannot be inspected after a failed copy", async () => {
    const root = await tempRoot("pi-web-archive-restore-cleanup-stat-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    const realOpen = fsPromises.open;
    const realStat = fsPromises.stat;
    let created = false;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") {
        created = true;
        vi.spyOn(handle, "write").mockRejectedValue(nodeError("ENOSPC"));
      }
      return handle;
    });
    vi.spyOn(fsPromises, "stat").mockImplementation(async (path) => {
      if (created && String(path) === sourcePath) throw nodeError("EIO");
      return realStat(path);
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow(`a file stays at ${sourcePath}`);

    vi.restoreAllMocks();
    expect(await exists(sourcePath)).toBe(true);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("keeps a partial restore copy that another process appended to", async () => {
    const root = await tempRoot("pi-web-archive-restore-appended-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    const realOpen = fsPromises.open;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") {
        vi.spyOn(handle, "write").mockImplementation(async () => {
          await appendFile(sourcePath, "pi wrote this\n", "utf8");
          throw nodeError("ENOSPC");
        });
      }
      return handle;
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow(`a file stays at ${sourcePath}`);

    vi.restoreAllMocks();
    await expect(readFile(sourcePath, "utf8")).resolves.toBe("pi wrote this\n");
  });

  it("keeps a session file that replaced the partial copy of a failed restore", async () => {
    const root = await tempRoot("pi-web-archive-restore-replaced-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    const realOpen = fsPromises.open;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EPERM"));
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      const handle = await realOpen(path, flags, mode);
      if (String(path) === sourcePath && flags === "wx") {
        vi.spyOn(handle, "write").mockImplementation(async () => {
          await fsPromises.unlink(sourcePath);
          await writeSession(sourcePath, "pi wrote this\n");
          throw nodeError("ENOSPC");
        });
      }
      return handle;
    });

    await expect(store.restore(SESSION_ID, PROJECT_CWD)).rejects.toThrow("ENOSPC");

    vi.restoreAllMocks();
    await expect(readFile(sourcePath, "utf8")).resolves.toBe("pi wrote this\n");
  });

  it("keeps a copied session in place when it changes before the source is removed", async () => {
    const root = await tempRoot("pi-web-archive-copy-changed-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const realCopyFile = fsPromises.copyFile;
    vi.spyOn(fsPromises, "link").mockRejectedValue(nodeError("EXDEV"));
    vi.spyOn(fsPromises, "copyFile").mockImplementationOnce(async (source, destination, mode) => {
      await realCopyFile(source, destination, mode);
      await appendFile(sourcePath, "late entry\n", "utf8");
    });
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    await expect(store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }))).rejects.toThrow("changed while it was being moved");

    await expect(readFile(sourcePath, "utf8")).resolves.toBe(`${sessionHeader(SESSION_ID, PROJECT_CWD)}late entry\n`);
    await expect(readdir(join(root, "active"))).resolves.toEqual([SESSION_FILE]);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
    await expect(store.isArchived(SESSION_ID, PROJECT_CWD)).resolves.toBe(false);
  });

  it("refuses to delete or rename a session that has no entry in its summary", async () => {
    const root = await tempRoot("pi-web-archive-missing-entry-");
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    const result = await store.deleteArchivedMany([{ sessionId: SESSION_ID, cwd: PROJECT_CWD }]);
    expect(result.deletedSessionIds).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ sessionId: SESSION_ID });
    expect(result.failures[0]?.error).toContain("--repair");
    await expect(store.rename(SESSION_ID, PROJECT_CWD, "Name")).rejects.toThrow("--repair");
  });

  it("takes the creation time of a session without a date in its id or file name from its header", async () => {
    const root = await tempRoot("pi-web-archive-header-created-");
    const sourcePath = await writeSession(join(root, "active", "legacy.jsonl"), `${JSON.stringify({ type: "session", id: "legacy", timestamp: "2026-08-02T10:00:00.000Z", cwd: PROJECT_CWD })}\n`);
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    const record = await store.archive(sessionInput({ sessionId: "legacy", path: sourcePath, created: "2026-01-01T00:00:00.000Z" }));

    expect(record.created).toBe("2026-08-02T10:00:00.000Z");
    expect(record.archivePath).toContain(join("2026", "08", "02", "legacy.jsonl"));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("tells apart projects whose archive directories collide", async () => {
    const root = await tempRoot("pi-web-archive-collision-");
    const otherCwd = "/workspace-demo";
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, otherCwd));
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, cwd: otherCwd, path: sourcePath }));

    expect(record.archivePath).toBe(join(root, "archived-projects", "workspace-demo--", "2026", "10", "22", SESSION_FILE));
    await expect(store.get(SESSION_ID, otherCwd)).resolves.toMatchObject({ sessionId: SESSION_ID, cwd: otherCwd });
    await expect(store.get(SESSION_ID, PROJECT_CWD)).resolves.toBeUndefined();
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([]);
  });

  it("keeps the entry when a session opened from its archive file is archived again", async () => {
    const root = await tempRoot("pi-web-archive-again-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const store = new SessionArchiveStore(join(root, "archived-projects"));
    const record = await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourcePath }));
    if (record.archivePath === undefined) throw new Error("Expected archive path");
    const summaryPath = join(dirname(dirname(record.archivePath)), "summary.json");
    const summaryBefore = await stat(summaryPath);

    await expect(store.archive(sessionInput({ sessionId: SESSION_ID, path: record.archivePath, messageCount: 7, name: "Other" }))).resolves.toEqual(record);

    await expect(readFile(record.archivePath, "utf8")).resolves.toBe(sessionHeader(SESSION_ID, PROJECT_CWD));
    const summaryAfter = await stat(summaryPath);
    expect([summaryAfter.ino, summaryAfter.mtimeMs]).toEqual([summaryBefore.ino, summaryBefore.mtimeMs]);
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);

    // A file in the tree without a summary entry has no known original path.
    const strayPath = join(dirname(record.archivePath), "2026-10-22T14-05-31-123Z_other.jsonl");
    await writeFile(strayPath, sessionHeader("other", PROJECT_CWD), "utf8");
    await expect(store.archive(sessionInput({ sessionId: "other", path: strayPath }))).rejects.toThrow("--repair");
    await expect(readFile(strayPath, "utf8")).resolves.toBe(sessionHeader("other", PROJECT_CWD));
    await expect(store.list(PROJECT_CWD)).resolves.toEqual([record]);
  });

  it("flushes every placed file before any summary is replaced or removed", async () => {
    const root = await tempRoot("pi-web-archive-flush-order-");
    const archiveRoot = join(root, "archived-projects");
    const sourceA = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, PROJECT_CWD));
    const sourceB = await writeSession(join(root, "active", "2026-09-01_b.jsonl"), "b\n");
    const store = new SessionArchiveStore(archiveRoot);
    const archivedA = join(archiveRoot, "workspace-demo--", "2026", "10", "22", SESSION_FILE);
    const archivedB = join(archiveRoot, "workspace-demo--", "2026", "09", "01", "2026-09-01_b.jsonl");
    const events: string[] = [];
    const realOpen = fsPromises.open;
    const realRename = fsPromises.rename;
    const realUnlink = fsPromises.unlink;
    let placed: string[] = [];
    vi.spyOn(fsPromises, "open").mockImplementation(async (path, flags, mode) => {
      if (placed.includes(String(path))) events.push("flush");
      return realOpen(path, flags, mode);
    });
    vi.spyOn(fsPromises, "rename").mockImplementation(async (from, to) => {
      if (String(to).endsWith("summary.json")) events.push("summary");
      await realRename(from, to);
    });
    vi.spyOn(fsPromises, "unlink").mockImplementation(async (path) => {
      if (String(path).endsWith("summary.json")) events.push("summary");
      await realUnlink(path);
    });
    const expectFlushedFirst = (flushes: number): void => {
      expect(events.filter((event) => event === "flush")).toHaveLength(flushes);
      expect(events).toContain("summary");
      expect(events.lastIndexOf("flush")).toBeLessThan(events.indexOf("summary"));
      events.length = 0;
    };

    placed = [archivedA];
    await store.archive(sessionInput({ sessionId: SESSION_ID, path: sourceA }));
    expectFlushedFirst(1);

    placed = [sourceA];
    await store.restore(SESSION_ID, PROJECT_CWD);
    expectFlushedFirst(1);

    placed = [archivedA, archivedB];
    await store.archiveMany([
      sessionInput({ sessionId: SESSION_ID, path: sourceA }),
      sessionInput({ sessionId: "b", path: sourceB, created: "2026-09-01T00:00:00.000Z" }),
    ]);
    expectFlushedFirst(2);
  });

  it("rejects sessions of the filesystem root", async () => {
    const root = await tempRoot("pi-web-archive-root-");
    const sourcePath = await writeSession(join(root, "active", SESSION_FILE), sessionHeader(SESSION_ID, "/"));
    const store = new SessionArchiveStore(join(root, "archived-projects"));

    await expect(store.archive(sessionInput({ sessionId: SESSION_ID, cwd: "/", path: sourcePath }))).rejects.toThrow("filesystem root");
    expect(await exists(sourcePath)).toBe(true);
  });
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  tempRoots.push(root);
  return root;
}

async function writeSession(path: string, contents: string): Promise<string> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents, "utf8");
  return path;
}

function sessionHeader(sessionId: string, cwd: string): string {
  return `${JSON.stringify({ type: "session", id: sessionId, timestamp: SESSION_CREATED, cwd })}\n`;
}

function sessionInput(overrides: Partial<ArchiveSessionInput> & Pick<ArchiveSessionInput, "sessionId" | "path">): ArchiveSessionInput {
  return {
    cwd: PROJECT_CWD,
    created: SESSION_CREATED,
    modified: SESSION_CREATED,
    messageCount: 2,
    firstMessage: "hello",
    ...overrides,
  };
}

function lastJsonLine(text: string): Record<string, unknown> {
  const lines = text.trimEnd().split("\n");
  const value: unknown = JSON.parse(lines[lines.length - 1] ?? "");
  if (!isJsonObject(value)) throw new Error("Expected a JSON object line");
  return value;
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nodeError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(code), { code });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}
