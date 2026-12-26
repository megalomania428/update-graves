// cspell:ignore versio pstream rtifacts vextra vanything shscripts appv
// cspell:ignore modz usemod dirlink
package selector

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
)

func fixture(t *testing.T, root, name, shared string, cache bool) string {
	t.Helper()
	dir := filepath.Join(root, "sources", name)
	if err := os.MkdirAll(filepath.Join(dir, "scripts", "nested"), 0o755); err != nil {
		t.Fatal(err)
	}
	data := "upstream: {url: 'https://example.test/repo', r" +
		"ef: v1, patch: 0}\nshared: [" + shared + "]\ntar" +
		"gets:\n  - name: linux\n    steps: [echo ok]\n"
	if cache {
		data += "    cache: {paths: ['~/.cache/app', '.graves/u" +
			"pstream/desktop'], key_files: ['scripts/**']}" +
			"\n"
	}
	data += "  - name: windows\n    steps: [echo ok]\n"
	if err := os.WriteFile(
		filepath.Join(dir, "build.yaml"),
		[]byte(data),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(dir, "scripts", "build.sh"),
		[]byte("echo build\n"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	return dir
}
func writeTestFile(t *testing.T, file, data string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(data), 0o644); err != nil {
		t.Fatal(err)
	}
}

// depRecipe writes a recipe with one target t1 and a tests job that depends on deps.
func depRecipe(t *testing.T, root, name, shared string, deps ...string) {
	t.Helper()
	data := "upstream: {url: u, ref: v1, patch: 0}\nshared: [" + shared +
		"]\ntargets:\n  - name: t1\n    steps: [echo ok]\ntests:\n  steps: [echo ok]\n"
	if len(deps) > 0 {
		data += "  deps:\n"
		for _, dep := range deps {
			data += "    - {source: " + dep + ", target: t1}\n"
		}
	}
	writeTestFile(t, filepath.Join(root, "sources", name, "build.yaml"), data)
}
func TestFromTag(t *testing.T) {
	names := []string{"app", "app-vextra", "pi-web"}
	for _, tt := range []struct {
		tag, want string
		fail      bool
	}{
		{"app-v1", "app", false}, {"app-vextra-vanything", "app-vextra", false},
		{
			"pi-web-v1.202609.0p1",
			"pi-web",
			false,
		}, {
			"unknown-v1",
			"",
			true,
		}, {
			"app-1",
			"app",
			false,
		}, {
			"appv1",
			"",
			true,
		}, {
			"app",
			"",
			true,
		},
	} {
		got, err := FromTag(tt.tag, names)
		if got != tt.want || (err != nil) != tt.fail {
			t.Fatalf("%s: %s %v", tt.tag, got, err)
		}
	}
}
func TestFromList(t *testing.T) {
	got, err := FromList("b, a\n b\t", []string{"a", "b"})
	if err != nil || !reflect.DeepEqual(got, []string{"a", "b"}) {
		t.Fatalf("%v %v", got, err)
	}
	for _, list := range []string{" , ", "unknown"} {
		if _, err := FromList(list, []string{"a"}); err == nil {
			t.Fatal(list)
		}
	}
}
func TestFromChanges(t *testing.T) {
	root := t.TempDir()
	fixture(t, root, "app", "_shared/tool, '_shared/*.sh'", true)
	fixture(t, root, "pi-web", "_shared/pi", false)
	if err := os.Mkdir(filepath.Join(root, "sources", "deleted"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(root, "sources", "not-a-dir"),
		nil,
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	names, err := Discover(root)
	if err != nil || !reflect.DeepEqual(names, []string{"app", "pi-web"}) {
		t.Fatalf("%v %v", names, err)
	}
	for _, tt := range []struct{ files, want []string }{
		{[]string{"sources/app/build.yaml"}, []string{"app"}},
		{
			[]string{"_shared/tool/file", "sources/pi-web/scripts/build.sh"},
			[]string{"app", "pi-web"},
		},
		{[]string{"_shared/test.sh"}, []string{"app"}},
		{[]string{"_shared/pi"}, []string{"pi-web"}},
		{[]string{"golang/main.go", ".github/workflows/build.yaml"}, []string{}},
		{[]string{"sources/deleted/build.yaml", "sources/application/file"}, []string{}},
		{nil, []string{}},
	} {
		got, err := FromChanges(root, names, tt.files)
		if err != nil || !reflect.DeepEqual(got, tt.want) {
			t.Fatalf("%v: %v %v", tt.files, got, err)
		}
	}
	if _, err := Discover(t.TempDir()); err == nil {
		t.Fatal("missing sources")
	}
	if err := os.WriteFile(
		filepath.Join(root, "sources", "app", "build.yaml"),
		[]byte("invalid"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	selected, err := FromChanges(root, names, []string{"sources/app/x"})
	if err != nil || !reflect.DeepEqual(selected, []string{"app"}) {
		t.Fatalf("direct selection must precede recipe validation: %v %v", selected, err)
	}
	if _, err := BuildMatrix(root, selected, false); err == nil {
		t.Fatal("selected invalid manifest was not validated")
	}
	selected, err = FromChanges(root, names, []string{"golang/main.go"})
	if err != nil || len(selected) != 0 {
		t.Fatalf("unselected invalid manifest blocked common-code PR: %v %v", selected, err)
	}
}
func TestFromChangesDeps(t *testing.T) {
	root := t.TempDir()
	depRecipe(t, root, "lib", "_shared/lib")
	depRecipe(t, root, "dep-a", "", "lib")
	depRecipe(t, root, "top", "", "dep-a")
	depRecipe(t, root, "solo", "")
	depRecipe(t, root, "modz", "_shared/modzip/**")
	depRecipe(t, root, "usemod", "", "modz")
	depRecipe(t, root, "cyc-a", "", "cyc-b")
	depRecipe(t, root, "cyc-b", "", "cyc-a")
	depRecipe(t, root, "ghost-user", "", "ghost")
	depRecipe(t, root, "bad-deps", "")
	writeTestFile(t, filepath.Join(root, "sources", "bad-deps", "build.yaml"),
		"upstream: {url: u, ref: v1, patch: 0}\ntests:\n  deps: broken\n")
	names, err := Discover(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name        string
		files, want []string
	}{
		{"dependency only", []string{"sources/lib/x"}, []string{"dep-a", "lib"}},
		{"dependent only", []string{"sources/usemod/x"}, []string{"usemod"}},
		{"dependency of a dependent", []string{"sources/dep-a/x"}, []string{"dep-a", "top"}},
		{"shared of dependency", []string{"_shared/lib/x"}, []string{"dep-a", "lib"}},
		{"cycle", []string{"sources/cyc-a/x"}, []string{"cyc-a", "cyc-b"}},
		{"deleted dependency", []string{"sources/ghost/build.yaml"}, []string{"ghost-user"}},
		{"unrelated shared", []string{"_shared/other/x"}, []string{}},
		{
			"deep shared glob", []string{"_shared/modzip/sub/x.go"},
			[]string{"modz", "usemod"},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := FromChanges(root, names, tt.files)
			if err != nil || !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("FromChanges() = %v, want %v, error %v", got, tt.want, err)
			}
		})
	}
	t.Run("broken dependency shared", func(t *testing.T) {
		root := t.TempDir()
		depRecipe(t, root, "user", "", "dep")
		writeTestFile(t, filepath.Join(root, "sources", "dep", "build.yaml"), "shared: [x\n")
		if _, err := FromChanges(root, []string{"user"}, []string{"_shared/x"}); err == nil {
			t.Fatal("unreadable shared of a dependency was ignored")
		}
	})
}
func TestFromChangesDeletedFile(t *testing.T) {
	root := t.TempDir()
	dir := fixture(t, root, "a", "", false)
	fixture(t, root, "b", "", false)
	removed := "sources/a/patches/x.patch"
	file := filepath.Join(dir, "patches", "x.patch")
	if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("patch\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	names, err := Discover(root)
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name        string
		files, want []string
	}{
		{"deleted patch", []string{removed}, []string{"a"}},
		{"moved patch", []string{removed, "sources/b/patches/x.patch"}, []string{"a", "b"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got, err := FromChanges(root, names, tt.files)
			if err != nil || !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("FromChanges() = %v, want %v, error %v", got, tt.want, err)
			}
		})
	}
}
func TestBuildMatrix(t *testing.T) {
	root := t.TempDir()
	fixture(t, root, "app", "", true)
	fixture(t, root, "npm", "", false)
	matrix, err := BuildMatrix(root, []string{"npm", "app"}, false)
	if err != nil {
		t.Fatal(err)
	}
	if len(matrix.Include) != 2 || matrix.Include[0].Source != "app" ||
		matrix.Include[1].Source != "npm" || matrix.Include[0].HasTests ||
		matrix.Include[0].Tests != nil {
		t.Fatal(matrix)
	}
	builds := matrix.Include[0].Builds.Include
	if len(builds) != 2 || builds[0].Target != "linux" || builds[1].Target != "windows" ||
		len(matrix.Include[1].Builds.Include) != 2 {
		t.Fatal(matrix)
	}
	first := builds[0]
	if !strings.HasPrefix(first.CacheKey, "graves-app-linux-v1-") ||
		first.CachePaths != "~/.cache/app\n.graves/upstream/desktop" || !first.CacheSave ||
		first.Runner != "ubuntu-24.04" || first.Timeout != 22 {
		t.Fatal(first)
	}
	npm := matrix.Include[1].Builds.Include[0]
	if npm.CacheKey != "" || npm.CachePaths != "" || npm.CacheSave {
		t.Fatal(npm)
	}
	recipe := filepath.Join(root, "sources", "app", "build.yaml")
	data, err := os.ReadFile(recipe)
	if err != nil {
		t.Fatal(err)
	}
	data = append(data, "# changed recipe\n"...)
	if err := os.WriteFile(recipe, data, 0o644); err != nil {
		t.Fatal(err)
	}
	changed, err := BuildMatrix(root, []string{"app"}, false)
	if err != nil || changed.Include[0].Builds.Include[0].CacheKey == first.CacheKey {
		t.Fatalf("recipe change kept cache key: %v %v", changed, err)
	}
	empty, err := BuildMatrix(root, nil, false)
	if err != nil || empty.Include == nil || len(empty.Include) != 0 {
		t.Fatalf("%v %v", empty, err)
	}
	if _, err := BuildMatrix(root, []string{"missing"}, false); err == nil {
		t.Fatal("missing manifest")
	}
	for _, p := range matrix.Include {
		for _, e := range p.Builds.Include {
			data, err := json.Marshal(e)
			if err != nil || e.Secrets != nil || e.Vars != nil {
				t.Fatalf("%+v %v", e, err)
			}
			for _, key := range []string{"secrets", "vars", "release_id", "release_repo"} {
				if strings.Contains(string(data), `"`+key+`"`) {
					t.Fatalf("empty %s is not omitted: %s", key, data)
				}
			}
		}
	}
	bunker := filepath.Join(root, "sources", "bunker")
	if err := os.MkdirAll(bunker, 0o755); err != nil {
		t.Fatal(err)
	}
	data = []byte("upstream:\n  release:\n    repo: owner/sources\n    tag: sources-app\n" +
		"    asset: app.apk\n    sha256: " + strings.Repeat("a", 64) + "\n" +
		"  version: 1.2.3\n  patch: 0\ntargets:\n  - name: android\n" +
		"    secrets: [SIGN_KEY]\n    vars: [SIGN_CERT]\n    cache:\n" +
		"      paths: ['~/.cache/app']\n      key_files: ['scripts/**']\n" +
		"    steps: [echo ok]\n")
	if err := os.WriteFile(filepath.Join(bunker, "build.yaml"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	matrix, err = BuildMatrix(root, []string{"bunker"}, false)
	if err != nil || len(matrix.Include) != 1 || len(matrix.Include[0].Builds.Include) != 1 {
		t.Fatalf("%v %v", matrix, err)
	}
	e := matrix.Include[0].Builds.Include[0]
	if !strings.HasPrefix(e.CacheKey, "graves-bunker-android-sources-app-") ||
		!reflect.DeepEqual(e.Secrets, []string{"SIGN_KEY"}) ||
		!reflect.DeepEqual(e.Vars, []string{"SIGN_CERT"}) {
		t.Fatalf("%+v", e)
	}
	data, err = json.Marshal(e)
	if err != nil || !strings.Contains(string(data), `"secrets":["SIGN_KEY"]`) ||
		!strings.Contains(string(data), `"vars":["SIGN_CERT"]`) {
		t.Fatalf("%s %v", data, err)
	}
	tested := filepath.Join(root, "sources", "tested")
	if err := os.MkdirAll(tested, 0o755); err != nil {
		t.Fatal(err)
	}
	data = []byte("upstream: {url: u, ref: v1, patch: 0}\ntests:\n  timeout: 30\n" +
		"  cache: {paths: ['~/go/pkg/mod'], key_files: ['scripts/**']}\n" +
		"  jobs: [{name: part, runner: big, steps: [echo part]}]\n" +
		"  steps: [echo test]\ntargets:\n  - name: bin-1\n    steps: [echo ok]\n" +
		"  - name: own\n    timeout: 111\n" +
		"    cache: {paths: ['~/.cache/own'], key_files: ['scripts/**']}\n" +
		"    steps: [echo ok]\n")
	if err := os.WriteFile(filepath.Join(tested, "build.yaml"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	matrix, err = BuildMatrix(root, []string{"tested"}, false)
	if err != nil || len(matrix.Include) != 1 || !matrix.Include[0].HasTests ||
		matrix.Include[0].Tests == nil || len(matrix.Include[0].Tests.Include) != 2 ||
		len(matrix.Include[0].Builds.Include) != 2 {
		t.Fatalf("%v %v", matrix, err)
	}
	tests, part := matrix.Include[0].Tests.Include[0], matrix.Include[0].Tests.Include[1]
	// A job of tests.jobs takes the timeout and the cache of the section with a key of
	// its own.
	if part.Target != "tests-part" || part.Runner != "big" || part.Timeout != 30 ||
		!part.CacheSave || part.CachePaths != "~/go/pkg/mod" ||
		!strings.HasPrefix(part.CacheKey, "graves-tested-tests-part-v1-") {
		t.Fatalf("%+v", part)
	}
	bin, own := matrix.Include[0].Builds.Include[0], matrix.Include[0].Builds.Include[1]
	if tests.Target != "tests" || !tests.CacheSave || tests.Timeout != 30 ||
		!strings.HasPrefix(tests.CacheKey, "graves-tested-tests-v1-") {
		t.Fatalf("%+v", tests)
	}
	if bin.CacheKey != tests.CacheKey || bin.CachePaths != "~/go/pkg/mod" || bin.CacheSave ||
		bin.Timeout != 22 {
		t.Fatalf("build does not restore the tests cache only: %+v", bin)
	}
	if !strings.HasPrefix(own.CacheKey, "graves-tested-own-v1-") || !own.CacheSave ||
		own.CachePaths != "~/.cache/own" || own.Timeout != 111 {
		t.Fatalf("%+v", own)
	}
	data = []byte(strings.Replace(string(data),
		"  jobs: [{name: part, runner: big, steps: [echo part]}]\n", "", 1))
	if err := os.WriteFile(filepath.Join(tested, "build.yaml"), data, 0o644); err != nil {
		t.Fatal(err)
	}
	// Without tests.jobs the recipe keeps its single tests job.
	matrix, err = BuildMatrix(root, []string{"tested"}, false)
	if err != nil || len(matrix.Include) != 1 || matrix.Include[0].Tests == nil ||
		len(matrix.Include[0].Tests.Include) != 1 ||
		matrix.Include[0].Tests.Include[0].Target != "tests" ||
		matrix.Include[0].Tests.Include[0].Timeout != 30 ||
		!strings.HasPrefix(matrix.Include[0].Tests.Include[0].CacheKey,
			"graves-tested-tests-v1-") {
		t.Fatalf("%v %v", matrix, err)
	}
	testsWithDeps(t)
}

// depsRoot writes the recipes for the dependency cases of TestBuildMatrix.
func depsRoot(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	writeTestFile(t, filepath.Join(root, "sources", "d1", "build.yaml"),
		"upstream: {url: u, ref: v1, patch: 0}\nshared: [_shared/d1]\ntargets:\n"+
			"  - name: t1\n    secrets: [Z_SECRET, A_SECRET]\n    vars: [M_VAR]\n"+
			"    steps: [echo ok]\n")
	writeTestFile(t, filepath.Join(root, "sources", "d2", "build.yaml"),
		"upstream: {url: u, ref: v1, patch: 0}\ntargets:\n  - name: t1\n"+
			"    timeout: 30\n    secrets: [A_SECRET]\n    steps: [echo ok]\n")
	writeTestFile(t, filepath.Join(root, "sources", "d1", "src", "file"), "one\n")
	writeTestFile(t, filepath.Join(root, "_shared", "d1", "lib"), "shared\n")
	writeTestFile(t, filepath.Join(root, "sources", "other", "build.yaml"),
		"upstream: {url: u, ref: v1, patch: 0}\ntargets:\n  - name: t1\n"+
			"    steps: [echo ok]\n")
	writeTestFile(t, filepath.Join(root, "sources", "user", "build.yaml"),
		"upstream: {url: u, ref: v1, patch: 0}\ntests:\n  timeout: 33\n"+
			"  cache: {paths: ['out/cache'], key_files: ['scripts/**']}\n"+
			"  deps:\n    - {source: d1, target: t1}\n    - {source: d2, target: t1}\n"+
			"  jobs: [{name: part, steps: [echo part]}]\n"+
			"  steps: [echo ok]\ntargets:\n  - name: t1\n    steps: [echo ok]\n"+
			"  - name: own\n    cache: {paths: ['out/own'], key_files: ['scripts/**']}\n"+
			"    steps: [echo ok]\n")
	return root
}

// testsKeys returns the cache keys of the tests job and of the build without cache.
func testsKeys(t *testing.T, root string, release bool) (*Entry, string) {
	t.Helper()
	matrix, err := BuildMatrix(root, []string{"user"}, release)
	if err != nil {
		t.Fatal(err)
	}
	p := matrix.Include[0]
	tests := &p.Tests.Include[0]
	if p.Builds.Include[0].CacheKey != tests.CacheKey {
		t.Fatalf("build without cache lost the tests key: %+v", p)
	}
	return tests, tests.CacheKey
}
func testsWithDeps(t *testing.T) {
	root := depsRoot(t)
	tests, key := testsKeys(t, root, false)
	if tests.Timeout != 85 ||
		!reflect.DeepEqual(tests.Secrets, []string{"A_SECRET", "Z_SECRET"}) ||
		!reflect.DeepEqual(tests.Vars, []string{"M_VAR"}) || !tests.CacheSave {
		t.Fatalf("tests entry misses the dependencies: %+v", tests)
	}
	data, err := json.Marshal(tests)
	if err != nil || !strings.Contains(string(data), `"secrets":["A_SECRET","Z_SECRET"]`) {
		t.Fatalf("%s %v", data, err)
	}
	matrix, err := BuildMatrix(root, []string{"user"}, false)
	if err != nil {
		t.Fatal(err)
	}
	// Every tests job builds the dependencies itself, with their time and names.
	part := matrix.Include[0].Tests.Include[1]
	if part.Target != "tests-part" || part.Timeout != 85 ||
		!reflect.DeepEqual(part.Secrets, tests.Secrets) ||
		!reflect.DeepEqual(part.Vars, tests.Vars) || part.CacheKey == key {
		t.Fatalf("job of tests.jobs misses the dependencies: %+v", part)
	}
	releaseTests, releaseKey := testsKeys(t, root, true)
	if releaseKey != key || releaseTests.Timeout != 33 || releaseTests.Secrets != nil ||
		releaseTests.Vars != nil {
		t.Fatalf("release matrix resolves dependencies: %+v", releaseTests)
	}
	for _, tt := range []struct {
		name, file, data string
		same             bool
	}{
		{"dependency file", "sources/d1/src/file", "two\n", false},
		{"dependency recipe", "sources/d2/build.yaml", "# x\n", false},
		{"shared file", "_shared/d1/lib", "changed\n", false},
		{"other recipe", "sources/other/build.yaml", "# x\n", true},
		{"unrelated shared", "_shared/zzz/lib", "new\n", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			root := depsRoot(t)
			file := filepath.Join(root, tt.file)
			old, err := os.ReadFile(file)
			if err != nil && !os.IsNotExist(err) {
				t.Fatal(err)
			}
			writeTestFile(t, file, string(old)+tt.data)
			for _, release := range []bool{false, true} {
				if _, got := testsKeys(t, root, release); (got == key) != tt.same {
					t.Errorf("release %t: key %s, unchanged key %s, same %t", release,
						got, key, tt.same)
				}
			}
		})
	}
	for _, shared := range []string{"_shared/", "_shared"} {
		t.Run("whole shared "+shared, func(t *testing.T) {
			whole := func(t *testing.T) string {
				root := depsRoot(t)
				file := filepath.Join(root, "sources", "d1", "build.yaml")
				data, err := os.ReadFile(file)
				if err != nil {
					t.Fatal(err)
				}
				data = []byte(strings.Replace(string(data), "[_shared/d1]",
					"["+shared+"]", 1))
				writeTestFile(t, file, string(data))
				return root
			}
			_, base := testsKeys(t, whole(t), false)
			for _, changed := range []string{"_shared/d1/lib", "_shared/zzz/lib",
				"_shared/top"} {
				root := whole(t)
				writeTestFile(t, filepath.Join(root, changed), "changed\n")
				for _, release := range []bool{false, true} {
					if _, got := testsKeys(t, root, release); got == base {
						t.Errorf("%s with release %t kept the key", changed, release)
					}
				}
			}
		})
	}
	t.Run("execute bit", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("no execute bit")
		}
		for _, file := range []string{"sources/d1/src/file", "sources/d2/build.yaml",
			"_shared/d1/lib"} {
			root := depsRoot(t)
			_, before := testsKeys(t, root, false)
			if err := os.Chmod(filepath.Join(root, file), 0o755); err != nil {
				t.Fatal(err)
			}
			_, after := testsKeys(t, root, false)
			_, again := testsKeys(t, root, false)
			if after == before || again != after {
				t.Errorf("%s: before %s, after %s, again %s", file, before, after, again)
			}
		}
	})
	for _, link := range []string{"sources/d1/src/link", "_shared/d1/link"} {
		t.Run("symlink "+link, func(t *testing.T) {
			root := depsRoot(t)
			file := filepath.Join(root, link)
			if err := os.Symlink("first", file); err != nil {
				t.Fatal(err)
			}
			_, first := testsKeys(t, root, false)
			if first == key {
				t.Fatal("a new symbolic link kept the key")
			}
			if err := os.Remove(file); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink("second", file); err != nil {
				t.Fatal(err)
			}
			if _, second := testsKeys(t, root, false); second == first {
				t.Fatal("a new link target kept the key")
			}
		})
	}
}
func captureStderr(t *testing.T, run func()) string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved := os.Stderr
	os.Stderr = w
	done := make(chan string)
	go func() {
		data, _ := io.ReadAll(r)
		done <- string(data)
	}()
	defer func() { os.Stderr = saved }()
	run()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return <-done
}
func TestBuildMatrixDepsFailures(t *testing.T) {
	_, key := testsKeys(t, depsRoot(t), true)
	user := func(root string) string { return filepath.Join(root, "sources", "user") }
	// reported is the part of the stderr line of prepare; empty when the dependency
	// resolves and only its state cannot be read.
	for _, tt := range []struct {
		name     string
		breakIt  func(t *testing.T, root string)
		reported string
	}{
		{"broken recipe", func(t *testing.T, root string) {
			writeTestFile(t, filepath.Join(root, "sources", "d1", "build.yaml"), "broken: [\n")
		}, "prepare: user: "},
		{"missing recipe", func(t *testing.T, root string) {
			if err := os.RemoveAll(filepath.Join(root, "sources", "d2")); err != nil {
				t.Fatal(err)
			}
		}, "unknown source d2"},
		{"unknown target", func(t *testing.T, root string) {
			data, err := os.ReadFile(filepath.Join(user(root), "build.yaml"))
			if err != nil {
				t.Fatal(err)
			}
			writeTestFile(t, filepath.Join(user(root), "build.yaml"),
				strings.Replace(string(data), "d1, target: t1", "d1, target: nope", 1))
		}, "d1 has no target nope"},
		{"secret and variable", func(t *testing.T, root string) {
			writeTestFile(t, filepath.Join(root, "sources", "d2", "build.yaml"),
				"upstream: {url: u, ref: v1, patch: 0}\ntargets:\n  - name: t1\n"+
					"    vars: [A_SECRET]\n    steps: [echo ok]\n")
		}, "A_SECRET is a secret of d1/t1"},
		{"unreadable file", func(t *testing.T, root string) {
			if os.Geteuid() == 0 {
				t.Skip("root reads any file")
			}
			file := filepath.Join(root, "sources", "d1", "src", "file")
			if err := os.Chmod(file, 0); err != nil {
				t.Fatal(err)
			}
		}, ""},
		{"unreadable shared directory", func(t *testing.T, root string) {
			if os.Geteuid() == 0 {
				t.Skip("root reads any directory")
			}
			dir := filepath.Join(root, "_shared", "d1")
			if err := os.Chmod(dir, 0); err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })
		}, ""},
	} {
		t.Run(tt.name, func(t *testing.T) {
			root := depsRoot(t)
			neighbour, err := BuildMatrix(root, []string{"other"}, false)
			if err != nil {
				t.Fatal(err)
			}
			tt.breakIt(t, root)
			for _, release := range []bool{false, true} {
				var matrix *Matrix
				stderr := captureStderr(t, func() {
					matrix, err = BuildMatrix(root, []string{"other", "user"}, release)
				})
				if err != nil {
					t.Fatalf("release %t: a damaged dependency failed the matrix: %v",
						release, err)
				}
				if !reflect.DeepEqual(matrix.Include[0], neighbour.Include[0]) {
					t.Errorf("release %t: the entry of another recipe changed: %+v",
						release, matrix.Include[0])
				}
				var tests *Entry
				if jobs := matrix.Include[1].Tests; jobs != nil && len(jobs.Include) == 2 {
					tests = &jobs.Include[0]
				}
				wantTimeout := 33
				if tt.reported == "" && !release {
					wantTimeout = 85
				}
				if !matrix.Include[1].HasTests || tests == nil ||
					tests.Timeout != wantTimeout {
					t.Fatalf("release %t: entry of the dependent: %+v", release,
						matrix.Include[1])
				}
				if tt.reported != "" && !release {
					if tests.Secrets != nil || tests.Vars != nil {
						t.Errorf("secrets of an unresolved dependency: %+v", tests)
					}
					if !strings.Contains(stderr, "prepare: user: ") ||
						!strings.Contains(stderr, tt.reported) {
						t.Errorf("stderr misses %q:\n%s", tt.reported, stderr)
					}
				} else if stderr != "" {
					t.Errorf("release %t: unexpected stderr:\n%s", release, stderr)
				}
			}
			if tt.reported == "" {
				if tests, got := testsKeys(t, root, false); got == key ||
					tests.Timeout != 85 {
					t.Fatalf("key of an unreadable dependency: %s, readable %s", got, key)
				}
			}
		})
	}
	t.Run("timeout cap", func(t *testing.T) {
		root := depsRoot(t)
		data, err := os.ReadFile(filepath.Join(user(root), "build.yaml"))
		if err != nil {
			t.Fatal(err)
		}
		writeTestFile(t, filepath.Join(user(root), "build.yaml"),
			strings.Replace(string(data), "timeout: 33", "timeout: 340", 1))
		tests, _ := testsKeys(t, root, false)
		if tests.Timeout != 360 {
			t.Fatalf("%+v", tests)
		}
	})
}
func TestCacheDigest(t *testing.T) {
	dir := t.TempDir()
	for _, file := range []string{"scripts/z.sh", "scripts/nested/a.sh", "ignored"} {
		full := filepath.Join(dir, file)
		if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(full, []byte(file), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := CacheDigest(dir, []string{"scripts/**", "scripts/*.sh"})
	want := sha256.Sum256(
		[]byte("scripts/nested/a.sh\x00scripts/nested/a.shscripts/z.sh\x00scripts/z.sh"),
	)
	if err != nil || got != fmt.Sprintf("%x", want)[:16] {
		t.Fatalf("%s %v", got, err)
	}
	if err := os.WriteFile(
		filepath.Join(dir, "scripts", "z.sh"),
		[]byte("changed"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	changed, err := CacheDigest(dir, []string{"scripts/**"})
	if err != nil || changed == got {
		t.Fatalf("%s %v", changed, err)
	}
	if _, err := CacheDigest(filepath.Join(dir, "missing"), []string{"**"}); err == nil {
		t.Fatal("walk error")
	}
	for _, tt := range []struct {
		pattern, file string
		want          bool
	}{
		{"scripts/**", "scripts/x/y.sh", true}, {"scripts/*.sh", "scripts/x/y.sh", false},
		{"**/*.sh", "build.sh", true}, {"scripts/**", "other/build.sh", false},
	} {
		if got := globMatch(tt.pattern, tt.file); got != tt.want {
			t.Fatalf("%+v", tt)
		}
	}
}

func Test_readShared(t *testing.T) {
	file := filepath.Join(t.TempDir(), "build.yaml")
	if _, err := readShared(file); err == nil {
		t.Fatal("missing metadata file")
	}
	for _, tt := range []struct {
		data string
		want []string
		fail bool
	}{
		{"shared: [_shared/tool]\nunknown: true\n", []string{"_shared/tool"}, false},
		{"shared: [broken\n", nil, true},
	} {
		if err := os.WriteFile(file, []byte(tt.data), 0o644); err != nil {
			t.Fatal(err)
		}
		got, err := readShared(file)
		if (err != nil) != tt.fail || !reflect.DeepEqual(got, tt.want) {
			t.Fatalf("metadata %v %v", got, err)
		}
	}
}

func Test_sharedMatch(t *testing.T) {
	type args struct {
		patterns []string
		files    []string
	}
	tests := []struct {
		name string
		args args
		want bool
	}{
		{"equal", args{[]string{"_shared/tool"}, []string{"_shared/tool"}}, true},
		{"directory prefix", args{[]string{"_shared/tool"}, []string{"_shared/tool/a"}},
			true},
		{"trailing slash", args{[]string{"_shared/tool/"}, []string{"_shared/tool/a"}},
			true},
		{"single star", args{[]string{"_shared/*.sh"}, []string{"_shared/a.sh"}}, true},
		{"single star stays in directory", args{[]string{"_shared/*.sh"},
			[]string{"_shared/x/a.sh"}}, false},
		{"double star crosses slashes", args{[]string{"_shared/m/**"},
			[]string{"_shared/m/a/b/c.go"}}, true},
		{"sibling prefix", args{[]string{"_shared/tool"}, []string{"_shared/tools/a"}},
			false},
		{"second file matches", args{[]string{"_shared/tool"},
			[]string{"_shared/x", "_shared/tool/y"}}, true},
		{"no patterns", args{nil, []string{"_shared/x"}}, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := sharedMatch(tt.args.patterns, tt.args.files); got != tt.want {
				t.Errorf("sharedMatch() = %v, want %v", got, tt.want)
			}
		})
	}
}

func Test_readDeps(t *testing.T) {
	dir := t.TempDir()
	tests := []struct {
		name    string
		data    string
		want    []string
		wantErr bool
	}{
		{"sources in order", "upstream: {}\ntests:\n  deps:\n    - {source: b, target: x}\n" +
			"    - {source: a, target: y, assets: ['*.tgz']}\n  unknown: 1\n",
			[]string{"b", "a"}, false},
		{"no tests", "upstream: {}\n", []string{}, false},
		{"no deps", "tests:\n  steps: [x]\n", []string{}, false},
		{"null deps", "tests:\n  deps: null\n", []string{}, false},
		{"wrong type", "tests:\n  deps: broken\n", nil, true},
		{"broken yaml", "tests: [\n", nil, true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			file := filepath.Join(dir, "build.yaml")
			writeTestFile(t, file, tt.data)
			got, err := readDeps(file)
			if (err != nil) != tt.wantErr {
				t.Fatalf("readDeps() error = %v, wantErr %v", err, tt.wantErr)
			}
			if !tt.wantErr && !reflect.DeepEqual(got, tt.want) {
				t.Errorf("readDeps() = %v, want %v", got, tt.want)
			}
		})
	}
	_, err := readDeps(filepath.Join(dir, "missing.yaml"))
	if !errors.Is(err, fs.ErrNotExist) {
		t.Errorf("readDeps() error = %v, want a missing file", err)
	}
}

func Test_depDigest(t *testing.T) {
	dir := t.TempDir()
	writeTestFile(t, filepath.Join(dir, "a", "file"), "data")
	writeTestFile(t, filepath.Join(dir, "skip"), "data")
	if err := os.Symlink("a/file", filepath.Join(dir, "a", "link")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("a", filepath.Join(dir, "dirlink")); err != nil {
		t.Fatal(err)
	}
	makeFIFO(t, filepath.Join(dir, "a", "fifo"))
	want := func(parts ...string) string {
		sum := sha256.Sum256([]byte(strings.Join(parts, "")))
		return fmt.Sprintf("%x", sum)[:16]
	}
	tests := []struct {
		name    string
		dir     string
		globs   []string
		want    string
		wantErr bool
	}{
		{"file and link by target", dir, []string{"a/**"}, want("a/file\x00data",
			"a/link\x00link\x00a/file\x00"), false},
		{"link to a directory is a leaf", dir, []string{"**"},
			want("a/file\x00data", "a/link\x00link\x00a/file\x00", "dirlink\x00link\x00a\x00",
				"skip\x00data"), false},
		{"no globs", dir, nil, want(), false},
		{"missing directory", filepath.Join(dir, "missing"), []string{"**"}, want(), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := depDigest(tt.dir, tt.globs)
			if (err != nil) != tt.wantErr {
				t.Fatalf("depDigest() error = %v, wantErr %v", err, tt.wantErr)
			}
			if !tt.wantErr && got != tt.want {
				t.Errorf("depDigest() = %v, want %v", got, tt.want)
			}
		})
	}
	t.Run("execute bit", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("no execute bit")
		}
		bits := t.TempDir()
		file := filepath.Join(bits, "run")
		writeTestFile(t, file, "data")
		before, err := depDigest(bits, []string{"**"})
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(file, 0o755); err != nil {
			t.Fatal(err)
		}
		after, err := depDigest(bits, []string{"**"})
		if err != nil {
			t.Fatal(err)
		}
		again, err := depDigest(bits, []string{"**"})
		if err != nil {
			t.Fatal(err)
		}
		if after == before || again != after {
			t.Errorf("before %s, after %s, again %s", before, after, again)
		}
		if err := os.Chmod(file, 0o644); err != nil {
			t.Fatal(err)
		}
		if back, err := depDigest(bits, []string{"**"}); err != nil || back != before {
			t.Errorf("back %s, %v, want %s", back, err, before)
		}
	})
	t.Run("unreadable file", func(t *testing.T) {
		if os.Geteuid() == 0 {
			t.Skip("root reads any file")
		}
		secret := filepath.Join(dir, "a", "file")
		if err := os.Chmod(secret, 0); err != nil {
			t.Fatal(err)
		}
		if _, err := depDigest(dir, []string{"a/**"}); err == nil {
			t.Error("depDigest() ignored an unreadable file")
		}
	})
}
