// Package selector chooses applications and expands their build matrix.
package selector

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"slices"
	"sort"
	"strings"

	"github.com/megalomania428/update-graves/golang/internal/manifest"
	"gopkg.in/yaml.v3"
)

// Entry is one tests job or one build job of an application in an Actions matrix.
type Entry struct {
	Source      string   `json:"source"`
	Target      string   `json:"target"`
	Runner      string   `json:"runner"`
	Timeout     int      `json:"timeout"`
	CacheKey    string   `json:"cache_key"`
	CachePaths  string   `json:"cache_paths"`
	CacheSave   bool     `json:"cache_save"`
	ReleaseID   int64    `json:"release_id,omitempty"`
	ReleaseRepo string   `json:"release_repo,omitempty"`
	Secrets     []string `json:"secrets,omitempty"`
	Vars        []string `json:"vars,omitempty"`
}

// Jobs is serialized directly as the include matrix of the tests or the build jobs.
type Jobs struct {
	Include []Entry `json:"include"`
}

// Pipeline is one application of the top matrix; Tests is nil without a tests job and
// otherwise starts with the job of the tests section, followed by tests.jobs in order.
type Pipeline struct {
	Source   string `json:"source"`
	HasTests bool   `json:"has_tests"`
	Tests    *Jobs  `json:"tests"`
	Builds   Jobs   `json:"builds"`
}

// Matrix is serialized directly as the GitHub Actions include matrix of applications.
type Matrix struct {
	Include []Pipeline `json:"include"`
}

// Discover returns existing source directories that contain build.yaml.
func Discover(root string) ([]string, error) {
	entries, err := os.ReadDir(filepath.Join(root, "sources"))
	if err != nil {
		return nil, fmt.Errorf("discover sources: %w", err)
	}
	var names []string
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		info, err := os.Stat(filepath.Join(root, "sources", e.Name(), "build.yaml"))
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if info.Mode().IsRegular() {
			names = append(names, e.Name())
		}
	}
	return names, nil
}

// FromTag chooses the longest existing source prefix followed by a dash.
func FromTag(tag string, names []string) (string, error) {
	found := ""
	for _, name := range names {
		if strings.HasPrefix(tag, name+"-") && len(name) > len(found) {
			found = name
		}
	}
	if found == "" {
		return "", fmt.Errorf("tag %q does not match a source", tag)
	}
	return found, nil
}

// FromList parses a dispatch list, validates names and removes duplicates.
func FromList(list string, names []string) ([]string, error) {
	requested := strings.FieldsFunc(list, func(r rune) bool {
		return r == ',' || r == ' ' || r == '\n' || r == '\t' || r == '\r'
	})
	if len(requested) == 0 {
		return nil, fmt.Errorf("GRAVES_SOURCES is required")
	}
	known, selected := map[string]bool{}, map[string]bool{}
	for _, name := range names {
		known[name] = true
	}
	for _, name := range requested {
		if !known[name] {
			return nil, fmt.Errorf("unknown source %q", name)
		}
		selected[name] = true
	}
	return sortedNames(selected), nil
}

// FromChanges selects a source for changes under its directory or in its shared paths,
// and also when the changes touch a recipe its tests job depends on directly or the
// shared paths of that recipe; dependencies are not transitive. Common code never
// selects anything. A shared path matches by path.Match, equality, directory prefix or
// a glob where ** crosses slashes.
func FromChanges(root string, names, files []string) ([]string, error) {
	selected := map[string]bool{}
	var sharedChanges []string
	for _, file := range files {
		if strings.HasPrefix(file, "_shared/") {
			sharedChanges = append(sharedChanges, file)
		}
	}
	for _, name := range names {
		file := filepath.Join(root, "sources", name, "build.yaml")
		for _, changed := range files {
			if strings.HasPrefix(changed, "sources/"+name+"/") {
				selected[name] = true
			}
		}
		if !selected[name] && len(sharedChanges) > 0 {
			shared, err := readShared(file)
			if err != nil {
				return nil, err
			}
			if sharedMatch(shared, sharedChanges) {
				selected[name] = true
			}
		}
		if selected[name] {
			continue
		}
		// A recipe whose deps cannot be read is not selected through them.
		sources, _ := readDeps(file)
		for _, source := range sources {
			dependency, err := dependencyChanged(root, source, files, sharedChanges)
			if err != nil {
				return nil, err
			}
			if dependency {
				selected[name] = true
				break
			}
		}
	}
	return sortedNames(selected), nil
}

