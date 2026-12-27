// Package manifest loads declarative application build recipes.
package manifest

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// Manifest describes an upstream application and its build targets.
type Manifest struct {
	Upstream Upstream `yaml:"upstream"`
	Shared   []string `yaml:"shared"`
	Release  Release  `yaml:"release"`
	Targets  []Target `yaml:"targets"`
	// Tests is the optional tests job, run before the targets of the source.
	Tests *Target `yaml:"tests"`
	// TestJobs are the jobs of tests.jobs expanded to full tests jobs named
	// tests-<name>; Decode fills them, YAML cannot set them.
	TestJobs []Target `yaml:"-"`
}

// Upstream pins a git ref or a release asset, the release version and the local patch
// number.
type Upstream struct {
	URL        string        `yaml:"url"`
	Ref        string        `yaml:"ref"`
	Release    *ReleaseAsset `yaml:"release"`
	Version    string        `yaml:"version"`
	Patch      *int          `yaml:"patch"`
	PatchWidth *int          `yaml:"patch_width"`
}

// ReleaseAsset is one GitHub release asset of any owner, pinned by its SHA256.
type ReleaseAsset struct {
	Repo   string `yaml:"repo"`
	Tag    string `yaml:"tag"`
	Asset  string `yaml:"asset"`
	SHA256 string `yaml:"sha256"`
}

// Release describes destinations and the Unicode release notes limit.
type Release struct {
	Targets    []Destination `yaml:"targets"`
	NotesLimit int           `yaml:"notes_limit"`
}

// Destination is a GitHub repository or Telegram channel.
type Destination struct {
	Type string `yaml:"type"`
	Repo string `yaml:"repo"`
	Chat string `yaml:"chat"`
}

// Target is one independent matrix job; the tests section reuses it without a name.
type Target struct {
	Name      string         `yaml:"name"`
	Runner    string         `yaml:"runner"`
	Timeout   int            `yaml:"timeout"`
	Image     string         `yaml:"image"`
	Patches   []string       `yaml:"patches"`
	Downloads []ReleaseAsset `yaml:"downloads"`
	Secrets   []string       `yaml:"secrets"`
	Vars      []string       `yaml:"vars"`
	Cache     *Cache         `yaml:"cache"`
	Steps     []string       `yaml:"steps"`
	// Deps lists targets of other recipes that the tests job needs; only the tests
	// section may declare it.
	Deps []Dep `yaml:"deps"`
	// Jobs adds tests jobs that share the rest of the tests section; only the tests
	// section may declare it.
	Jobs []TestJob `yaml:"jobs"`
	// patchesKey records an explicit patches key, even with a null value.
	patchesKey bool
}

// TestJob is one more tests job of tests.jobs; an omitted runner, timeout or image
// comes from the tests section, and the other fields of the section are shared.
type TestJob struct {
	Name    string   `yaml:"name"`
	Runner  string   `yaml:"runner"`
	Timeout int      `yaml:"timeout"`
	Image   string   `yaml:"image"`
	Steps   []string `yaml:"steps"`
	// Host runs the steps on the runner without any image; an omitted or empty Image
	// keeps the image of the section.
	Host bool `yaml:"host"`
}

// Dep is a target of another recipe that the tests job needs.
type Dep struct {
	Source string   `yaml:"source"`
	Target string   `yaml:"target"`
	Assets []string `yaml:"assets"`
}

// Dependency is a checked dep with the manifest and the target of its recipe.
type Dependency struct {
	Dep      Dep
	Manifest *Manifest
	Target   *Target
}

// Cache declares exact cache paths and the source files used to hash its key.
type Cache struct {
	Paths    []string `yaml:"paths"`
	KeyFiles Globs    `yaml:"key_files"`
}

// Globs flattens nested sequences in order, so an alias item extends an anchored list.
type Globs []string

