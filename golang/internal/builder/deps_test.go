// cspell:ignore gpgsign creatordate
package builder

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"

	ci "github.com/megalomania428/go-lib-ci"
	"github.com/megalomania428/update-graves/golang/internal/manifest"
)

const selfRepo = "owner/update-graves"

type fakeAsset struct {
	name, body, digest string
	noDigest           bool
}

type fakeRelease struct {
	draft, prerelease bool
	assets            []fakeAsset
}

// fakeGitHub serves repository checks, releases by tag and asset downloads.
type fakeGitHub struct {
	server   *httptest.Server
	mu       sync.Mutex
	repos    map[string]int
	tags     map[string]int
	releases map[string]map[string]fakeRelease
	requests []string
	auth     []string
}

func newFakeGitHub(t *testing.T) *fakeGitHub {
	t.Helper()
	f := &fakeGitHub{repos: map[string]int{}, tags: map[string]int{},
		releases: map[string]map[string]fakeRelease{}}
	f.server = httptest.NewServer(http.HandlerFunc(f.serve))
	t.Cleanup(f.server.Close)
	return f
}

func (f *fakeGitHub) serve(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	path := r.URL.Path
	f.requests = append(f.requests, path)
	f.auth = append(f.auth, r.Header.Get("Authorization"))
	if rest, ok := strings.CutPrefix(path, "/download/"); ok {
		parts := strings.SplitN(rest, "/", 4)
		release := f.releases[parts[0]+"/"+parts[1]][parts[2]]
		for _, asset := range release.assets {
			if asset.name == parts[3] {
				_, _ = io.WriteString(w, asset.body)
				return
			}
		}
		http.NotFound(w, r)
		return
	}
	rest, ok := strings.CutPrefix(path, "/repos/")
	if !ok {
		http.NotFound(w, r)
		return
	}
	parts := strings.SplitN(rest, "/", 5)
	repo := parts[0] + "/" + parts[1]
	if len(parts) == 2 {
		if status := f.repos[repo]; status != 0 {
			http.Error(w, `{"message":"repository status"}`, status)
			return
		}
		_, _ = io.WriteString(w, `{}`)
		return
	}
	tag := parts[len(parts)-1]
	if status := f.tags[repo+"/"+tag]; status != 0 {
		http.Error(w, `{"message":"tag status"}`, status)
		return
	}
	release, ok := f.releases[repo][tag]
	if !ok {
		http.NotFound(w, r)
		return
	}
	var assets []string
	for i, asset := range release.assets {
		digest := ""
		switch {
		case asset.noDigest:
		case asset.digest != "":
			digest = fmt.Sprintf(`,"digest":%q`, asset.digest)
		default:
			digest = fmt.Sprintf(`,"digest":"sha256:%s"`, sha256Hex(asset.body))
		}
		assets = append(assets, fmt.Sprintf(
			`{"id":%d,"name":%q,"url":"%s/download/%s/%s/%s"%s}`,
			i+1, asset.name, f.server.URL, repo, tag, asset.name, digest))
	}
	_, _ = fmt.Fprintf(w, `{"id":1,"tag_name":%q,"draft":%t,"prerelease":%t,"assets":[%s]}`,
		tag, release.draft, release.prerelease, strings.Join(assets, ","))
}

// publish adds a final release with the assets to the repository.
func (f *fakeGitHub) publish(repo, tag string, names ...string) {
	var assets []fakeAsset
	for _, name := range names {
		assets = append(assets, fakeAsset{name: name, body: "content of " + name})
	}
	f.add(repo, tag, fakeRelease{assets: assets})
}

func (f *fakeGitHub) add(repo, tag string, release fakeRelease) {
	if f.releases[repo] == nil {
		f.releases[repo] = map[string]fakeRelease{}
	}
	f.releases[repo][tag] = release
}

func (f *fakeGitHub) count(path string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return strings.Count("\n"+strings.Join(f.requests, "\n")+"\n", "\n"+path+"\n")
}

// depsEnv is a repository with recipes, tags, a fake GitHub and a local upstream.
type depsEnv struct {
	t        *testing.T
	root     string
	upstream string
	gh       *fakeGitHub
	shared   string
}

func newDepsEnv(t *testing.T) *depsEnv {
	t.Helper()
	original, originalFetch := newGitHubClient, fetchRelease
	newGitHubClient = func(opts ...ci.GitHubOption) (*ci.GitHubClient, error) {
		return original(append(opts, ci.WithGitHubBackoff(ci.BackoffOptions{
			MaxRetriesTime: -1}), ci.WithGitHubStderr(io.Discard))...)
	}
	fetchRelease = func(ctx context.Context, opts ci.FetchOptions) (string, error) {
		opts.MaxRetriesTime, opts.StallTimeout, opts.NoProgressBar = -1, -1, true
		return originalFetch(ctx, opts)
	}
	t.Cleanup(func() { newGitHubClient, fetchRelease = original, originalFetch })
	e := &depsEnv{t: t, root: t.TempDir(), upstream: t.TempDir(), gh: newFakeGitHub(t),
		shared: "_shared/pi"}
	e.git(e.upstream, nil, "init", "-q", "-b", "master")
	writeFile(t, filepath.Join(e.upstream, "file"), "upstream\n")
	e.git(e.upstream, nil, "add", ".")
	e.git(e.upstream, nil, "commit", "-qm", "upstream")
	e.git(e.root, nil, "init", "-q", "-b", "master")
	t.Setenv("GITHUB_REPOSITORY", selfRepo)
	t.Setenv("GITHUB_API_URL", e.gh.server.URL)
	t.Setenv("RELEASES_TOKEN", "token")
	t.Setenv("GITHUB_ACTIONS", "")
	t.Setenv("GITHUB_RUN_NUMBER", "")
	t.Setenv("GITHUB_RUN_ATTEMPT", "")
	return e
}