// dependencyChanged reports changes under the dependency or in its shared paths.
func dependencyChanged(root, source string, files, sharedChanges []string) (bool,
	error) {
	for _, file := range files {
		if strings.HasPrefix(file, "sources/"+source+"/") {
			return true, nil
		}
	}
	if len(sharedChanges) == 0 {
		return false, nil
	}
	shared, err := readShared(filepath.Join(root, "sources", source, "build.yaml"))
	if errors.Is(err, fs.ErrNotExist) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return sharedMatch(shared, sharedChanges), nil
}

// sharedMatch reports whether any changed shared file matches any shared pattern.
func sharedMatch(patterns, files []string) bool {
	for _, file := range files {
		for _, pattern := range patterns {
			match, _ := path.Match(pattern, file)
			prefix := strings.TrimRight(pattern, "/") + "/"
			if match || file == pattern || strings.HasPrefix(file, prefix) ||
				globMatch(pattern, file) {
				return true
			}
		}
	}
	return false
}
func readShared(file string) ([]string, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	var metadata struct {
		Shared []string `yaml:"shared"`
	}
	if err := yaml.Unmarshal(data, &metadata); err != nil {
		return nil, fmt.Errorf("%s: shared metadata: %w", file, err)
	}
	return metadata.Shared, nil
}

