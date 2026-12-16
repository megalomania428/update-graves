// cspell:ignore creatordate refname lstrip

// Package builder fetches upstream sources, executes steps and checks assets.
package builder

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	ci "github.com/megalomania428/go-lib-ci"
	"github.com/megalomania428/update-graves/golang/internal/manifest"
	"github.com/megalomania428/update-graves/golang/internal/selector"
)

// newGitHubClient lets tests replace the release reader.
var newGitHubClient = ci.NewGitHubClient

var assetDigest = regexp.MustCompile(`^sha256:([0-9a-f]{64})$`)

// CheckDepsToken fails in GitHub Actions when the target declares dependencies but
// RELEASES_TOKEN is empty, so that the failure precedes the first download.
func (b *Builder) CheckDepsToken() error {
	if len(b.Target.Deps) > 0 && os.Getenv("RELEASES_TOKEN") == "" &&
		os.Getenv("GITHUB_ACTIONS") == "true" {
		return fmt.Errorf("RELEASES_TOKEN is empty: the fetch step needs " +
			"secrets.BUNKER_RELEASES_TOKEN to read dependency releases")
	}
	return nil
}

// RemoveWork removes a work directory of dependency builds. A build may leave
// directories without the write permission, such as the module cache of Go, so a
// failed removal adds the permission of the owner to the directories and repeats.
func RemoveWork(dir string) error {
	if err := os.RemoveAll(dir); err == nil {
		return nil
	}
	_ = filepath.WalkDir(dir, func(file string, entry fs.DirEntry, _ error) error {
		if entry != nil && entry.IsDir() {
			if info, err := entry.Info(); err == nil {
				_ = os.Chmod(file, info.Mode().Perm()|0o700)
			}
		}
		return nil
	})
	return os.RemoveAll(dir)
}

// FetchDeps decides for every dependency of the tests job whether its assets come
// from the latest release or from a draft build, then downloads the assets or fetches
// the sources of the build; it needs network and RELEASES_TOKEN.
func (b *Builder) FetchDeps(ctx context.Context) error {
	if len(b.Target.Deps) == 0 {
		return nil
	}
	for _, dir := range []string{b.DepsDir(), b.depsWork()} {
		if err := RemoveWork(dir); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(b.DepsDir(), 0o755); err != nil {
		return err
	}
	deps, err := b.Manifest.ResolveDeps(b.Root, b.Name)
	if err != nil {
		return err
	}
	r := &resolver{b: b, token: os.Getenv("RELEASES_TOKEN"),
		clients: map[string]*ci.GitHubClient{}}
	if err := b.CheckDepsToken(); err != nil {
		return err
	}
	if r.token == "" {
		fmt.Println("deps: reading releases without a token")
	}
	parts := strings.Split(os.Getenv("GITHUB_REPOSITORY"), "/")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return fmt.Errorf("GITHUB_REPOSITORY must be owner/name")
	}
	r.owner = parts[0]
	for _, dep := range deps {
		if err := r.fetch(ctx, dep); err != nil {
			return err
		}
	}
	return nil
}

// depsWork returns the directory with the work directories of all dependency builds.
func (b *Builder) depsWork() string {
	return filepath.Join(b.Root, ".graves", "deps-work")
}

// depWork returns the work directory of one dependency build.
func (b *Builder) depWork(dep manifest.Dep) string {
	return filepath.Join(b.depsWork(), dep.Source, dep.Target)
}

// resolver reads the releases of the dependencies of one FetchDeps call.
type resolver struct {
	b       *Builder
	token   string
	owner   string
	clients map[string]*ci.GitHubClient
}

// choice is the decision for one dependency: a release to download or a draft build.
type choice struct {
	repo, tag string
	assets    []ci.Asset
	reason    string
}

// fetch decides, logs and prepares one dependency.
func (r *resolver) fetch(ctx context.Context, dependency manifest.Dependency) error {
	dep := dependency.Dep
	label := dep.Source + "/" + dep.Target
	c, err := r.decide(ctx, dependency)
	if err != nil {
		return fmt.Errorf("deps: %s: %w", label, err)
	}
	if c.tag != "" {
		names := make([]string, 0, len(c.assets))
		for _, asset := range c.assets {
			names = append(names, asset.Name)
		}
		fmt.Printf("deps: %s: download %s from %s: %s: unchanged since %s\n", label,
			c.tag, c.repo, strings.Join(names, ", "), c.tag)
		if err := r.download(ctx, dep, c); err != nil {
			return fmt.Errorf("deps: %s: %w", label, err)
		}
		return nil
	}
	fmt.Printf("deps: %s: build draft %s: %s\n", label,
		Version("draft", dependency.Manifest), c.reason)
	build := r.build(dependency)
	if err := build.Fetch(ctx); err != nil {
		return fmt.Errorf("deps: %s: %w", label, err)
	}
	return nil
}