func (e *depsEnv) git(dir string, env []string, args ...string) string {
	e.t.Helper()
	cmd := exec.Command("git", append([]string{"-c", "user.name=Test", "-c",
		"user.email=test@example.test", "-c", "commit.gpgsign=false", "-c",
		"tag.gpgsign=false"}, args...)...)
	cmd.Dir, cmd.Env = dir, append(os.Environ(), env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		e.t.Fatalf("git %v: %v\n%s", args, err, out)
	}
	return strings.TrimSpace(string(out))
}

func (e *depsEnv) write(name, data string) {
	e.t.Helper()
	file := filepath.Join(e.root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		e.t.Fatal(err)
	}
	writeFile(e.t, file, data)
}

func (e *depsEnv) commit(message string) {
	e.t.Helper()
	e.git(e.root, nil, "add", "-A")
	e.git(e.root, nil, "commit", "-qm", message, "--allow-empty")
}

// tag makes an annotated tag whose creation date is the given day of January 2026.
func (e *depsEnv) tag(name string, day int) {
	e.t.Helper()
	e.git(e.root, []string{fmt.Sprintf("GIT_COMMITTER_DATE=2026-01-%02dT10:00:00Z", day)},
		"tag", "-a", "-m", name, name)
}

// treeTag makes an annotated tag of a tree, which never resolves to a commit.
func (e *depsEnv) treeTag(name string, day int) {
	e.t.Helper()
	e.git(e.root, []string{fmt.Sprintf("GIT_COMMITTER_DATE=2026-01-%02dT10:00:00Z", day)},
		"tag", "-a", "-m", name, name, "HEAD^{tree}")
}

// lostTag makes a lightweight tag of a blob whose object file is then deleted.
func (e *depsEnv) lostTag(name string) {
	e.t.Helper()
	file := filepath.Join(e.t.TempDir(), "lost")
	writeFile(e.t, file, "lost "+name+"\n")
	blob := e.git(e.root, nil, "hash-object", "-w", file)
	e.git(e.root, nil, "tag", name, blob)
	if err := os.Remove(filepath.Join(e.root, ".git", "objects", blob[:2],
		blob[2:])); err != nil {
		e.t.Fatal(err)
	}
}

// recipe returns a recipe with one target npm whose build writes the pi tarball.
func (e *depsEnv) recipe(targets, extra string, steps ...string) string {
	if len(steps) == 0 {
		steps = []string{`printf one >"$GRAVES_OUT_DIR/pi-$GRAVES_FILE_VERSION.tgz"`}
	}
	data, _ := json.Marshal(steps)
	return "upstream: {url: " + strconv.Quote(e.upstream) +
		", ref: master, version: 1.0.0, patch: 0}\nshared: [" + e.shared + "]\n" +
		extra + "targets:\n  - name: npm\n" + targets + "    steps: " + string(data) +
		"\n"
}

func appRecipe(upstream, deps string) string {
	return "upstream: {url: " + strconv.Quote(upstream) +
		", ref: master, patch: 0}\ntests:\n  steps: [echo ok]\n  deps:\n" + deps +
		"targets:\n  - name: t1\n    steps: [echo ok]\n"
}

const piDep = "    - {source: pi, target: npm}\n"

// base writes the app and the pi recipes, a shared file and an unrelated recipe.
func (e *depsEnv) base(deps string) {
	e.write("sources/app/build.yaml", appRecipe(e.upstream, deps))
	e.write("sources/pi/build.yaml", e.recipe("", ""))
	e.write("sources/pi-web/build.yaml", e.recipe("", ""))
	e.write("_shared/pi/lib", "shared\n")
	e.commit("base")
}

func (e *depsEnv) builder(name string) *Builder {
	e.t.Helper()
	m, err := manifest.Load(filepath.Join(e.root, "sources", name, "build.yaml"))
	if err != nil {
		e.t.Fatal(err)
	}
	return &Builder{Root: e.root, Name: name, Mode: "draft", Manifest: m, Target: m.Tests}
}

// files lists the names in the results directory of a dependency.
func (e *depsEnv) files(source, target string) []string {
	e.t.Helper()
	entries, err := os.ReadDir(filepath.Join(e.root, ".graves", "deps", source, target))
	if err != nil && !os.IsNotExist(err) {
		e.t.Fatal(err)
	}
	var names []string
	for _, entry := range entries {
		names = append(names, entry.Name())
	}
	return names
}

func (e *depsEnv) exists(parts ...string) bool {
	_, err := os.Stat(filepath.Join(append([]string{e.root}, parts...)...))
	return err == nil
}

func captureStdout(t *testing.T, run func()) string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	original := os.Stdout
	os.Stdout = w
	done := make(chan string)
	go func() {
		data, _ := io.ReadAll(r)
		done <- string(data)
	}()
	defer func() { os.Stdout = original }()
	run()
	_ = w.Close()
	return <-done
}

// unsafeAsset publishes a release of pi-v1 with a safe asset and one named name.
func unsafeAsset(name string) func(e *depsEnv) {
	return func(e *depsEnv) {
		e.tag("pi-v1", 1)
		e.gh.add(selfRepo, "pi-v1", fakeRelease{assets: []fakeAsset{
			{name: "ok.tgz", body: "ok"}, {name: name, body: "evil"}}})
	}
}