// UnmarshalYAML flattens nested and aliased sequences of a glob list.
func (g *Globs) UnmarshalYAML(node *yaml.Node) error {
	if node.Kind != yaml.SequenceNode {
		return fmt.Errorf("line %d: glob list must be a sequence", node.Line)
	}
	globs, err := flattenGlobs(node, map[*yaml.Node]bool{})
	if err != nil {
		return err
	}
	*g = globs
	return nil
}

// flattenGlobs tracks the sequences being expanded to reject a list containing itself.
func flattenGlobs(node *yaml.Node, active map[*yaml.Node]bool) ([]string, error) {
	if node.Kind == yaml.AliasNode {
		node = node.Alias
	}
	if node.Kind != yaml.SequenceNode {
		var glob string
		if err := node.Decode(&glob); err != nil {
			return nil, err
		}
		return []string{glob}, nil
	}
	if active[node] {
		return nil, fmt.Errorf("line %d: glob list contains itself", node.Line)
	}
	active[node] = true
	defer delete(active, node)
	globs := []string{}
	for _, item := range node.Content {
		nested, err := flattenGlobs(item, active)
		if err != nil {
			return nil, err
		}
		globs = append(globs, nested...)
	}
	return globs, nil
}

// TestsName is GRAVES_TARGET of the tests job and cannot name a target.
const TestsName = "tests"

// TestsPrefix starts GRAVES_TARGET of every job of tests.jobs and cannot start the
// name of a target.
const TestsPrefix = TestsName + "-"

// IsTests reports whether a GRAVES_TARGET names the tests section or a job of
// tests.jobs.
func IsTests(name string) bool {
	return name == TestsName || strings.HasPrefix(name, TestsPrefix)
}

