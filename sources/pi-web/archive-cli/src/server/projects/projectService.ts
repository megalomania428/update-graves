import { mkdir, realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ProjectStore } from "../storage/projectStore.js";
import type { Project } from "../types.js";
import { expandUserPath } from "./directorySuggestions.js";

export class ProjectService {
  constructor(private readonly store: ProjectStore) {}

  list(): Promise<Project[]> {
    return this.store.list();
  }

  async add(input: { name?: string; path: string; create?: boolean }): Promise<Project> {
    // Trim so stray whitespace cannot diverge the stored path from the
    // trimmed key the trust lookup (projectTrustRoutes) previews decisions for.
    const requestedPath = expandUserPath(input.path.trim());
    if (input.create === true) await mkdir(requestedPath, { recursive: true });
    const resolved = await realpath(requestedPath);
    if (isFilesystemRoot(resolved)) throw new Error("The filesystem root / cannot be a project");
    const s = await stat(resolved);
    if (!s.isDirectory()) throw new Error("Project path must be a directory");
    return this.store.add(input.name === undefined ? { path: resolved } : { name: input.name, path: resolved });
  }

  async close(id: string): Promise<void> {
    if (!(await this.store.remove(id))) throw new Error("Project not found");
  }

  async requireProject(id: string): Promise<Project> {
    const project = await this.store.get(id);
    if (!project) throw new Error("Project not found");
    return project;
  }

  /** Remove projects at the filesystem root, which cannot be projects; resolves to the removed ones. */
  async removeRootProjects(): Promise<Project[]> {
    const removed: Project[] = [];
    for (const project of await this.store.list()) {
      if (isFilesystemRoot(resolve(project.path)) && await this.store.remove(project.id)) removed.push(project);
    }
    return removed;
  }
}

function isFilesystemRoot(path: string): boolean {
  return dirname(path) === path;
}