func unsafeError(name string) string {
	return selfRepo + " release pi-v1 asset " + name + ": unsafe asset name"
}

// noUnsafeFiles checks that nothing was created or requested for the release.
func noUnsafeFiles(t *testing.T, e *depsEnv) {
	t.Helper()
	if e.exists(".graves", "deps", "pi") || e.exists(".graves", "deps", "escape.tgz") ||
		e.exists("escape.tgz") || e.exists(".graves", "escape.tgz") {
		t.Error("a file or directory was created for an unsafe asset")
	}
	if n := e.gh.count("/download/" + selfRepo + "/pi-v1/ok.tgz"); n != 0 {
		t.Errorf("%d download requests before the unsafe name was found", n)
	}
}

func TestBuilder_FetchDeps(t *testing.T) {
	tests := []struct {
		name    string
		deps    string
		setup   func(e *depsEnv)
		env     map[string]string
		log     []string
		files   []string
		work    bool
		wantErr string
		check   func(t *testing.T, e *depsEnv)
	}{
		{name: "no tags", log: []string{"deps: pi/npm: build draft 1.0.0-p0.dev.0.0",
			"no pi-v* tag"}, work: true},
		{name: "tag without release", setup: func(e *depsEnv) { e.tag("pi-v1", 1) },
			log: []string{"build draft",
				"no published release with assets for pi-v* tags"}, work: true},
		{name: "draft release", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{draft: true,
				assets: []fakeAsset{{name: "pi-1.tgz", body: "x"}}})
		}, log: []string{"build draft", "no published release"}, work: true},
		{name: "prerelease", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{prerelease: true,
				assets: []fakeAsset{{name: "pi-1.tgz", body: "x"}}})
		}, log: []string{"build draft", "no published release"}, work: true},
		{name: "release without assets", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{})
		}, log: []string{"build draft", "no published release"}, work: true},
		{name: "download", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz", "notes.txt")
		}, log: []string{"deps: pi/npm: download pi-v1 from " + selfRepo + ": pi-1.tgz, " +
			"notes.txt: unchanged since pi-v1\n"}, files: []string{"notes.txt", "pi-1.tgz"}},
		{name: "assets filter", deps: "    - {source: pi, target: npm, assets: ['*.tgz']}\n",
			setup: func(e *depsEnv) {
				e.tag("pi-v1", 1)
				e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz", "notes.txt")
			}, log: []string{"download pi-v1 from " + selfRepo +
				": pi-1.tgz: unchanged since pi-v1\n"},
			files: []string{"pi-1.tgz"}, check: func(t *testing.T, e *depsEnv) {
				if e.gh.count("/download/"+selfRepo+"/pi-v1/notes.txt") != 0 {
					t.Error("an asset outside assets was downloaded")
				}
			}},
		{name: "new tag without release, old with", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.tag("pi-v2", 2)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
		}, log: []string{"download pi-v1"}, files: []string{"pi-1.tgz"}},
		{name: "tags of longer recipe names", setup: func(e *depsEnv) {
			e.write("sources/pi-v2/build.yaml", e.recipe("", ""))
			e.commit("pi-v2")
			e.tag("pi-v1", 1)
			e.tag("pi-v2-v1", 3)
			e.tag("pi-web-v1", 4)
			if err := os.RemoveAll(filepath.Join(e.root, "sources", "pi-v2")); err != nil {
				t.Fatal(err)
			}
			e.commit("remove pi-v2")
			for _, tag := range []string{"pi-v1", "pi-v2-v1", "pi-web-v1"} {
				e.gh.publish(selfRepo, tag, tag+".tgz")
			}
		}, log: []string{"download pi-v1 from"}, files: []string{"pi-v1.tgz"}},
		{name: "newest tag does not resolve to a commit", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.treeTag("pi-v3", 5)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.gh.publish(selfRepo, "pi-v3", "pi-3.tgz")
		}, log: []string{"build draft", "tag pi-v3 does not resolve to a commit"},
			work: true},
		{name: "older tag does not resolve to a commit", setup: func(e *depsEnv) {
			e.treeTag("pi-v1", 1)
			e.tag("pi-v2", 2)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.gh.publish(selfRepo, "pi-v2", "pi-2.tgz")
		}, log: []string{"download pi-v2"}, files: []string{"pi-2.tgz"}},
		{name: "unresolved tag of an existing longer recipe", setup: func(e *depsEnv) {
			e.write("sources/pi-v2/build.yaml", e.recipe("", ""))
			e.commit("pi-v2")
			e.tag("pi-v1", 1)
			e.treeTag("pi-v2-v1", 2)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.gh.publish(selfRepo, "pi-v2-v1", "pi-2.tgz")
		}, log: []string{"download pi-v1"}, files: []string{"pi-1.tgz"}},
		{name: "recipe renamed after the tag", setup: func(e *depsEnv) {
			if err := os.Rename(filepath.Join(e.root, "sources", "pi"),
				filepath.Join(e.root, "sources", "old-pi")); err != nil {
				t.Fatal(err)
			}
			e.commit("old name")
			e.tag("pi-v1", 1)
			e.write("sources/pi/build.yaml", e.recipe("", ""))
			e.commit("new name")
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
		}, log: []string{"build draft", "no published release"}, work: true},
		{name: "newer creatordate sorts lower by name", setup: func(e *depsEnv) {
			e.tag("pi-v1.0", 1)
			e.tag("pi-v0.9", 2)
			e.gh.publish(selfRepo, "pi-v1.0", "pi-1.0.tgz")
			e.gh.publish(selfRepo, "pi-v0.9", "pi-0.9.tgz")
		}, log: []string{"download pi-v0.9 from"}, files: []string{"pi-0.9.tgz"}},
		{name: "longer recipe with a symbolic link build.yaml", setup: func(e *depsEnv) {
			e.write("sources/pi-v2/real.yaml", e.recipe("", ""))
			if err := os.Symlink("real.yaml", filepath.Join(e.root, "sources", "pi-v2",
				"build.yaml")); err != nil {
				t.Fatal(err)
			}
			e.commit("pi-v2 by a link")
			e.tag("pi-v1", 1)
			e.tag("pi-v2-v1", 3)
			if err := os.RemoveAll(filepath.Join(e.root, "sources", "pi-v2")); err != nil {
				t.Fatal(err)
			}
			e.commit("remove pi-v2")
			for _, tag := range []string{"pi-v1", "pi-v2-v1"} {
				e.gh.publish(selfRepo, tag, tag+".tgz")
			}
		}, log: []string{"download pi-v1 from"}, files: []string{"pi-v1.tgz"}},
		{name: "tag with a lost object", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.lostTag("pi-v9")
		}, log: []string{"deps: pi/npm: build draft", "cannot list pi-v* tags: git " +
			"for-each-ref"}, work: true},
		{name: "tag with a hash is skipped", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.tag("pi-v1#x", 2)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.gh.publish(selfRepo, "pi-v1#x", "pi-x.tgz")
		}, log: []string{"download pi-v1 from"}, files: []string{"pi-1.tgz"},
			check: func(t *testing.T, e *depsEnv) {
				for _, request := range e.gh.requests {
					if strings.Contains(request, "#") {
						t.Errorf("request %q reads a tag that is not a release tag", request)
					}
				}
			}},
		{name: "tag with a unicode space is skipped", setup: func(e *depsEnv) {
			e.tag("pi-v1\u00a0x", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
		}, log: []string{"build draft", "no pi-v* tag"}, work: true},
		{name: "assets match nothing", deps: "    - {source: pi, target: npm, " +
			"assets: ['*.zip']}\n", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
		}, log: []string{"build draft", "pi-v1 in " + selfRepo + " has no assets of npm"},
			work: true},
		{name: "assets partial match", deps: "    - {source: pi, target: npm, " +
			"assets: ['*.tgz', '*.zip']}\n", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
		}, wantErr: "no asset matches *.zip"},
		{name: "recipe changed", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.write("sources/pi/patches/001.patch", "patch\n")
			e.commit("change pi")
		}, log: []string{"build draft",
			"1 files changed under sources/pi/ or its shared since pi-v1"}, work: true},
		{name: "shared changed", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.write("_shared/pi/lib", "changed\n")
			e.commit("change shared")
		}, log: []string{"build draft", "1 files changed"}, work: true},
		{name: "deep shared changed", setup: func(e *depsEnv) {
			e.shared = "_shared/pi/**"
			e.write("sources/pi/build.yaml", e.recipe("", ""))
			e.write("_shared/pi/sub/deep", "shared\n")
			e.commit("deep")
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.write("_shared/pi/sub/deep", "changed\n")
			e.commit("change deep")
		}, log: []string{"build draft", "1 files changed"}, work: true},
		{name: "unrelated changes", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			e.write("sources/app/extra", "changed\n")
			e.write("sources/pi-web/extra", "changed\n")
			e.write("_shared/other/lib", "changed\n")
			e.commit("unrelated")
		}, log: []string{"download pi-v1"}, files: []string{"pi-1.tgz"}},
		{name: "release in a repo destination", setup: func(e *depsEnv) {
			e.write("sources/pi/build.yaml", e.recipe("", "release:\n  targets:\n"+
				"    - {type: telegram, chat: '@x'}\n    - {type: repo, repo: private}\n"))
			e.commit("repo destination")
			e.tag("pi-v1", 1)
			e.gh.publish("owner/private", "pi-v1", "pi-1.tgz")
		}, log: []string{"download pi-v1 from owner/private"}, files: []string{"pi-1.tgz"},
			check: func(t *testing.T, e *depsEnv) {
				if e.gh.count("/repos/"+selfRepo) != 0 {
					t.Error("self was read without being a destination")
				}
			}},
		{name: "self after repo wins", setup: func(e *depsEnv) {
			e.write("sources/pi/build.yaml", e.recipe("", "release:\n  targets:\n"+
				"    - {type: repo, repo: private}\n    - {type: self}\n"))
			e.commit("destinations")
			e.tag("pi-v1", 1)
			e.gh.publish("owner/private", "pi-v1", "pi-private.tgz")
			e.gh.publish(selfRepo, "pi-v1", "pi-self.tgz")
		}, log: []string{"download pi-v1 from " + selfRepo}, files: []string{"pi-self.tgz"}},
		{name: "repos in the declared order", setup: func(e *depsEnv) {
			e.write("sources/pi/build.yaml", e.recipe("", "release:\n  targets:\n"+
				"    - {type: repo, repo: second}\n    - {type: repo, repo: first}\n"))
			e.commit("destinations")
			e.tag("pi-v1", 1)
			e.gh.publish("owner/first", "pi-v1", "pi-first.tgz")
			e.gh.publish("owner/second", "pi-v1", "pi-second.tgz")
		}, log: []string{"download pi-v1 from owner/second"},
			files: []string{"pi-second.tgz"}},
		{name: "release only in the second repo", setup: func(e *depsEnv) {
			e.write("sources/pi/build.yaml", e.recipe("", "release:\n  targets:\n"+
				"    - {type: repo, repo: second}\n    - {type: repo, repo: first}\n"))
			e.commit("destinations")
			e.tag("pi-v1", 1)
			e.gh.publish("owner/first", "pi-v1", "pi-first.tgz")
		}, log: []string{"download pi-v1 from owner/first"},
			files: []string{"pi-first.tgz"}},
		{name: "repository not found", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.repos[selfRepo] = 404
		}, wantErr: "deps: pi/npm: repository " + selfRepo},
		{name: "repository forbidden", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.repos[selfRepo] = 403
		}, wantErr: "deps: pi/npm: repository " + selfRepo},
		{name: "release lookup forbidden", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.tags[selfRepo+"/pi-v1"] = 403
		}, wantErr: "deps: pi/npm: repository " + selfRepo + " tag pi-v1"},
		{name: "release lookup fails", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.tags[selfRepo+"/pi-v1"] = 500
		}, wantErr: "deps: pi/npm: repository " + selfRepo + " tag pi-v1"},
		{name: "one repository check", deps: piDep + "    - {source: lib, target: npm}\n",
			setup: func(e *depsEnv) {
				e.write("sources/lib/build.yaml", e.recipe("", ""))
				e.commit("lib")
				e.tag("pi-v1", 1)
				e.tag("pi-v2", 2)
				e.tag("lib-v1", 3)
				e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
				e.gh.publish(selfRepo, "lib-v1", "lib-1.tgz")
			}, log: []string{"deps: pi/npm: download pi-v1", "deps: lib/npm: download lib-v1"},
			files: []string{"pi-1.tgz"}, check: func(t *testing.T, e *depsEnv) {
				if got := e.gh.count("/repos/" + selfRepo); got != 1 {
					t.Errorf("repository read %d times", got)
				}
				if !reflect.DeepEqual(e.files("lib", "npm"), []string{"lib-1.tgz"}) {
					t.Errorf("lib results: %v", e.files("lib", "npm"))
				}
			}},
		{name: "asset without digest", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{
				assets: []fakeAsset{{name: "pi-1.tgz", body: "x", noDigest: true}}})
		}, wantErr: selfRepo + " release pi-v1 asset pi-1.tgz: no sha256 digest"},
		{name: "foreign digest", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{
				assets: []fakeAsset{{name: "pi-1.tgz", body: "x", digest: "md5:abc"}}})
		}, wantErr: "pi-1.tgz: no sha256 digest"},
		{name: "uppercase digest", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{assets: []fakeAsset{{name: "pi-1.tgz",
				body: "x", digest: "sha256:" + strings.ToUpper(sha256Hex("x"))}}})
		}, wantErr: "pi-1.tgz: no sha256 digest"},
		{name: "digest of another content", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.add(selfRepo, "pi-v1", fakeRelease{assets: []fakeAsset{{name: "pi-1.tgz",
				body: "x", digest: "sha256:" + strings.Repeat("0", 64)}}})
		}, wantErr: "digest mismatch", check: func(t *testing.T, e *depsEnv) {
			if len(e.files("pi", "npm")) != 0 {
				t.Errorf("mismatching file was kept: %v", e.files("pi", "npm"))
			}
		}},
		{name: "token is empty in Actions", env: map[string]string{"RELEASES_TOKEN": "",
			"GITHUB_ACTIONS": "true"}, setup: func(e *depsEnv) { e.tag("pi-v1", 1) },
			wantErr: "RELEASES_TOKEN is empty: the fetch step needs " +
				"secrets.BUNKER_RELEASES_TOKEN to read dependency releases"},
		{name: "anonymous outside Actions", env: map[string]string{"RELEASES_TOKEN": ""},
			setup: func(e *depsEnv) {
				e.tag("pi-v1", 1)
				e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
			}, log: []string{"deps: reading releases without a token", "download pi-v1"},
			files: []string{"pi-1.tgz"}, check: func(t *testing.T, e *depsEnv) {
				for _, auth := range e.gh.auth {
					if auth != "" {
						t.Errorf("anonymous request carries %q", auth)
					}
				}
			}},
		{name: "token is sent", setup: func(e *depsEnv) {
			e.tag("pi-v1", 1)
			e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
		}, log: []string{"download pi-v1"}, files: []string{"pi-1.tgz"},
			check: func(t *testing.T, e *depsEnv) {
				if len(e.gh.auth) == 0 {
					t.Fatal("no requests")
				}
				for _, auth := range e.gh.auth {
					if auth != "Bearer token" {
						t.Errorf("request carries %q", auth)
					}
				}
			}},
		{name: "repository variable is empty", env: map[string]string{
			"GITHUB_REPOSITORY": ""}, wantErr: "GITHUB_REPOSITORY must be owner/name"},
		{name: "repository variable has no owner", env: map[string]string{
			"GITHUB_REPOSITORY": "update-graves"},
			wantErr: "GITHUB_REPOSITORY must be owner/name"},
		{name: "unknown dependency", deps: "    - {source: ghost, target: npm}\n",
			wantErr: "unknown source ghost"},
		{name: "unsafe asset name ../escape.tgz", setup: unsafeAsset("../escape.tgz"),
			wantErr: unsafeError("../escape.tgz"), check: noUnsafeFiles},
		{name: "unsafe asset name a/b.tgz", setup: unsafeAsset("a/b.tgz"),
			wantErr: unsafeError("a/b.tgz"), check: noUnsafeFiles},
		{name: "unsafe asset name backslash", setup: unsafeAsset("a\\b.tgz"),
			wantErr: unsafeError("a\\b.tgz"), check: noUnsafeFiles},
		{name: "unsafe asset name ..", setup: unsafeAsset(".."),
			wantErr: unsafeError(".."), check: noUnsafeFiles},
		{name: "unsafe asset name .", setup: unsafeAsset("."),
			wantErr: unsafeError("."), check: noUnsafeFiles},
		{name: "unsafe asset name empty", setup: unsafeAsset(""),
			wantErr: unsafeError(""), check: noUnsafeFiles},
		{name: "unsafe asset name /abs.tgz", setup: unsafeAsset("/abs.tgz"),
			wantErr: unsafeError("/abs.tgz"), check: noUnsafeFiles},
		{name: "stale read-only work directory is removed", setup: func(e *depsEnv) {
			e.write(".graves/deps-work/old/npm/mod/file", "old")
			if err := os.Chmod(filepath.Join(e.root, ".graves", "deps-work", "old", "npm",
				"mod"), 0o555); err != nil {
				t.Fatal(err)
			}
		}, log: []string{"build draft"}, work: true, check: func(t *testing.T, e *depsEnv) {
			if e.exists(".graves", "deps-work", "old") {
				t.Error("stale read-only directory survived")
			}
		}},
		{name: "stale results are removed", setup: func(e *depsEnv) {
			e.write(".graves/deps/old/npm/file", "old")
			e.write(".graves/deps-work/old/npm/file", "old")
		}, log: []string{"build draft"}, work: true, check: func(t *testing.T, e *depsEnv) {
			if e.exists(".graves", "deps", "old") || e.exists(".graves", "deps-work", "old") {
				t.Error("stale directories survived")
			}
		}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newDepsEnv(t)
			deps := tt.deps
			if deps == "" {
				deps = piDep
			}
			e.base(deps)
			if tt.setup != nil {
				tt.setup(e)
			}
			for key, value := range tt.env {
				t.Setenv(key, value)
			}
			b := e.builder("app")
			var err error
			out := captureStdout(t, func() { err = b.FetchDeps(context.Background()) })
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("FetchDeps() error = %v, want %q", err, tt.wantErr)
				}
				if e.exists(".graves", "deps-work", "pi", "npm") {
					t.Error("a failed decision prepared a build")
				}
				if tt.check != nil {
					tt.check(t, e)
				}
				return
			}
			if err != nil {
				t.Fatalf("FetchDeps() error = %v\n%s", err, out)
			}
			for _, want := range tt.log {
				if !strings.Contains(out, want) {
					t.Errorf("log misses %q:\n%s", want, out)
				}
			}
			if got := e.files("pi", "npm"); !slices.Equal(got, tt.files) &&
				len(got)+len(tt.files) > 0 {
				t.Errorf("results %v, want %v", got, tt.files)
			}
			got := e.exists(".graves", "deps-work", "pi", "npm", "upstream", "file")
			if got != tt.work {
				t.Errorf("build prepared %t, want %t", got, tt.work)
			}
			if tt.check != nil {
				tt.check(t, e)
			}
		})
	}
}