var (
	targetName     = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)
	commitSHA      = regexp.MustCompile(`^[0-9a-f]{40}$`)
	hexRef         = regexp.MustCompile(`^[0-9a-fA-F]{7,40}$`)
	sha256Hex      = regexp.MustCompile(`^[0-9a-f]{64}$`)
	envName        = regexp.MustCompile(`^[A-Z][A-Z0-9_]*$`)
	literalPath    = regexp.MustCompile(`^[A-Za-z0-9._/-]+$`)
	repoPart       = regexp.MustCompile(`^[A-Za-z0-9_.-]+$`)
	releaseTag     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.+-]*$`)
	releaseVersion = regexp.MustCompile(
		`^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$`)
)

// IsReleaseTag reports whether the name fits a release tag of a recipe.
func IsReleaseTag(tag string) bool { return releaseTag.MatchString(tag) }

// IsCommitSHA reports whether ref pins a full lowercase commit SHA.
func IsCommitSHA(ref string) bool { return commitSHA.MatchString(ref) }

// PinnedRef returns the git ref or, for a release asset, its release tag.
func (u Upstream) PinnedRef() string {
	if u.Release != nil {
		return u.Release.Tag
	}
	return u.Ref
}

// Source describes where the upstream comes from in release notes.
func (u Upstream) Source() string {
	if r := u.Release; r != nil {
		return fmt.Sprintf("%s release %s asset %s", r.Repo, r.Tag, r.Asset)
	}
	return u.URL + " " + u.Ref
}

// Load reads and validates one manifest, rejecting unknown YAML fields.
func Load(file string) (*Manifest, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	return Decode(data, file)
}

// jobKeys lists the keys of a tests job together with the keys it merges with <<,
// because the strict decode reads a merged key as one written in the job.
func jobKeys(node *yaml.Node) []string {
	if node.Kind == yaml.AliasNode {
		node = node.Alias
	}
	var keys []string
	switch node.Kind {
	case yaml.SequenceNode:
		for _, item := range node.Content {
			keys = append(keys, jobKeys(item)...)
		}
	case yaml.MappingNode:
		for k := 0; k+1 < len(node.Content); k += 2 {
			if key := node.Content[k]; key.Value == "<<" && key.ShortTag() == "!!merge" {
				keys = append(keys, jobKeys(node.Content[k+1])...)
			} else {
				keys = append(keys, key.Value)
			}
		}
	}
	return keys
}

// Decode validates manifest data, labeling every diagnostic with its origin.
func Decode(data []byte, file string) (*Manifest, error) {
	m := &Manifest{Release: Release{NotesLimit: 4096}}
	var tests struct {
		Tests struct {
			Name    yaml.Node   `yaml:"name"`
			Secrets yaml.Node   `yaml:"secrets"`
			Vars    yaml.Node   `yaml:"vars"`
			Jobs    []yaml.Node `yaml:"jobs"`
		} `yaml:"tests"`
	}
	// The name is always tests and the tests job gets no signing material, so these
	// keys are errors with any value; malformed YAML is left to the strict decode.
	if yaml.Unmarshal(data, &tests) == nil {
		switch {
		case tests.Tests.Name.Kind != 0:
			return nil, fmt.Errorf("%s: tests.name: not allowed, the name is always tests",
				file)
		case tests.Tests.Secrets.Kind != 0:
			return nil, fmt.Errorf("%s: tests.secrets: not allowed in tests", file)
		case tests.Tests.Vars.Kind != 0:
			return nil, fmt.Errorf("%s: tests.vars: not allowed in tests", file)
		}
		// A job shares the patches, dependencies, downloads and cache of the section,
		// so they cannot differ between the tests jobs of a recipe. The strict decode
		// drops a null item, so only this pass sees it.
		for i, job := range tests.Tests.Jobs {
			if job.Kind == yaml.AliasNode {
				job = *job.Alias
			}
			if job.Kind != yaml.MappingNode {
				return nil, fmt.Errorf("%s: tests.jobs[%d]: must be a mapping", file, i)
			}
			for _, key := range jobKeys(&job) {
				switch key {
				case "patches", "deps", "downloads", "cache":
					return nil, fmt.Errorf("%s: tests.jobs[%d].%s: not allowed, "+
						"shared from tests", file, i, key)
				case "secrets", "vars":
					return nil, fmt.Errorf("%s: tests.jobs[%d].%s: not allowed in tests",
						file, i, key)
				}
			}
		}
	}
	var targets struct {
		Targets []struct {
			Jobs yaml.Node `yaml:"jobs"`
		} `yaml:"targets"`
	}
	// Any value, even an empty list or a malformed one, would read as tests jobs of a
	// target, so the key is checked before the strict decode, in a pass of its own
	// that a malformed tests section cannot skip.
	if yaml.Unmarshal(data, &targets) == nil {
		for i, target := range targets.Targets {
			if target.Jobs.Kind != 0 {
				return nil, fmt.Errorf("%s: targets[%d].jobs: allowed only in tests",
					file, i)
			}
		}
	}
	if err := checkTimeouts(data, file); err != nil {
		return nil, err
	}
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	decoder.KnownFields(true)
	if err := decoder.Decode(m); err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	var extra any
	if err := decoder.Decode(&extra); err != io.EOF {
		return nil, fmt.Errorf("%s: expected exactly one YAML document: %v", file, err)
	}
	// Struct elements keep the null targets dropped by the strict decode in sync.
	var keys struct {
		Targets []struct {
			Patches yaml.Node `yaml:"patches"`
		} `yaml:"targets"`
		Tests struct {
			Patches yaml.Node `yaml:"patches"`
		} `yaml:"tests"`
	}
	if err := yaml.Unmarshal(data, &keys); err != nil {
		return nil, fmt.Errorf("%s: %w", file, err)
	}
	for i, target := range keys.Targets {
		m.Targets[i].patchesKey = target.Patches.Kind != 0
	}
	if m.Tests != nil {
		m.Tests.patchesKey = keys.Tests.Patches.Kind != 0
	}
	if err := m.validate(file); err != nil {
		return nil, err
	}
	return m, nil
}

// checkTimeouts rejects a timeout that is not an integer, because the strict decode
// truncates a fraction; malformed YAML is left to the strict decode.
func checkTimeouts(data []byte, file string) error {
	var keys struct {
		Targets []struct {
			Timeout yaml.Node `yaml:"timeout"`
		} `yaml:"targets"`
		Tests struct {
			Timeout yaml.Node `yaml:"timeout"`
			Jobs    []struct {
				Timeout yaml.Node `yaml:"timeout"`
			} `yaml:"jobs"`
		} `yaml:"tests"`
	}
	if yaml.Unmarshal(data, &keys) != nil {
		return nil
	}
	nodes := []yaml.Node{keys.Tests.Timeout}
	fields := []string{"tests"}
	for i, job := range keys.Tests.Jobs {
		nodes = append(nodes, job.Timeout)
		fields = append(fields, fmt.Sprintf("tests.jobs[%d]", i))
	}
	for i, target := range keys.Targets {
		nodes = append(nodes, target.Timeout)
		fields = append(fields, fmt.Sprintf("targets[%d]", i))
	}
	for i, node := range nodes {
		if node.Kind == yaml.AliasNode {
			node = *node.Alias
		}
		tag := node.ShortTag()
		if node.Kind == 0 || node.Kind == yaml.ScalarNode &&
			(tag == "!!int" || tag == "!!null") {
			continue
		}
		return fmt.Errorf("%s: %s.timeout: must be an integer from 1 to 360 minutes",
			file, fields[i])
	}
	return nil
}
func (m *Manifest) validate(file string) error {
	bad := func(field, why string) error {
		return fmt.Errorf("%s: %s: %s", file, field, why)
	}
	if err := m.validateUpstream(bad); err != nil {
		return err
	}
	if m.Release.NotesLimit <= 200 {
		return bad("release.notes_limit", "must exceed 200")
	}
	for i, shared := range m.Shared {
		if !strings.HasPrefix(shared, "_shared/") || !safeRelative(shared) {
			return bad(fmt.Sprintf("shared[%d]", i), "must be under _shared/")
		}
		if _, err := path.Match(shared, ""); err != nil {
			return bad(fmt.Sprintf("shared[%d]", i), err.Error())
		}
	}
	if len(m.Release.Targets) == 0 {
		m.Release.Targets = []Destination{{Type: "self"}}
	}
	for i, dest := range m.Release.Targets {
		field := fmt.Sprintf("release.targets[%d]", i)
		switch dest.Type {
		case "self":
		case "repo":
			if dest.Repo == "" || strings.ContainsAny(dest.Repo, "/\\\n") ||
				dest.Repo == "." || dest.Repo == ".." {
				return bad(field+".repo", "required repository name without owner")
			}
		case "telegram":
			if strings.TrimSpace(dest.Chat) == "" {
				return bad(field+".chat", "required")
			}
		default:
			return bad(field+".type", "must be self, repo or telegram")
		}
	}
	if len(m.Targets) == 0 {
		return bad("targets", "at least one required")
	}
	seen := map[string]bool{}
	for i := range m.Targets {
		t := &m.Targets[i]
		field := fmt.Sprintf("targets[%d]", i)
		if !targetName.MatchString(t.Name) {
			return bad(field+".name", "invalid target name")
		}
		if seen[t.Name] {
			return bad(field+".name", "duplicate target name")
		}
		if t.Name == TestsName {
			return bad(field+".name", "tests is reserved for the tests section")
		}
		if strings.HasPrefix(t.Name, TestsPrefix) {
			return bad(field+".name", "the tests- prefix is reserved for tests.jobs")
		}
		seen[t.Name] = true
		if t.Runner == "" {
			t.Runner = "ubuntu-24.04"
		}
		if len(t.Deps) > 0 {
			return bad(field+".deps", "allowed only in tests")
		}
		if err := m.validateTarget(t, field, bad); err != nil {
			return err
		}
	}
	if t := m.Tests; t != nil {
		t.Name = TestsName
		if t.Runner == "" {
			t.Runner = "ubuntu-24.04"
		}
		if err := m.validateTarget(t, "tests", bad); err != nil {
			return err
		}
		if err := validateDeps(t, bad); err != nil {
			return err
		}
		if err := m.expandJobs(t, bad); err != nil {
			return err
		}
	}
	return nil
}

// expandJobs turns the jobs of a checked tests section into full tests jobs, which
// share everything but the name, the runner, the timeout, the image and the steps.
func (m *Manifest) expandJobs(t *Target, bad func(field, why string) error) error {
	names := map[string]bool{}
	for i, job := range t.Jobs {
		field := fmt.Sprintf("tests.jobs[%d]", i)
		if !targetName.MatchString(job.Name) {
			return bad(field+".name", "invalid job name")
		}
		if names[job.Name] {
			return bad(field+".name", "duplicate job name")
		}
		names[job.Name] = true
		full := *t
		full.Name, full.Steps, full.Jobs = TestsPrefix+job.Name, job.Steps, nil
		if job.Runner != "" {
			full.Runner = job.Runner
		}
		if job.Image != "" {
			full.Image = job.Image
		}
		if job.Host {
			if job.Image != "" {
				return bad(field+".host", "conflicts with image")
			}
			full.Image = ""
		}
		full.Timeout = job.Timeout
		if full.Timeout == 0 {
			full.Timeout = t.Timeout
		}
		if err := m.validateTarget(&full, field, bad); err != nil {
			return err
		}
		m.TestJobs = append(m.TestJobs, full)
	}
	return nil
}

// validateDeps checks the deps of the tests section that need no other recipe.
func validateDeps(t *Target, bad func(field, why string) error) error {
	pairs := map[[2]string]bool{}
	for i, dep := range t.Deps {
		field := fmt.Sprintf("tests.deps[%d]", i)
		if dep.Source == "" || strings.ContainsAny(dep.Source, "/\\\n") ||
			dep.Source == "." || dep.Source == ".." {
			return bad(field+".source", "required source directory name")
		}
		if !targetName.MatchString(dep.Target) || IsTests(dep.Target) {
			return bad(field+".target", "invalid target name")
		}
		pair := [2]string{dep.Source, dep.Target}
		if pairs[pair] {
			return bad(field, "duplicate dependency")
		}
		pairs[pair] = true
		globs := map[string]bool{}
		for j, glob := range dep.Assets {
			item := fmt.Sprintf("%s.assets[%d]", field, j)
			if glob == "" || strings.ContainsAny(glob, "/\\\n") {
				return bad(item, "required file name glob without path separators")
			}
			if _, err := path.Match(glob, ""); err != nil {
				return bad(item, err.Error())
			}
			if globs[glob] {
				return bad(item, "duplicate glob")
			}
			globs[glob] = true
		}
	}
	if len(t.Deps) == 0 || t.Cache == nil {
		return nil
	}
	// The cache is restored after the dependencies are built, so a path that covers
	// .graves/deps would overwrite their results.
	for j, p := range t.Cache.Paths {
		item := fmt.Sprintf("tests.cache.paths[%d]", j)
		if strings.ContainsAny(p, "\r\n") {
			return bad(item, "must be a literal path with deps")
		}
		if path.IsAbs(p) || strings.HasPrefix(p, "~") {
			continue
		}
		if !literalPath.MatchString(p) {
			return bad(item, "must be a literal path with deps")
		}
		switch clean := path.Clean(p); {
		case clean == ".." || strings.HasPrefix(clean, "../"):
			return bad(item, "must stay inside the repository with deps")
		case clean == "." || clean == ".graves" || clean == ".graves/deps" ||
			strings.HasPrefix(clean, ".graves/deps/"):
			return bad(item, "must not overlap .graves/deps")
		}
	}
	return nil
}
func (m *Manifest) validateUpstream(bad func(field, why string) error) error {
	if r := m.Upstream.Release; r != nil {
		if strings.TrimSpace(m.Upstream.URL) != "" || strings.TrimSpace(m.Upstream.Ref) != "" {
			return bad("upstream.release", "excludes upstream.url and upstream.ref")
		}
		if err := r.validate("upstream.release", bad); err != nil {
			return err
		}
		if m.Upstream.Version == "" {
			return bad("upstream.version", "required with upstream.release")
		}
	} else {
		if strings.TrimSpace(m.Upstream.URL) == "" {
			return bad("upstream.url", "required")
		}
		if strings.TrimSpace(m.Upstream.Ref) == "" {
			return bad("upstream.ref", "required")
		}
		switch ref := m.Upstream.Ref; {
		case IsCommitSHA(ref):
			if m.Upstream.Version == "" {
				return bad("upstream.version", "required when upstream.ref is a commit SHA")
			}
		case len(ref) == 40 && hexRef.MatchString(ref):
			return bad("upstream.ref", "commit SHA must be lowercase")
		case hexRef.MatchString(ref):
			return bad("upstream.ref", "short commit SHA, use all 40 hex characters")
		}
	}
	if m.Upstream.Version != "" && !releaseVersion.MatchString(m.Upstream.Version) {
		return bad("upstream.version", "must be X.Y.Z without v and leading zeros")
	}
	if m.Upstream.Patch == nil || *m.Upstream.Patch < 0 {
		return bad("upstream.patch", "required non-negative integer")
	}
	if width := m.Upstream.PatchWidth; width != nil {
		if *width < 1 || *width > 9 {
			return bad("upstream.patch_width", "must be from 1 to 9")
		}
		if len(strconv.Itoa(*m.Upstream.Patch)) > *width {
			return bad("upstream.patch_width", "too narrow for upstream.patch")
		}
	}
	return nil
}
func (m *Manifest) validateTarget(t *Target, field string,
	bad func(field, why string) error) error {
	if t.Timeout == 0 {
		t.Timeout = 22
	}
	// GitHub-hosted runners stop any job after 360 minutes.
	if t.Timeout < 1 || t.Timeout > 360 {
		return bad(field+".timeout", "must be from 1 to 360 minutes")
	}
	if m.Upstream.Release != nil && t.patchesKey {
		return bad(field+".patches", "not allowed with upstream.release")
	}
	for _, dir := range t.Patches {
		if !safeRelative(dir) {
			return bad(field+".patches", "paths must be relative")
		}
	}
	assets := map[string]bool{}
	for i, asset := range t.Downloads {
		item := fmt.Sprintf("%s.downloads[%d]", field, i)
		if err := asset.validate(item, bad); err != nil {
			return err
		}
		if assets[asset.Asset] {
			return bad(item+".asset", "duplicate asset name")
		}
		assets[asset.Asset] = true
	}
	names := map[string]bool{}
	for _, list := range []struct {
		field string
		names []string
	}{{"secrets", t.Secrets}, {"vars", t.Vars}} {
		for i, name := range list.names {
			item := fmt.Sprintf("%s.%s[%d]", field, list.field, i)
			if !envName.MatchString(name) || strings.HasPrefix(name, "GRAVES_") ||
				strings.HasPrefix(name, "GITHUB_") {
				return bad(item, "must match [A-Z][A-Z0-9_]* without GRAVES_ or GITHUB_ prefix")
			}
			if names[name] {
				return bad(item, "duplicate name in secrets and vars")
			}
			names[name] = true
		}
	}
	if t.Cache != nil {
		if len(t.Cache.Paths) == 0 || len(t.Cache.KeyFiles) == 0 {
			return bad(field+".cache", "paths and key_files are required")
		}
		for _, glob := range t.Cache.KeyFiles {
			if !safeRelative(glob) {
				return bad(field+".cache.key_files", "relative paths required")
			}
			if _, err := path.Match(glob, ""); err != nil {
				return bad(field+".cache.key_files", err.Error())
			}
		}
	}
	if len(t.Steps) == 0 {
		return bad(field+".steps", "at least one required")
	}
	for _, step := range t.Steps {
		if strings.TrimSpace(step) == "" {
			return bad(field+".steps", "empty step")
		}
	}
	return nil
}
func (a ReleaseAsset) validate(field string, bad func(field, why string) error) error {
	// Repo and tag go unescaped into GitHub API paths, so only URL-safe names pass.
	parts := strings.Split(a.Repo, "/")
	if len(parts) != 2 {
		return bad(field+".repo", "required owner/name")
	}
	for _, part := range parts {
		if !repoPart.MatchString(part) || part == "." || part == ".." {
			return bad(field+".repo", "required owner/name")
		}
	}
	if !releaseTag.MatchString(a.Tag) {
		return bad(field+".tag", "required tag of letters, digits, '.', '_', '+' and '-'")
	}
	if a.Asset == "" || strings.ContainsAny(a.Asset, "/\\\n") ||
		a.Asset == "." || a.Asset == ".." {
		return bad(field+".asset", "required file name without path separators")
	}
	if !sha256Hex.MatchString(a.SHA256) {
		return bad(field+".sha256", "must be 64 lowercase hex characters")
	}
	return nil
}
func safeRelative(s string) bool {
	return s != "" && !path.IsAbs(s) && !strings.Contains(s, "\\") &&
		s != "." && s != ".." && !strings.HasPrefix(s, "../") &&
		!strings.Contains(s, "/../") && !strings.HasSuffix(s, "/..")
}

// TargetByName finds a configured target, the tests section for TestsName or a job of
// tests.jobs by its tests-<name>.
func (m *Manifest) TargetByName(name string) (*Target, error) {
	if name == TestsName && m.Tests != nil {
		return m.Tests, nil
	}
	for i := range m.TestJobs {
		if m.TestJobs[i].Name == name {
			return &m.TestJobs[i], nil
		}
	}
	for i := range m.Targets {
		if m.Targets[i].Name == name {
			return &m.Targets[i], nil
		}
	}
	return nil, fmt.Errorf("unknown target %q", name)
}

// ResolveDeps checks the deps of the tests job of recipe name against the recipes
// under root and returns them in the declared order.
func (m *Manifest) ResolveDeps(root, name string) ([]Dependency, error) {
	if m.Tests == nil || len(m.Tests.Deps) == 0 {
		return nil, nil
	}
	file := filepath.Join(root, "sources", name, "build.yaml")
	bad := func(field, why string) error {
		return fmt.Errorf("%s: %s: %s", file, field, why)
	}
	deps := make([]Dependency, 0, len(m.Tests.Deps))
	secrets, vars := map[string]string{}, map[string]string{}
	for i, dep := range m.Tests.Deps {
		field := fmt.Sprintf("tests.deps[%d]", i)
		if dep.Source == name {
			return nil, bad(field+".source", "a recipe cannot depend on itself")
		}
		other, err := Load(filepath.Join(root, "sources", dep.Source, "build.yaml"))
		if errors.Is(err, fs.ErrNotExist) {
			return nil, bad(field+".source", "unknown source "+dep.Source)
		}
		if err != nil {
			return nil, fmt.Errorf("%s: %s.source: %w", file, field, err)
		}
		target, err := other.TargetByName(dep.Target)
		if err != nil {
			return nil, bad(field+".target", dep.Source+" has no target "+dep.Target)
		}
		if len(dep.Assets) == 0 && len(other.Targets) > 1 {
			return nil, bad(field+".assets", "required, "+dep.Source+" has several targets")
		}
		label := dep.Source + "/" + dep.Target
		for _, secret := range target.Secrets {
			if owner, ok := vars[secret]; ok {
				return nil, bad(field, fmt.Sprintf(
					"%s is a secret of %s and a variable of %s", secret, label, owner))
			}
			secrets[secret] = label
		}
		for _, variable := range target.Vars {
			if owner, ok := secrets[variable]; ok {
				return nil, bad(field, fmt.Sprintf(
					"%s is a secret of %s and a variable of %s", variable, owner, label))
			}
			vars[variable] = label
		}
		deps = append(deps, Dependency{Dep: dep, Manifest: other, Target: target})
	}
	return deps, nil
}