// build returns the builder of a draft build of the dependency in its work directory.
func (r *resolver) build(dependency manifest.Dependency) *Builder {
	return &Builder{Root: r.b.Root, Name: dependency.Dep.Source, Mode: "draft",
		Manifest: dependency.Manifest, Target: dependency.Target,
		Work: r.b.depWork(dependency.Dep)}
}

// git runs git in the repository root and returns stdout, adding stderr to errors.
func (r *resolver) git(ctx context.Context, args ...string) (string, error) {
	var out, stderr bytes.Buffer
	err := ci.RunCommand(ctx, ci.WithCommand("git", args...),
		ci.WithCommandDir(r.b.Root), ci.WithCommandStdout(&out),
		ci.WithCommandStderr(&stderr))
	if err != nil {
		return "", fmt.Errorf("git %s: %w: %s", args[0], err,
			strings.TrimSpace(stderr.String()))
	}
	return out.String(), nil
}

// decide chooses the newest owned tag with a published release and compares the
// recipe with it; nothing but the tag, the release and git is read.
func (r *resolver) decide(ctx context.Context,
	dependency manifest.Dependency) (choice, error) {
	dep := dependency.Dep
	list, err := r.git(ctx, "for-each-ref", "--sort=-creatordate",
		"--format=%(refname:lstrip=2)", "refs/tags/"+dep.Source+"-v*")
	if err != nil {
		return choice{reason: fmt.Sprintf("cannot list %s-v* tags: %v", dep.Source,
			err)}, nil
	}
	var tags []string
	for _, tag := range strings.Split(list, "\n") {
		if strings.HasPrefix(tag, dep.Source+"-v") && manifest.IsReleaseTag(tag) {
			tags = append(tags, tag)
		}
	}
	if len(tags) == 0 {
		return choice{reason: "no " + dep.Source + "-v* tag"}, nil
	}
	repos := r.repositories(dependency.Manifest)
	for _, tag := range tags {
		commit, owned, err := r.owned(ctx, dep.Source, tag)
		if err != nil {
			return choice{}, err
		}
		if !owned {
			continue
		}
		for _, repo := range repos {
			release, err := r.findRelease(ctx, repo, tag)
			if err != nil {
				return choice{}, err
			}
			if release == nil || release.Draft || release.Prerelease ||
				len(release.Assets) == 0 {
				continue
			}
			return r.compare(ctx, dependency, repo, tag, commit, release.Assets)
		}
	}
	return choice{reason: "no published release with assets for " + dep.Source +
		"-v* tags"}, nil
}

// owned reports the commit of the tag, empty when it does not resolve locally, and
// whether the tag belongs to the source by the longest recipe prefix at that commit.
func (r *resolver) owned(ctx context.Context, source, tag string) (string, bool,
	error) {
	var names []string
	commit, err := r.git(ctx, "rev-parse", "--verify", tag+"^{commit}")
	if err != nil {
		commit = ""
		if names, err = selector.Discover(r.b.Root); err != nil {
			return "", false, nil
		}
	} else if names, err = r.recipes(ctx, strings.TrimSpace(commit)); err != nil {
		return "", false, err
	}
	owner, err := selector.FromTag(tag, names)
	return strings.TrimSpace(commit), err == nil && owner == source, nil
}

// recipes lists the recipes whose build.yaml is a regular file or a symbolic link at
// the commit.
func (r *resolver) recipes(ctx context.Context, commit string) ([]string, error) {
	out, err := r.git(ctx, "ls-tree", "-r", "-z", commit, "--", "sources")
	if err != nil {
		return nil, err
	}
	var names []string
	for _, line := range strings.Split(out, "\x00") {
		info, file, ok := strings.Cut(line, "\t")
		if !ok || !strings.HasPrefix(info, "100") && !strings.HasPrefix(info, "120000 ") {
			continue
		}
		parts := strings.Split(file, "/")
		if len(parts) == 3 && parts[0] == "sources" && parts[2] == "build.yaml" {
			names = append(names, parts[1])
		}
	}
	return names, nil
}