func TestBuilder_FetchDepsWrongContent(t *testing.T) {
	e := newDepsEnv(t)
	e.base(piDep)
	e.tag("pi-v1", 1)
	e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
	original := fetchRelease
	fetchRelease = func(_ context.Context, opts ci.FetchOptions) (string, error) {
		file := filepath.Join(opts.DestDir, opts.AssetName)
		return file, os.WriteFile(file, []byte("another content"), 0o644)
	}
	t.Cleanup(func() { fetchRelease = original })
	err := e.builder("app").FetchDeps(context.Background())
	if err == nil || !strings.Contains(err.Error(), "pi-1.tgz: sha256 "+
		sha256Hex("another content")+", digest "+sha256Hex("content of pi-1.tgz")) {
		t.Fatalf("FetchDeps() error = %v", err)
	}
	if got := e.files("pi", "npm"); len(got) != 0 {
		t.Errorf("mismatching file was kept: %v", got)
	}
}

func TestBuilder_FetchDepsWithoutDeps(t *testing.T) {
	e := newDepsEnv(t)
	e.write("sources/lib/build.yaml", e.recipe("", ""))
	e.write(".graves/deps/kept", "x")
	e.write(".graves/deps-work/kept", "x")
	b := e.builder("lib")
	b.Target = &b.Manifest.Targets[0]
	for name, run := range map[string]func(context.Context) error{
		"FetchDeps": b.FetchDeps, "BuildDeps": b.BuildDeps} {
		if err := run(context.Background()); err != nil {
			t.Fatalf("%s() error = %v", name, err)
		}
		if !e.exists(".graves", "deps", "kept") || !e.exists(".graves", "deps-work", "kept") {
			t.Errorf("%s() touched the directories of a job without deps", name)
		}
	}
}