// readDeps returns the sources of tests.deps without validating the recipe.
func readDeps(file string) ([]string, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	var metadata struct {
		Tests struct {
			Deps []struct {
				Source string `yaml:"source"`
			} `yaml:"deps"`
		} `yaml:"tests"`
	}
	if err := yaml.Unmarshal(data, &metadata); err != nil {
		return nil, fmt.Errorf("%s: deps metadata: %w", file, err)
	}
	sources := make([]string, 0, len(metadata.Tests.Deps))
	for _, dep := range metadata.Tests.Deps {
		sources = append(sources, dep.Source)
	}
	return sources, nil
}
func sortedNames(set map[string]bool) []string {
	names := make([]string, 0, len(set))
	for name := range set {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// BuildMatrix keeps source order sorted and target order as declared in each recipe.
// A target without its own cache only restores the cache of the tests job named tests,
// and every job of tests.jobs has a cache key of its own. A release
// matrix does not resolve the dependencies of tests jobs, which a tag does not run. A
// damaged dependency of a tests job is reported to stderr and never fails the matrix,
// because its tests job reports it with the same error when it fetches dependencies.
func BuildMatrix(root string, names []string, release bool) (*Matrix, error) {
	matrix := &Matrix{Include: []Pipeline{}}
	names = append([]string(nil), names...)
	sort.Strings(names)
	for _, name := range names {
		m, err := manifest.Load(filepath.Join(root, "sources", name, "build.yaml"))
		if err != nil {
			return nil, err
		}
		p := Pipeline{Source: name, Builds: Jobs{Include: []Entry{}}}
		var tests Entry
		if m.Tests != nil {
			if tests, err = entry(root, name, m, m.Tests, release); err != nil {
				return nil, err
			}
			p.HasTests, p.Tests = true, &Jobs{Include: []Entry{tests}}
			for i := range m.TestJobs {
				job, err := entry(root, name, m, &m.TestJobs[i], release)
				if err != nil {
					return nil, err
				}
				p.Tests.Include = append(p.Tests.Include, job)
			}
		}
		for i := range m.Targets {
			e, err := entry(root, name, m, &m.Targets[i], release)
			if err != nil {
				return nil, err
			}
			if m.Targets[i].Cache == nil {
				e.CacheKey, e.CachePaths = tests.CacheKey, tests.CachePaths
			}
			p.Builds.Include = append(p.Builds.Include, e)
		}
		matrix.Include = append(matrix.Include, p)
	}
	return matrix, nil
}

// maxTimeout is the longest job GitHub-hosted runners allow, in minutes.
const maxTimeout = 360

// entry describes one job of the recipe; only a job with its own cache saves it.
func entry(root, name string, m *manifest.Manifest, target *manifest.Target,
	release bool) (Entry, error) {
	e := Entry{Source: name, Target: target.Name, Runner: target.Runner,
		Timeout: target.Timeout, Secrets: target.Secrets, Vars: target.Vars}
	if len(target.Deps) > 0 && !release {
		addDependencies(&e, root, name, m)
	}
	if target.Cache == nil {
		return e, nil
	}
	dir := filepath.Join(root, "sources", name)
	// Patches and steps come from the recipe, so it is always hashed.
	globs := append([]string{"build.yaml"}, target.Cache.KeyFiles...)
	digest, err := CacheDigest(dir, globs)
	if err != nil {
		return Entry{}, err
	}
	if len(target.Deps) > 0 {
		digest = dependencyDigest(root, digest, target.Deps)
	}
	e.CacheKey = fmt.Sprintf("graves-%s-%s-%s-%s", name, target.Name,
		m.Upstream.PinnedRef(), digest)
	e.CachePaths = strings.Join(target.Cache.Paths, "\n")
	e.CacheSave = true
	return e, nil
}

// addDependencies gives the tests job the secrets, variables and time that building
// its dependencies needs. A dependency that cannot be resolved adds nothing and is
// printed to stderr: the tests job fails on it by itself while other recipes go on.
func addDependencies(e *Entry, root, name string, m *manifest.Manifest) {
	deps, err := m.ResolveDeps(root, name)
	if err != nil {
		fmt.Fprintf(os.Stderr, "prepare: %s: %v\n", name, err)
		return
	}
	secrets, vars := map[string]bool{}, map[string]bool{}
	for _, dep := range deps {
		for _, secret := range dep.Target.Secrets {
			secrets[secret] = true
		}
		for _, variable := range dep.Target.Vars {
			vars[variable] = true
		}
		e.Timeout += dep.Target.Timeout
	}
	e.Timeout = min(e.Timeout, maxTimeout)
	if len(secrets) > 0 {
		e.Secrets = sortedNames(secrets)
	}
	if len(vars) > 0 {
		e.Vars = sortedNames(vars)
	}
}

// dependencyDigest mixes the state of every dependency into the cache digest of the
// tests job. A dependency whose state cannot be read only gets the state "unreadable",
// so the matrix does not fail and the dependency error comes from the tests job.
func dependencyDigest(root, digest string, deps []manifest.Dep) string {
	parts := []string{digest}
	for _, dep := range deps {
		state, err := dependencyState(root, dep.Source)
		if err != nil {
			state = []string{"unreadable"}
		}
		parts = append(parts, dep.Source+"/"+dep.Target)
		parts = append(parts, state...)
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(strings.Join(parts, "\x00"))))[:16]
}

// dependencyState hashes the recipe directory and the shared files of a dependency.
func dependencyState(root, source string) ([]string, error) {
	dir := filepath.Join(root, "sources", source)
	if _, err := os.Lstat(dir); errors.Is(err, fs.ErrNotExist) {
		return []string{"absent"}, nil
	}
	shared, err := readShared(filepath.Join(dir, "build.yaml"))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return nil, err
	}
	var globs []string
	for _, pattern := range shared {
		pattern = strings.TrimRight(pattern, "/")
		if pattern == "_shared" {
			pattern = ""
		}
		pattern = strings.TrimRight(strings.TrimPrefix(pattern, "_shared/"), "/")
		if pattern == "" {
			globs = append(globs, "**")
			continue
		}
		globs = append(globs, pattern, pattern+"/**")
	}
	recipe, err := depDigest(dir, []string{"**"})
	if err != nil {
		return nil, err
	}
	files, err := depDigest(filepath.Join(root, "_shared"), globs)
	if err != nil {
		return nil, err
	}
	return []string{recipe, files}, nil
}