// repositories lists the release repositories of the dependency: self first, then
// the repo destinations in the declared order.
func (r *resolver) repositories(m *manifest.Manifest) []string {
	self := os.Getenv("GITHUB_REPOSITORY")
	var repos []string
	add := func(repo string) {
		if !slices.Contains(repos, repo) {
			repos = append(repos, repo)
		}
	}
	for _, dest := range m.Release.Targets {
		if dest.Type == "self" {
			add(self)
		}
	}
	for _, dest := range m.Release.Targets {
		if dest.Type == "repo" {
			add(r.owner + "/" + dest.Repo)
		}
	}
	return repos
}

// client returns the release reader of the repository, checking the repository on
// its first use.
func (r *resolver) client(ctx context.Context, repo string) (*ci.GitHubClient,
	error) {
	if c, ok := r.clients[repo]; ok {
		return c, nil
	}
	opts := []ci.GitHubOption{ci.WithGitHubRepo(repo)}
	if r.token == "" {
		opts = append(opts, ci.WithGitHubAnonymous(true))
	} else {
		opts = append(opts, ci.WithGitHubToken(r.token))
	}
	if api := os.Getenv("GITHUB_API_URL"); api != "" {
		opts = append(opts, ci.WithGitHubAPIBaseURL(api))
	}
	c, err := newGitHubClient(opts...)
	if err == nil {
		err = c.CheckRepository(ctx)
	}
	if err != nil {
		return nil, fmt.Errorf("repository %s: %w", repo, err)
	}
	r.clients[repo] = c
	return c, nil
}

// findRelease reads the release of the tag in the repository.
func (r *resolver) findRelease(ctx context.Context, repo, tag string) (*ci.Release,
	error) {
	c, err := r.client(ctx, repo)
	if err != nil {
		return nil, err
	}
	release, err := c.FindRelease(ctx, ci.WithReleaseTag(tag))
	if err != nil {
		return nil, fmt.Errorf("repository %s tag %s: %w", repo, tag, err)
	}
	return release, nil
}

// compare decides between the release of the tag and a draft build.
func (r *resolver) compare(ctx context.Context, dependency manifest.Dependency, repo,
	tag, commit string, assets []ci.Asset) (choice, error) {
	dep := dependency.Dep
	if commit == "" {
		return choice{reason: "tag " + tag + " does not resolve to a commit"}, nil
	}
	pathspec := []string{"sources/" + dep.Source + "/"}
	for _, shared := range dependency.Manifest.Shared {
		pathspec = append(pathspec, ":(glob)"+shared)
	}
	out, err := r.git(ctx, append([]string{"diff", "--name-only", "--no-renames", commit,
		"HEAD", "--"}, pathspec...)...)
	if err != nil {
		return choice{}, err
	}
	if changed := strings.Fields(out); len(changed) > 0 {
		return choice{reason: fmt.Sprintf(
			"%d files changed under sources/%s/ or its shared since %s", len(changed),
			dep.Source, tag)}, nil
	}
	chosen, err := pick(assets, dep.Assets)
	if err != nil {
		return choice{}, fmt.Errorf("%s in %s: %w", tag, repo, err)
	}
	if len(chosen) == 0 {
		return choice{reason: fmt.Sprintf("%s in %s has no assets of %s", tag, repo,
			dep.Target)}, nil
	}
	return choice{repo: repo, tag: tag, assets: chosen}, nil
}

// pick selects the assets that match any glob, or all of them without globs. Globs
// that match nothing are an error unless no glob matches, which selects nothing.
func pick(assets []ci.Asset, globs []string) ([]ci.Asset, error) {
	if len(globs) == 0 {
		return assets, nil
	}
	var chosen []ci.Asset
	for _, asset := range assets {
		if matchesAny(globs, asset.Name) {
			chosen = append(chosen, asset)
		}
	}
	if len(chosen) == 0 {
		return nil, nil
	}
	for _, glob := range globs {
		if !slices.ContainsFunc(assets, func(a ci.Asset) bool {
			ok, _ := path.Match(glob, a.Name)
			return ok
		}) {
			return nil, fmt.Errorf("no asset matches %s", glob)
		}
	}
	return chosen, nil
}

func matchesAny(globs []string, name string) bool {
	return slices.ContainsFunc(globs, func(glob string) bool {
		ok, _ := path.Match(glob, name)
		return ok
	})
}