func Test_pick(t *testing.T) {
	assets := []ci.Asset{{Name: "pi-1.tgz"}, {Name: "pi-1.zip"}, {Name: "notes.txt"}}
	names := func(list []ci.Asset) []string {
		var out []string
		for _, asset := range list {
			out = append(out, asset.Name)
		}
		return out
	}
	tests := []struct {
		name    string
		globs   []string
		want    []string
		wantErr bool
	}{
		{"all without globs", nil, []string{"pi-1.tgz", "pi-1.zip", "notes.txt"}, false},
		{"one glob", []string{"*.tgz"}, []string{"pi-1.tgz"}, false},
		{"several globs", []string{"*.tgz", "*.txt"}, []string{"pi-1.tgz", "notes.txt"},
			false},
		{"overlapping globs", []string{"pi-*", "*.tgz"}, []string{"pi-1.tgz", "pi-1.zip"},
			false},
		{"nothing matches", []string{"*.deb", "*.rpm"}, nil, false},
		{"partial match", []string{"*.tgz", "*.deb"}, nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := pick(assets, tt.globs)
			if (err != nil) != tt.wantErr {
				t.Fatalf("pick() error = %v, wantErr %v", err, tt.wantErr)
			}
			if !tt.wantErr && !slices.Equal(names(got), tt.want) {
				t.Errorf("pick() = %v, want %v", names(got), tt.want)
			}
		})
	}
}