// matchedPath returns the slash path of file relative to dir and whether any glob
// matches it.
func matchedPath(dir, file string, globs []string) (string, bool, error) {
	rel, err := filepath.Rel(dir, file)
	if err != nil {
		return "", false, err
	}
	rel = filepath.ToSlash(rel)
	return rel, slices.ContainsFunc(globs, func(glob string) bool {
		return globMatch(glob, rel)
	}), nil
}

// depDigest is CacheDigest that hashes a symbolic link by its target and does not
// require the directory to exist.
func depDigest(dir string, globs []string) (string, error) {
	type item struct {
		rel  string
		link bool
	}
	var files []item
	err := filepath.WalkDir(dir, func(file string, entry fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) && file == dir {
			return filepath.SkipAll
		}
		if err != nil {
			return err
		}
		link := entry.Type()&fs.ModeSymlink != 0
		if !entry.Type().IsRegular() && !link {
			return nil
		}
		rel, ok, err := matchedPath(dir, file, globs)
		if ok {
			files = append(files, item{rel, link})
		}
		return err
	})
	if err != nil {
		return "", fmt.Errorf("dependency files: %w", err)
	}
	sort.Slice(files, func(i, j int) bool { return files[i].rel < files[j].rel })
	hash := sha256.New()
	for _, file := range files {
		_, _ = hash.Write([]byte(file.rel + "\x00"))
		if file.link {
			target, err := os.Readlink(filepath.Join(dir, file.rel))
			if err != nil {
				return "", fmt.Errorf("dependency link %s: %w", file.rel, err)
			}
			_, _ = hash.Write([]byte("link\x00" + target + "\x00"))
			continue
		}
		info, err := os.Lstat(filepath.Join(dir, file.rel))
		if err != nil {
			return "", fmt.Errorf("dependency %s: %w", file.rel, err)
		}
		if info.Mode().Perm()&0o111 != 0 {
			_, _ = hash.Write([]byte("exec\x00"))
		}
		data, err := os.ReadFile(filepath.Join(dir, file.rel))
		if err != nil {
			return "", fmt.Errorf("dependency %s: %w", file.rel, err)
		}
		_, _ = hash.Write(data)
	}
	return fmt.Sprintf("%x", hash.Sum(nil))[:16], nil
}

// CacheDigest hashes sorted, unique file paths and contents, supporting ** globs.
func CacheDigest(dir string, globs []string) (string, error) {
	var files []string
	err := filepath.WalkDir(dir, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if !entry.Type().IsRegular() {
			return nil
		}
		rel, err := filepath.Rel(dir, file)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		for _, glob := range globs {
			if globMatch(glob, rel) {
				files = append(files, rel)
				break
			}
		}
		return nil
	})
	if err != nil {
		return "", fmt.Errorf("cache key files: %w", err)
	}
	sort.Strings(files)
	hash := sha256.New()
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(dir, file))
		if err != nil {
			return "", fmt.Errorf("cache key %s: %w", file, err)
		}
		_, _ = hash.Write([]byte(file + "\x00"))
		_, _ = hash.Write(data)
	}
	return fmt.Sprintf("%x", hash.Sum(nil))[:16], nil
}
func globMatch(pattern, file string) bool {
	p, f := strings.Split(pattern, "/"), strings.Split(file, "/")
	var match func(int, int) bool
	match = func(i, j int) bool {
		if i == len(p) {
			return j == len(f)
		}
		if p[i] == "**" {
			return match(i+1, j) || (j < len(f) && match(i, j+1))
		}
		if j == len(f) {
			return false
		}
		ok, _ := path.Match(p[i], f[j])
		return ok && match(i+1, j+1)
	}
	return match(0, 0)
}