// download stores the chosen assets of the release in the results directory of the
// dependency after checking the SHA256 digest of GitHub.
func (r *resolver) download(ctx context.Context, dep manifest.Dep, c choice) error {
	for _, asset := range c.assets {
		if !safeAssetName(asset.Name) {
			return fmt.Errorf("%s release %s asset %s: unsafe asset name", c.repo,
				c.tag, asset.Name)
		}
		if !assetDigest.MatchString(asset.Digest) {
			return fmt.Errorf("%s release %s asset %s: no sha256 digest", c.repo, c.tag,
				asset.Name)
		}
	}
	dir := filepath.Join(r.b.DepsDir(), dep.Source, dep.Target)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	ciMode := true
	for _, asset := range c.assets {
		file, err := fetchRelease(ctx, ci.FetchOptions{Repo: c.repo, Tag: c.tag,
			AssetName: asset.Name, DestDir: dir, FileMode: 0o644, Token: r.token,
			APIBaseURL: os.Getenv("GITHUB_API_URL"), CIMode: &ciMode})
		if err != nil {
			return fmt.Errorf("%s release %s asset %s: %w", c.repo, c.tag, asset.Name, err)
		}
		sum, err := fileSHA256(file)
		if err != nil {
			return err
		}
		if want := assetDigest.FindStringSubmatch(asset.Digest)[1]; sum != want {
			if err := os.Remove(file); err != nil {
				return err
			}
			return fmt.Errorf("%s release %s asset %s: sha256 %s, digest %s", c.repo,
				c.tag, asset.Name, sum, want)
		}
	}
	return nil
}

// safeAssetName reports whether the name is a plain file name that cannot leave the
// results directory of the dependency.
func safeAssetName(name string) bool {
	return name != "" && name != "." && name != ".." &&
		name == filepath.Base(name) && name == path.Base(name) &&
		!strings.ContainsAny(name, `/\`)
}

// BuildDeps builds the dependencies prepared by FetchDeps with their secrets and
// variables and leaves only their filtered outputs.
func (b *Builder) BuildDeps(ctx context.Context) (err error) {
	if len(b.Target.Deps) == 0 {
		return nil
	}
	defer func() {
		if rmErr := RemoveWork(b.depsWork()); err == nil {
			err = rmErr
		}
	}()
	deps, err := b.Manifest.ResolveDeps(b.Root, b.Name)
	if err != nil {
		return err
	}
	var all []string
	for _, dep := range deps {
		all = append(all, dep.Target.Secrets...)
		all = append(all, dep.Target.Vars...)
	}
	for _, dep := range deps {
		work := b.depWork(dep.Dep)
		if _, err := os.Stat(work); errors.Is(err, fs.ErrNotExist) {
			continue
		}
		own := append(slices.Clone(dep.Target.Secrets), dep.Target.Vars...)
		unset := slices.DeleteFunc(slices.Clone(all), func(name string) bool {
			return slices.Contains(own, name)
		})
		slices.Sort(unset)
		build := &Builder{Root: b.Root, Name: dep.Dep.Source, Mode: "draft",
			Manifest: dep.Manifest, Target: dep.Target, Work: work,
			Unset: slices.Compact(unset)}
		err := b.buildDep(ctx, build, dep.Dep)
		if rmErr := RemoveWork(work); err == nil {
			err = rmErr
		}
		if err != nil {
			return fmt.Errorf("deps: %s/%s: %w", dep.Dep.Source, dep.Dep.Target, err)
		}
	}
	return nil
}

// buildDep runs one dependency build and moves its filtered outputs into the results.
func (b *Builder) buildDep(ctx context.Context, build *Builder, dep manifest.Dep) error {
	if err := build.Build(ctx); err != nil {
		return err
	}
	entries, err := os.ReadDir(build.WorkDir("out"))
	if err != nil {
		return err
	}
	var names []string
	for _, entry := range entries {
		if len(dep.Assets) == 0 || matchesAny(dep.Assets, entry.Name()) {
			names = append(names, entry.Name())
		}
	}
	for _, glob := range dep.Assets {
		if !slices.ContainsFunc(entries, func(e os.DirEntry) bool {
			ok, _ := path.Match(glob, e.Name())
			return ok
		}) {
			return fmt.Errorf("no output file matches %s", glob)
		}
	}
	dir := filepath.Join(b.DepsDir(), dep.Source, dep.Target)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	for _, name := range names {
		if err := os.Rename(filepath.Join(build.WorkDir("out"), name),
			filepath.Join(dir, name)); err != nil {
			return err
		}
		info, err := os.Lstat(filepath.Join(dir, name))
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			continue
		}
		if err := os.Chmod(filepath.Join(dir, name), 0o644); err != nil {
			return err
		}
	}
	fmt.Printf("deps: %s/%s: built %s\n", dep.Source, dep.Target,
		strings.Join(names, ", "))
	return nil
}