func TestBuilder_BuildDeps(t *testing.T) {
	const tgz = `printf one >"$GRAVES_OUT_DIR/pi-$GRAVES_FILE_VERSION.tgz"`
	const seen = `printf 'PI_KEY=%s LIB_VAR=%s' "${PI_KEY-unset}" ` +
		`"${LIB_VAR-unset}" >"$GRAVES_OUT_DIR/seen.txt"`
	tests := []struct {
		name    string
		deps    string
		recipes map[string]string
		env     map[string]string
		after   func(e *depsEnv)
		files   map[string][]string
		wantErr string
		check   func(t *testing.T, e *depsEnv)
	}{
		{name: "only matching outputs", deps: "    - {source: pi, target: npm, " +
			"assets: ['*.tgz']}\n", recipes: map[string]string{"pi": "files"},
			files: map[string][]string{"pi": {"pi-1_0_0-p0_dev_0_0.tgz"}},
			check: func(t *testing.T, e *depsEnv) {
				data, err := os.ReadFile(filepath.Join(e.root, ".graves", "deps", "pi",
					"npm", "pi-1_0_0-p0_dev_0_0.tgz"))
				if err != nil || string(data) != "one" {
					t.Errorf("%q %v", data, err)
				}
			}},
		{name: "all outputs without assets", recipes: map[string]string{"pi": "files"},
			files: map[string][]string{"pi": {"notes.txt", "pi-1_0_0-p0_dev_0_0.tgz"}}},
		{name: "output glob without match", deps: "    - {source: pi, target: npm, " +
			"assets: ['*.zip']}\n", recipes: map[string]string{"pi": "files"},
			wantErr: "no output file matches *.zip"},
		{name: "step fails", recipes: map[string]string{"pi": "fail"},
			wantErr: "step 1"},
		{name: "dependency recipe removed", recipes: map[string]string{"pi": "files"},
			after: func(e *depsEnv) {
				if err := os.RemoveAll(filepath.Join(e.root, "sources", "pi")); err != nil {
					t.Fatal(err)
				}
			}, wantErr: "unknown source pi"},
		{name: "declared secret is empty", recipes: map[string]string{"pi": "secret"},
			env: map[string]string{"PI_KEY": ""}, wantErr: "declared PI_KEY is empty"},
		{name: "secrets of other dependencies are hidden",
			deps:    piDep + "    - {source: lib, target: npm}\n",
			recipes: map[string]string{"pi": "secret", "lib": "var"},
			env:     map[string]string{"PI_KEY": "pi-secret", "LIB_VAR": "lib-var"},
			files:   map[string][]string{"pi": {"seen.txt"}, "lib": {"seen.txt"}},
			check: func(t *testing.T, e *depsEnv) {
				for source, want := range map[string]string{
					"pi":  "PI_KEY=pi-secret LIB_VAR=unset",
					"lib": "PI_KEY=unset LIB_VAR=lib-var"} {
					data, err := os.ReadFile(filepath.Join(e.root, ".graves", "deps", source,
						"npm", "seen.txt"))
					if err != nil || string(data) != want {
						t.Errorf("%s step saw %q (%v), want %q", source, data, err, want)
					}
				}
			}},
		{name: "output mode is the same as of a download", recipes: map[string]string{
			"pi": "executable"}, files: map[string][]string{"pi": {"tool.sh"}},
			check: func(t *testing.T, e *depsEnv) {
				info, err := os.Stat(filepath.Join(e.root, ".graves", "deps", "pi", "npm",
					"tool.sh"))
				if err != nil {
					t.Fatal(err)
				}
				if got := info.Mode().Perm(); got != 0o644 {
					t.Errorf("mode %v, want 0644", got)
				}
			}},
		{name: "work directory with a read-only directory",
			recipes: map[string]string{"pi": "readonly"},
			files:   map[string][]string{"pi": {"seen.txt"}}},
		{name: "failed build with a read-only directory",
			recipes: map[string]string{"pi": "readonly_fail"}, wantErr: "step 4"},
		{name: "work directories are removed one by one",
			deps:    piDep + "    - {source: lib, target: npm}\n",
			recipes: map[string]string{"pi": "stray", "lib": "look"},
			files:   map[string][]string{"pi": {"seen.txt"}, "lib": {"seen.txt"}},
			check: func(t *testing.T, e *depsEnv) {
				data, err := os.ReadFile(filepath.Join(e.root, ".graves", "deps", "lib",
					"npm", "seen.txt"))
				if err != nil || string(data) != "gone" {
					t.Errorf("the second build saw %q (%v) of the first", data, err)
				}
			}},
	}
	steps := map[string][]string{
		"files": {tgz, `printf notes >"$GRAVES_OUT_DIR/notes.txt"`,
			`printf stray >"$GRAVES_UPSTREAM_DIR/stray"`},
		"executable": {`printf x >"$GRAVES_OUT_DIR/tool.sh"`,
			`chmod 0755 "$GRAVES_OUT_DIR/tool.sh"`},
		"readonly": {`mkdir -p "$GRAVES_UPSTREAM_DIR/mod/sub"`,
			`printf x >"$GRAVES_UPSTREAM_DIR/mod/sub/file"`,
			`chmod 0555 "$GRAVES_UPSTREAM_DIR/mod/sub" "$GRAVES_UPSTREAM_DIR/mod"`,
			`printf x >"$GRAVES_OUT_DIR/seen.txt"`},
		"readonly_fail": {`mkdir -p "$GRAVES_UPSTREAM_DIR/mod/sub"`,
			`printf x >"$GRAVES_UPSTREAM_DIR/mod/sub/file"`,
			`chmod 0555 "$GRAVES_UPSTREAM_DIR/mod/sub" "$GRAVES_UPSTREAM_DIR/mod"`,
			"exit 3"},
		"fail":   {"exit 3"},
		"secret": {seen},
		"var":    {seen},
		"stray": {`printf stray >"$GRAVES_UPSTREAM_DIR/stray"`,
			`printf x >"$GRAVES_OUT_DIR/seen.txt"`},
		"look": {`if [[ -e "$GRAVES_UPSTREAM_DIR/../../../pi/npm/upstream/stray" ]]; ` +
			`then printf present; else printf gone; fi >"$GRAVES_OUT_DIR/seen.txt"`},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			e := newDepsEnv(t)
			deps := tt.deps
			if deps == "" {
				deps = piDep
			}
			e.write("sources/app/build.yaml", appRecipe(e.upstream, deps))
			for source, kind := range tt.recipes {
				targets := ""
				switch kind {
				case "secret":
					targets = "    secrets: [PI_KEY]\n"
				case "var":
					targets = "    vars: [LIB_VAR]\n"
				}
				e.write("sources/"+source+"/build.yaml",
					e.recipe(targets, "", steps[kind]...))
			}
			e.commit("recipes")
			for key, value := range tt.env {
				t.Setenv(key, value)
			}
			b := e.builder("app")
			var err error
			captureStdout(t, func() {
				if err = b.FetchDeps(context.Background()); err == nil {
					if tt.after != nil {
						tt.after(e)
					}
					err = b.BuildDeps(context.Background())
				}
			})
			if e.exists(".graves", "deps-work") {
				t.Error("work directories survived BuildDeps")
			}
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("BuildDeps() error = %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("BuildDeps() error = %v", err)
			}
			for source, want := range tt.files {
				if got := e.files(source, "npm"); !slices.Equal(got, want) {
					t.Errorf("%s results %v, want %v", source, got, want)
				}
			}
			if tt.check != nil {
				tt.check(t, e)
			}
		})
	}
}

func TestBuilder_BuildDepsKeepsDownloads(t *testing.T) {
	e := newDepsEnv(t)
	e.base(piDep)
	e.tag("pi-v1", 1)
	e.gh.publish(selfRepo, "pi-v1", "pi-1.tgz")
	b := e.builder("app")
	captureStdout(t, func() {
		if err := b.FetchDeps(context.Background()); err != nil {
			t.Fatal(err)
		}
	})
	if err := b.BuildDeps(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := e.files("pi", "npm"); !slices.Equal(got, []string{"pi-1.tgz"}) {
		t.Errorf("results %v", got)
	}
}

func TestBuilder_DepsDir(t *testing.T) {
	tests := []struct {
		name string
		b    *Builder
		want string
	}{
		{"root", &Builder{Root: "/repo"}, "/repo/.graves/deps"},
		{"work does not move it", &Builder{Root: "/repo", Work: "/tmp/work"},
			"/repo/.graves/deps"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := tt.b.DepsDir(); got != tt.want {
				t.Errorf("Builder.DepsDir() = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestBuilder_DepsEnvironment(t *testing.T) {
	b := testBuilder(t)
	b.Target.Name = manifest.TestsName
	if env := strings.Join(b.Environment(), "\n"); strings.Contains(env, "GRAVES_DEPS_DIR") {
		t.Fatalf("tests without deps got GRAVES_DEPS_DIR: %s", env)
	}
	b.Target.Deps = []manifest.Dep{{Source: "pi", Target: "npm"}}
	if !slices.Contains(b.Environment(), "GRAVES_DEPS_DIR="+filepath.Join(b.Root, ".graves",
		"deps")) {
		t.Fatalf("tests with deps miss GRAVES_DEPS_DIR: %v", b.Environment())
	}
	b.Target.Name = manifest.TestsPrefix + "part"
	if !slices.Contains(b.Environment(), "GRAVES_DEPS_DIR="+b.DepsDir()) {
		t.Fatalf("tests-part with deps misses GRAVES_DEPS_DIR: %v", b.Environment())
	}
	b.Target.Name, b.Target.Deps = "linux", nil
	if env := strings.Join(b.Environment(), "\n"); strings.Contains(env, "GRAVES_DEPS_DIR") {
		t.Fatalf("a target got GRAVES_DEPS_DIR: %s", env)
	}
	b.Work = filepath.Join(b.Root, "elsewhere")
	if got := b.WorkDir("out"); got != filepath.Join(b.Root, "elsewhere", "out") {
		t.Fatalf("WorkDir() = %s", got)
	}
	if !slices.Contains(b.Environment(), "GRAVES_OUT_DIR="+filepath.Join(b.Root, "elsewhere",
		"out")) {
		t.Fatalf("work directory is not used: %v", b.Environment())
	}
}
