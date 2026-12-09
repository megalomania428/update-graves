// cspell:ignore esac pipefail userns
package notes

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	ci "github.com/megalomania428/go-lib-ci"
	"github.com/megalomania428/update-graves/golang/internal/manifest"
)

func TestBudget(t *testing.T) {
	if got := Budget(4096, "приложение", "v1"); got != 4096-utf8.RuneCountInString(
		"# приложение v1\n\n",
	) {
		t.Fatal(got)
	}
}
func TestFallback(t *testing.T) {
	upstream := manifest.Upstream{URL: "https://example.test", Ref: "v1"}
	files := []string{
		"001.patch",
		"002.patch",
		"001.patch",
		strings.Repeat("long", 100) + ".patch",
	}
	for _, budget := range []int{4096, 160, 100, 40, 1, 0} {
		text := Fallback("app", "v1", upstream, files, budget)
		if utf8.RuneCountInString(text) > budget {
			t.Fatalf("budget %d: %s", budget, text)
		}
		if text != Fallback("app", "v1", upstream, files, budget) {
			t.Fatal("nondeterministic")
		}
		if budget == 4096 && strings.Count(text, "- 001.patch") != 1 {
			t.Fatal(text)
		}
		if budget == 160 && !strings.Contains(text, "- …and 1 more") {
			t.Fatal(text)
		}
	}
	text := Fallback("app", "v1", upstream, nil, 4096)
	if !strings.Contains(text, "Upstream: https://example.test v1") ||
		!strings.HasSuffix(text, "Generated without LLM release notes.") {
		t.Fatal(text)
	}
	text = Fallback("app", "1.2.3-p0", releaseUpstream(), nil, 4096)
	if !strings.Contains(text,
		"Upstream: owner/sources release sources-app asset app.apk") ||
		!strings.HasSuffix(text, "Generated without LLM release notes.") {
		t.Fatal(text)
	}
}
func releaseUpstream() manifest.Upstream {
	patch := 0
	return manifest.Upstream{
		Release: &manifest.ReleaseAsset{Repo: "owner/sources", Tag: "sources-app",
			Asset: "app.apk"},
		Version: "1.2.3", Patch: &patch,
	}
}
func Test_attemptNotes(t *testing.T) {
	original := pause
	var delays []time.Duration
	pause = func(_ context.Context, delay time.Duration) error {
		delays = append(
			delays,
			delay,
		)
		return nil
	}
	t.Cleanup(func() { pause = original })
	calls := 0
	text, err := attemptNotes(
		context.Background(),
		3,
		func(context.Context) (string, error) {
			calls++
			switch calls {
			case 1:
				return "", errors.New("exit 1")
			case 2:
				return "  ", nil
			case 3:
				return "1234", nil
			default:
				return " ёж ", nil
			}
		},
	)
	if err != nil || text != "ёж" || calls != 4 ||
		!reflect.DeepEqual(
			delays,
			[]time.Duration{3 * time.Second, 9 * time.Second, 15 * time.Second},
		) {
		t.Fatalf("%s %v %d %v", text, err, calls, delays)
	}
	calls = 0
	_, err = attemptNotes(
		context.Background(),
		3,
		func(context.Context) (string, error) { calls++; return "1234", nil },
	)
	if err == nil || calls != 4 {
		t.Fatalf("%d %v", calls, err)
	}
	expired, cancelExpired := context.WithDeadline(context.Background(), time.Now())
	defer cancelExpired()
	calls = 0
	_, err = attemptNotes(expired, 3,
		func(context.Context) (string, error) { calls++; return "ok", nil })
	if !errors.Is(err, context.DeadlineExceeded) || calls != 0 {
		t.Fatalf("expired deadline: %d %v", calls, err)
	}
	timed := &expiringContext{Context: context.Background()}
	calls = 0
	_, err = attemptNotes(timed, 3, func(context.Context) (string, error) {
		calls++
		timed.expired = true
		return " ok ", nil
	})
	if !errors.Is(err, context.DeadlineExceeded) || calls != 1 {
		t.Fatalf("deadline during a call: %d %v", calls, err)
	}
	pause = func(context.Context, time.Duration) error { return context.Canceled }
	if _, err := attemptNotes(
		context.Background(),
		3,
		func(context.Context) (string, error) { return "", nil },
	); !errors.Is(
		err,
		context.Canceled,
	) || !strings.Contains(err.Error(), "empty or over-budget answer") {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if err := sleep(ctx, time.Hour); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	if err := sleep(context.Background(), time.Millisecond); err != nil {
		t.Fatal(err)
	}
}
func Test_writeConfig(t *testing.T) {
	for key, value := range map[string]string{
		"LLM_URL":        "https://llm.test",
		"LLM_NAME":       "test-model",
		"LLM_KEY":        "secret",
		"FETCH_MCP_URL":  "https://fetch.test",
		"FETCH_MCP_KEY":  "fetch-key",
		"SEARCH_MCP_URL": "https://search.test",
		"SEARCH_MCP_KEY": "",
		"LLM_EFF":        "",
		"LLM_RSN":        "",
		"LLM_CTX":        "",
		"LLM_MAX":        "",
		"LLM_RETRIES":    "",
	} {
		t.Setenv(key, value)
	}
	dir := t.TempDir()
	if err := writeConfig(dir, false); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"settings", "models", "mcp"} {
		data, err := os.ReadFile(filepath.Join(dir, name+".json"))
		if err != nil {
			t.Fatal(err)
		}
		var value map[string]any
		if err := json.Unmarshal(data, &value); err != nil {
			t.Fatal(err)
		}
		if name == "mcp" {
			servers := value["mcpServers"].(map[string]any)
			if len(servers) != 1 || servers["wripy"].(map[string]any)["directTools"] != false {
				t.Fatal(value)
			}
		}
		info, err := os.Stat(filepath.Join(dir, name+".json"))
		if err != nil || info.Mode().Perm() != 0o644 {
			t.Fatalf("%v %v", info, err)
		}
	}
	for _, key := range []string{"LLM_EFF", "LLM_RSN", "LLM_CTX", "LLM_MAX"} {
		t.Run(key, func(t *testing.T) {
			t.Setenv(key, "invalid")
			if err := writeConfig(dir, false); err == nil {
				t.Fatal("invalid config")
			}
		})
	}
	g := &Generator{Root: "/repo", Name: "app", Tag: "app-v2",
		Manifest: &manifest.Manifest{}}
	files := []string{"app.md", "patches.md"}
	commits := []string{"1111111", "2222222"}
	args := strings.Join(g.containerArgs("/context", "/config", "/out", "", files, commits,
		123), " ")
	for _, want := range []string{
		"PI_MCP_CONFIG_MODE=exclusive",
		"--userns=keep-id:uid=1000,gid=1000",
		"-e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory " +
			"-e GIT_CONFIG_VALUE_0=/workspace/repo",
		"-v /repo:/workspace/repo -v /context:/workspace/notes -v /out:/workspace/out " +
			"-w /workspace/notes",
		"commit 1111111 and the current commit 2222222",
		" @app.md @patches.md",
		"123 characters",
		"/config/models.json:/home/coder/.pi/agent/models.json:ro",
	} {
		if !strings.Contains(args, want) {
			t.Fatal(args)
		}
	}
	if strings.Contains(args, "--tools") {
		t.Fatal(args)
	}
	if strings.Contains(args, "secret") || strings.Contains(args, "fetch-key") {
		t.Fatal("secret in command")
	}
}
func fixtureGenerator(t *testing.T) *Generator {
	t.Helper()
	root := t.TempDir()
	source := filepath.Join(root, "sources", "app")
	if err := os.MkdirAll(filepath.Join(source, "patches"), 0o755); err != nil {
		t.Fatal(err)
	}
	data := "upstream: {url: 'https://example.test/upstream" +
		".git', ref: v1, patch: 0}\nshared: [_shared/to" +
		"ol]\ntargets:\n  - name: linux\n    patches: [" +
		"patches]\n    steps: [echo ok]\n  - name: wind" +
		"ows\n    patches: [patches]\n    steps: [echo ok]\n"
	for file, content := range map[string]string{
		"build.yaml":         data,
		"README.md":          "Application description",
		"patches/001.patch":  "Patch contents",
		"patches/ignore.txt": "not a patch",
	} {
		if err := os.WriteFile(
			filepath.Join(source, file),
			[]byte(content),
			0o644,
		); err != nil {
			t.Fatal(err)
		}
	}
	m, err := manifest.Load(filepath.Join(source, "build.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	return &Generator{Root: root, Name: "app", Tag: "app-v1", Manifest: m}
}
func TestGenerator_Generate(t *testing.T) {
	g := fixtureGenerator(t)
	files, err := g.PatchFiles()
	if err != nil || len(files) != 1 {
		t.Fatalf("%v %v", files, err)
	}
	text, err := g.Generate(context.Background(), true)
	if err != nil || !strings.Contains(text, "001.patch") {
		t.Fatalf("%s %v", text, err)
	}
	for _, file := range []string{"notes.md", "fallback.md"} {
		data, err := os.ReadFile(filepath.Join(g.Root, ".graves", "notes", file))
		if err != nil || string(data) != text {
			t.Fatalf("%s %v", data, err)
		}
	}
	for _, key := range []string{"NOTES_EXTENSIONS", "GITHUB_ACTIONS", "LLM_RETRIES"} {
		t.Setenv(key, "")
	}
	t.Setenv("LLM_URL", "")
	if _, err := g.Generate(context.Background(), false); err != nil {
		t.Fatal(err)
	}
	g.Manifest.Release.NotesLimit = 1
	if _, err := g.Generate(context.Background(), true); err == nil {
		t.Fatal("header budget")
	}
}
func TestGeneratorLLMCommand(t *testing.T) {
	g := fixtureGenerator(t)
	gitRun(t, g.Root, "init", "-q", "-b", "master")
	gitRun(t, g.Root, "add", ".")
	gitRun(t, g.Root, "commit", "-qm", "initial")
	gitRun(t, g.Root, "tag", "app-v1")
	for _, key := range secretNames {
		t.Setenv(key, "")
	}
	for key, value := range map[string]string{"LLM_URL": "https://llm.test",
		"LLM_NAME": "model", "LLM_KEY": "not-a-real-key", "NOTES_EXTENSIONS": "",
		"GITHUB_ACTIONS": "", "LLM_RETRIES": ""} {
		t.Setenv(key, value)
	}
	bin := t.TempDir()
	argsFile := filepath.Join(bin, "args")
	t.Setenv("PODMAN_ARGS", argsFile)
	t.Setenv("PODMAN_OUT", "First release notes.")
	// The fake container logs to both streams and writes the notes to the output mount.
	script := "#!/usr/bin/env bash\nset -euo pipefail\n" +
		"printf '%s\\n' \"$@\" >\"${PODMAN_ARGS}\"\n" +
		"printf 'diagnostic only' >&2\nprintf 'log only'\n" +
		"for arg in \"$@\"; do\n" +
		"\tif [[ ${arg} == *:/workspace/out ]]; then\n" +
		"\t\tprintf '%s' \"${PODMAN_OUT}\" >\"${arg%:/workspace/out}/notes.md\"\n" +
		"\tfi\ndone\n"
	if err := os.WriteFile(
		filepath.Join(bin, "podman"),
		[]byte(script),
		0o755,
	); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
	original := ensurePackages
	ensurePackages = func(context.Context, []string, ci.EnsurePackagesOptions) error {
		return nil
	}
	t.Cleanup(func() { ensurePackages = original })
	text, err := g.Generate(context.Background(), false)
	if err != nil || text != "First release notes." {
		t.Fatalf("notes are not read from the file: %q %v", text, err)
	}
	commit := func(tag string) string {
		t.Helper()
		hash, err := ci.CommandOutput(context.Background(),
			ci.WithCommand("git", "rev-parse", tag+"^{commit}"), ci.WithCommandDir(g.Root))
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(hash)
	}
	check := func(want ...string) string {
		t.Helper()
		data, err := os.ReadFile(argsFile)
		if err != nil {
			t.Fatal(err)
		}
		args := string(data)
		want = append(want, "\n"+g.Root+":/workspace/repo\n", ":/workspace/notes\n-v\n",
			":/workspace/out\n-w\n",
			"\n--userns=keep-id:uid=1000,gid=1000\n", "\nGIT_CONFIG_COUNT=1\n",
			"\nGIT_CONFIG_KEY_0=safe.directory\n", "\nGIT_CONFIG_VALUE_0=/workspace/repo\n")
		for _, item := range want {
			if !strings.Contains(args, item) {
				t.Fatalf("%q is missing:\n%s", item, args)
			}
		}
		for _, item := range []string{"--tools", ":/workspace/repo:ro",
			":/workspace/notes:ro", "@patches/", "@changes.diff"} {
			if strings.Contains(args, item) {
				t.Fatalf("%q is present:\n%s", item, args)
			}
		}
		return args
	}
	args := check("the current commit "+commit("app-v1"), "\n@app.md\n@patches.md\n")
	if strings.Contains(args, "previous release commit") {
		t.Fatal(args)
	}
	if err := os.WriteFile(
		filepath.Join(g.Root, "sources", "app", "README.md"),
		[]byte("Changed description"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	gitRun(t, g.Root, "add", ".")
	gitRun(t, g.Root, "commit", "-qm", "update")
	gitRun(t, g.Root, "tag", "-a", "-m", "app v2", "app-v2")
	g.Tag = "app-v2"
	t.Setenv("PODMAN_OUT", "Key not-a-real-key at https://llm.test.")
	text, err = g.Generate(context.Background(), false)
	if err != nil || text != "Key REDACTED at REDACTED." {
		t.Fatalf("secrets are not redacted: %q %v", text, err)
	}
	between := "between the previous release commit " + commit("app-v1") +
		" and the current commit " + commit("app-v2")
	check(between, "\n@app.md\n@changes.log\n@patches.md\n")
	// The first removal stops the "container" half a second later. A second removal that
	// does not wait for the client exit still sees the client running; runCommand below
	// delays that exit until the first removal has started.
	calls := filepath.Join(bin, "calls")
	named := filepath.Join(bin, "name")
	exited := filepath.Join(bin, "exited")
	script = strings.NewReplacer(
		"CALLS", calls, "PID", filepath.Join(bin, "pid"), "EXITED", exited,
		"NAMED", named,
	).Replace(`#!/usr/bin/env bash
set -euo pipefail
if [[ $1 == run ]]; then
	previous=
	for arg in "$@"; do
		if [[ ${previous} == --name ]]; then
			echo "${arg}" >"NAMED"
		fi
		previous=${arg}
	done
	sleep 30 &
	echo $! >"PID"
	echo run >>"CALLS"
	wait
	exit
fi
client=running
if [[ -f "EXITED" ]]; then
	client=exited
fi
echo "$* client=${client}" >>"CALLS"
if [[ -f "PID" && $3 == $(<"NAMED") ]]; then
	container=$(<"PID")
	rm "PID"
	(sleep 0.5; kill "${container}") </dev/null >/dev/null 2>&1 &
fi
`)
	err = os.WriteFile(filepath.Join(bin, "podman"), []byte(script), 0o755)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GITHUB_RUN_ID", "42")
	run := runCommand
	runCommand = func(ctx context.Context, opts ...ci.CommandOption) error {
		err := run(ctx, opts...)
		// Only the podman client runs with the cancelled context and exits at once, so
		// the wrapper marks the exit only after the first removal has started.
		if ctx.Err() != nil {
			for start := time.Now(); time.Since(start) < 5*time.Second; {
				if data, _ := os.ReadFile(calls); strings.Contains(string(data), "rm ") {
					break
				}
				time.Sleep(5 * time.Millisecond)
			}
			if err := os.WriteFile(exited, nil, 0o644); err != nil {
				t.Error(err)
			}
		}
		return err
	}
	t.Cleanup(func() { runCommand = run })
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go func() {
		for ctx.Err() == nil {
			if data, _ := os.ReadFile(calls); string(data) == "run\n" {
				cancel()
			}
			time.Sleep(10 * time.Millisecond)
		}
	}()
	text, err = g.Generate(ctx, false)
	data, readErr := os.ReadFile(calls)
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if err != nil || readErr != nil ||
		!strings.HasSuffix(text, "without LLM release notes.") ||
		len(lines) != 3 || lines[0] != "run" ||
		!strings.HasSuffix(lines[1], " client=running") ||
		!strings.HasSuffix(lines[2], " client=exited") {
		t.Fatalf("cancelled call: %q %q %v %v", text, data, err, readErr)
	}
	name, err := os.ReadFile(named)
	if err != nil || !strings.HasPrefix(string(name), "graves-notes-42-") {
		t.Fatalf("container name: %q %v", name, err)
	}
	want := "rm -ft0 " + strings.TrimSpace(string(name))
	if lines[1] != want+" client=running" || lines[2] != want+" client=exited" {
		t.Fatalf("cancelled call, want removal of %q: %q", want, data)
	}
}

// expiringContext reports its deadline as exceeded only after expired is set.
type expiringContext struct {
	context.Context
	expired bool
}

func (c *expiringContext) Err() error {
	if c.expired {
		return context.DeadlineExceeded
	}
	return nil
}
func gitRun(t *testing.T, root string, args ...string) {
	t.Helper()
	if err := ci.RunCommand(
		context.Background(),
		ci.WithCommand("git", args...),
		ci.WithCommandDir(root),
		ci.WithCommandEnv(
			"GIT_AUTHOR_NAME=Test",
			"GIT_AUTHOR_EMAIL=test@example.test",
			"GIT_COMMITTER_NAME=Test",
			"GIT_COMMITTER_EMAIL=test@example.test",
		),
	); err != nil {
		t.Fatal(err)
	}
}
func TestGenerator_upstreamLog(t *testing.T) {
	g := fixtureGenerator(t)
	upstream := t.TempDir()
	gitRun(t, upstream, "init", "-q", "-b", "master")
	file := filepath.Join(upstream, "app")
	if err := os.WriteFile(file, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, upstream, "add", ".")
	gitRun(t, upstream, "commit", "-qm", "initial upstream")
	gitRun(t, upstream, "tag", "v1")
	if err := os.WriteFile(file, []byte("new"), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, upstream, "add", ".")
	gitRun(t, upstream, "commit", "-qm", "upstream change")
	gitRun(t, upstream, "tag", "v2")
	build := filepath.Join(g.Root, "sources", "app", "build.yaml")
	data, err := os.ReadFile(build)
	if err != nil {
		t.Fatal(err)
	}
	data = []byte(strings.ReplaceAll(string(data), "https://example.test/upstream.git",
		upstream))
	if err := os.WriteFile(build, data, 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, g.Root, "init", "-q", "-b", "master")
	gitRun(t, g.Root, "add", ".")
	gitRun(t, g.Root, "commit", "-qm", "first release")
	gitRun(t, g.Root, "tag", "app-v1")
	g.Manifest.Upstream = manifest.Upstream{URL: upstream, Ref: "v2"}
	dir := t.TempDir()
	if err := g.upstreamLog(context.Background(), "app-v1", dir); err != nil {
		t.Fatal(err)
	}
	log, err := os.ReadFile(filepath.Join(dir, "upstream.log"))
	if err != nil || !strings.Contains(string(log), "upstream change") ||
		strings.Contains(string(log), "initial upstream") {
		t.Fatalf("incorrect upstream range: %s %v", log, err)
	}
	sha, err := ci.CommandOutput(context.Background(), ci.WithCommand("git", "rev-parse",
		"v2"), ci.WithCommandDir(upstream))
	if err != nil {
		t.Fatal(err)
	}
	g.Manifest.Upstream = manifest.Upstream{URL: upstream, Ref: strings.TrimSpace(sha),
		Version: "2.0.0"}
	dir = t.TempDir()
	if err := g.upstreamLog(context.Background(), "app-v1", dir); err != nil {
		t.Fatal(err)
	}
	log, err = os.ReadFile(filepath.Join(dir, "upstream.log"))
	if err != nil || !strings.Contains(string(log), "upstream change") ||
		strings.Contains(string(log), "initial upstream") {
		t.Fatalf("incorrect upstream range for a commit SHA: %s %v", log, err)
	}
	if err := g.upstreamLog(context.Background(), "missing", t.TempDir()); err == nil {
		t.Fatal("missing old manifest")
	}
	g.Manifest.Upstream.URL = "https://different.test/upstream.git"
	if err := g.upstreamLog(context.Background(), "app-v1", t.TempDir()); err != nil {
		t.Fatal("different upstream repositories should not be compared")
	}
	g.Manifest.Upstream = releaseUpstream()
	dir = t.TempDir()
	for _, previous := range []string{"app-v1", "missing"} {
		if err := g.upstreamLog(context.Background(), previous, dir); err != nil {
			t.Fatalf("a release asset has no upstream history (%s): %v", previous, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "upstream.log")); !os.IsNotExist(err) {
		t.Fatal("a release asset shouldn't produce upstream log")
	}
	release := "upstream:\n  release:\n    repo: owner/sources\n    tag: sources-app\n" +
		"    asset: app.apk\n    sha256: " + strings.Repeat("a", 64) + "\n" +
		"  version: 1.2.3\n  patch: 0\ntargets:\n  - name: linux\n    steps: [echo ok]\n"
	if err := os.WriteFile(build, []byte(release), 0o644); err != nil {
		t.Fatal(err)
	}
	gitRun(t, g.Root, "commit", "-aqm", "release asset")
	gitRun(t, g.Root, "tag", "app-v2")
	g.Manifest.Upstream = manifest.Upstream{URL: upstream, Ref: "v2"}
	dir = t.TempDir()
	if err := g.upstreamLog(context.Background(), "app-v2", dir); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "upstream.log")); !os.IsNotExist(err) {
		t.Fatal("a previous release asset shouldn't produce upstream log")
	}
}
func TestGenerator_makeContext(t *testing.T) {
	g := fixtureGenerator(t)
	ctx := context.Background()
	gitRun(t, g.Root, "init", "-q", "-b", "master")
	gitRun(t, g.Root, "add", ".")
	gitRun(t, g.Root, "commit", "-qm", "initial")
	gitRun(t, g.Root, "tag", "app-v1")
	files, err := g.PatchFiles()
	if err != nil {
		t.Fatal(err)
	}
	first := t.TempDir()
	if err := g.makeContext(ctx, first, files, 4096); err != nil {
		t.Fatal(err)
	}
	app, _ := os.ReadFile(filepath.Join(first, "app.md"))
	if !strings.Contains(string(app), "This is the first release") {
		t.Fatal(string(app))
	}
	patch, err := os.ReadFile(filepath.Join(first, "patches", "linux", "001.patch"))
	if err != nil || string(patch) != "Patch contents" {
		t.Fatalf("%q %v", patch, err)
	}
	attached, err := contextFiles(first)
	if err != nil || strings.Join(attached, " ") != "app.md patches.md" {
		t.Fatalf("%v %v", attached, err)
	}
	list, err := os.ReadFile(filepath.Join(first, "patches.md"))
	want := "1. patches/linux/001.patch (repository: sources/app/patches/001.patch)"
	if err != nil || string(list) != want {
		t.Fatalf("%q %v", list, err)
	}
	if _, err := contextFiles(filepath.Join(first, "missing")); err == nil {
		t.Fatal("missing context directory")
	}
	if err := os.WriteFile(
		filepath.Join(g.Root, "sources", "app", "README.md"),
		[]byte("Changed description"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(g.Root, "_shared"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(g.Root, "_shared", "tool"),
		[]byte("shared context\n"+strings.Repeat("large shared context line\n", 16384)),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(
		filepath.Join(g.Root, "other"),
		[]byte("out of scope"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	gitRun(t, g.Root, "add", ".")
	gitRun(t, g.Root, "commit", "-qm", "update")
	gitRun(t, g.Root, "tag", "app-v2")
	g.Tag = "app-v2"
	dir := t.TempDir()
	if err := g.makeContext(ctx, dir, files, 4096); err != nil {
		t.Fatal(err)
	}
	diff, err := os.ReadFile(filepath.Join(dir, "changes.diff"))
	if err != nil || !strings.Contains(string(diff), "shared context") ||
		strings.Contains(string(diff), "out of scope") {
		t.Fatalf("%s %v", diff, err)
	}
	if len(diff) < 400*1024 || strings.Contains(string(diff), "[truncated]") {
		t.Fatalf("truncated diff: %d bytes", len(diff))
	}
	paths := append([]string{"sources/app"}, g.Manifest.Shared...)
	full, err := ci.GitDiff(ctx, ci.WithGitDir(g.Root), ci.WithGitBase("app-v1"),
		ci.WithGitHead("app-v2"), ci.WithGitPaths(paths...))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(full, "Changed description") || string(diff) != full {
		t.Fatalf("changes.diff differs from the full diff: %d and %d bytes",
			len(diff), len(full))
	}
	attached, err = contextFiles(dir)
	if err != nil || strings.Join(attached, " ") != "app.md changes.log patches.md" {
		t.Fatalf("%v %v", attached, err)
	}
	app, _ = os.ReadFile(filepath.Join(dir, "app.md"))
	if strings.Contains(string(app), "first release") {
		t.Fatal(string(app))
	}
	if _, err := os.Stat(filepath.Join(dir, "upstream.log")); !os.IsNotExist(err) {
		t.Fatal("unchanged upstream shouldn't produce log")
	}
	g.Manifest.Upstream = releaseUpstream()
	dir = t.TempDir()
	if err := g.makeContext(ctx, dir, files, 4096); err != nil {
		t.Fatal(err)
	}
	app, _ = os.ReadFile(filepath.Join(dir, "app.md"))
	if !strings.Contains(string(app),
		"\nUpstream: owner/sources release sources-app asset app.apk\n") {
		t.Fatal(string(app))
	}
}
func TestGenerator_previousTagMask(t *testing.T) {
	for _, tt := range []struct {
		name, release, previous string
		tags                    []string
	}{
		{"foreign prefixes only", "pi-v0.85.1p000", "",
			[]string{"pi-web-v1.202609.0p015", "pi-subagents-v0.69.0p1"}},
		{"own tag before foreign tags", "pi-v0.85.1p001", "pi-v0.85.1p000",
			[]string{"pi-v0.85.1p000", "pi-web-v1.202609.0p015",
				"pi-subagents-v0.69.0p1"}},
		{"longer name ignores shorter one", "pi-web-v1.202609.0p016",
			"pi-web-v1.202609.0p015",
			[]string{"pi-web-v1.202609.0p015", "pi-v0.85.1p000"}},
		{"longer name without own tags", "pi-web-v1.202609.0p015", "",
			[]string{"pi-v0.85.1p000"}},
	} {
		t.Run(tt.name, func(t *testing.T) {
			g := fixtureGenerator(t)
			name := strings.SplitN(tt.release, "-v", 2)[0]
			if err := os.Rename(filepath.Join(g.Root, "sources", g.Name),
				filepath.Join(g.Root, "sources", name)); err != nil {
				t.Fatal(err)
			}
			g.Name, g.Tag = name, tt.release
			ctx := context.Background()
			gitRun(t, g.Root, "init", "-q", "-b", "master")
			gitRun(t, g.Root, "add", ".")
			gitRun(t, g.Root, "commit", "-qm", "initial")
			for _, tag := range append(tt.tags, tt.release) {
				gitRun(t, g.Root, "commit", "-qm", tag, "--allow-empty")
				gitRun(t, g.Root, "tag", "-am", tag, tag)
			}
			files, err := g.PatchFiles()
			if err != nil {
				t.Fatal(err)
			}
			dir := t.TempDir()
			if err := g.makeContext(ctx, dir, files, 4096); err != nil {
				t.Fatal(err)
			}
			app, _ := os.ReadFile(filepath.Join(dir, "app.md"))
			if first := strings.Contains(string(app), "first release"); first !=
				(tt.previous == "") {
				t.Fatalf("first release %v: %s", first, app)
			}
			var want []string
			for _, tag := range []string{tt.previous, tt.release} {
				if tag == "" {
					continue
				}
				hash, err := ci.CommandOutput(ctx, ci.WithCommand("git", "rev-parse",
					tag+"^{commit}"), ci.WithCommandDir(g.Root))
				if err != nil {
					t.Fatal(err)
				}
				want = append(want, strings.TrimSpace(hash))
			}
			got, err := g.commits(ctx)
			if err != nil || !reflect.DeepEqual(got, want) {
				t.Fatalf("%v, want %v, error %v", got, want, err)
			}
		})
	}
}

func replaceStdout(t *testing.T) *os.File {
	t.Helper()
	file, err := os.Create(filepath.Join(t.TempDir(), "stdout"))
	if err != nil {
		t.Fatal(err)
	}
	original := os.Stdout
	os.Stdout = file
	t.Cleanup(func() {
		os.Stdout = original
		_ = file.Close()
	})
	return file
}
func TestGenerator_extensions(t *testing.T) {
	type fields struct {
		Root     string
		Name     string
		Tag      string
		Manifest *manifest.Manifest
	}
	tests := []struct {
		name    string
		fields  fields
		env     string
		files   []string
		want    string
		wantErr bool
	}{
		{name: "unset"},
		{name: "absolute", env: "{root}/ext", files: []string{"ext/log.ts", "ext/retry.ts"},
			want: "{root}/ext"},
		{name: "relative", env: ".graves/github-actions/review-pi_dev",
			files: []string{".graves/github-actions/review-pi_dev/log.ts",
				".graves/github-actions/review-pi_dev/retry.ts"},
			want: "{root}/.graves/github-actions/review-pi_dev"},
		{name: "no retry.ts", env: "{root}/ext", files: []string{"ext/log.ts"},
			wantErr: true},
		{name: "log.ts is a directory", env: "{root}/ext",
			files: []string{"ext/log.ts/", "ext/retry.ts"}, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			root := t.TempDir()
			for _, file := range tt.files {
				path := filepath.Join(root, file)
				if strings.HasSuffix(file, "/") {
					err := os.MkdirAll(path, 0o755)
					if err != nil {
						t.Fatal(err)
					}
					continue
				}
				if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(path, []byte("export {}"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			t.Setenv("NOTES_EXTENSIONS", strings.ReplaceAll(tt.env, "{root}", root))
			g := &Generator{
				Root:     root,
				Name:     tt.fields.Name,
				Tag:      tt.fields.Tag,
				Manifest: tt.fields.Manifest,
			}
			got, err := g.extensions()
			if (err != nil) != tt.wantErr {
				t.Fatalf("Generator.extensions() error = %v, wantErr %v", err, tt.wantErr)
			}
			if tt.wantErr {
				if !strings.Contains(err.Error(), "NOTES_EXTENSIONS") {
					t.Fatalf("Generator.extensions() error = %v", err)
				}
				return
			}
			want := strings.ReplaceAll(tt.want, "{root}", root)
			if got != want {
				t.Errorf("Generator.extensions() = %v, want %v", got, want)
			}
		})
	}
}
func Test_writeConfig_Retries(t *testing.T) {
	type args struct {
		extensions bool
	}
	tests := []struct {
		name    string
		args    args
		retries string
		want    string
		wantErr bool
	}{
		{name: "no extensions ignore LLM_RETRIES", retries: "abc", want: `{}`},
		{name: "default", args: args{extensions: true},
			want: `{"llmRetries":111,"retry":{"enabled":false,` +
				`"provider":{"maxRetries":0}}}`},
		{name: "zero", args: args{extensions: true}, retries: "0",
			want: `{"llmRetries":0,"retry":{"enabled":false,` +
				`"provider":{"maxRetries":0}}}`},
		{name: "positive", args: args{extensions: true}, retries: "25",
			want: `{"llmRetries":25,"retry":{"enabled":false,` +
				`"provider":{"maxRetries":0}}}`},
		{name: "negative", args: args{extensions: true}, retries: "-1", wantErr: true},
		{name: "not a number", args: args{extensions: true}, retries: "abc",
			wantErr: true},
		{name: "above the safe integer", args: args{extensions: true},
			retries: "9007199254740992", wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			for key, value := range map[string]string{
				"LLM_URL": "https://llm.test", "LLM_NAME": "test-model",
				"LLM_KEY": "secret", "LLM_EFF": "", "LLM_RSN": "", "LLM_CTX": "",
				"LLM_MAX": "", "LLM_RETRIES": tt.retries,
			} {
				t.Setenv(key, value)
			}
			dir := t.TempDir()
			err := writeConfig(dir, tt.args.extensions)
			if (err != nil) != tt.wantErr {
				t.Fatalf("writeConfig() error = %v, wantErr %v", err, tt.wantErr)
			}
			if tt.wantErr {
				return
			}
			data, err := os.ReadFile(filepath.Join(dir, "settings.json"))
			if err != nil {
				t.Fatal(err)
			}
			var settings, got, want map[string]any
			if err := json.Unmarshal(data, &settings); err != nil {
				t.Fatal(err)
			}
			got = map[string]any{}
			for _, key := range []string{"retry", "llmRetries"} {
				if value, ok := settings[key]; ok {
					got[key] = value
				}
			}
			if err := json.Unmarshal([]byte(tt.want), &want); err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(got, want) {
				t.Errorf("writeConfig() retry settings = %v, want %v", got, want)
			}
		})
	}
}
func TestGenerator_containerArgs(t *testing.T) {
	type fields struct {
		Root     string
		Name     string
		Tag      string
		Manifest *manifest.Manifest
	}
	type args struct {
		dir     string
		cfg     string
		out     string
		ext     string
		files   []string
		commits []string
		budget  int
	}
	tests := []struct {
		name    string
		fields  fields
		args    args
		want    [][]string
		text    []string
		notWant []string
	}{
		{name: "extensions",
			args: args{dir: "/context", cfg: "/config", out: "/out", ext: "/ext",
				files: []string{"app.md"}, commits: []string{"1111111", "2222222"},
				budget: 123},
			want: [][]string{{"-v", "/out:/workspace/out"},
				{"-v", "/ext/log.ts:/opt/notes/log.ts:ro"},
				{"-v", "/ext/retry.ts:/opt/notes/retry.ts:ro"},
				{"--append-system-prompt", "/workspace/notes/prompt.md", "-e",
					"/opt/notes/log.ts", "-e", "/opt/notes/retry.ts", "-p"}},
			text: []string{"/workspace/out/notes.md", "wc -m", "123 characters"}},
		{name: "no extensions",
			args: args{dir: "/context", cfg: "/config", out: "/out",
				files: []string{"app.md"}, commits: []string{"1111111", "2222222"},
				budget: 123},
			want: [][]string{{"-v", "/out:/workspace/out"},
				{"--append-system-prompt", "/workspace/notes/prompt.md", "-p"}},
			text:    []string{"/workspace/out/notes.md", "wc -m", "123 characters"},
			notWant: []string{"/opt/notes/"}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := &Generator{
				Root:     "/repo",
				Name:     "app",
				Tag:      "app-v2",
				Manifest: &manifest.Manifest{},
			}
			got := g.containerArgs(tt.args.dir, tt.args.cfg, tt.args.out,
				tt.args.ext, tt.args.files, tt.args.commits, tt.args.budget)
			for _, want := range tt.want {
				found := false
				for i := 0; i+len(want) <= len(got) && !found; i++ {
					found = reflect.DeepEqual(got[i:i+len(want)], want)
				}
				if !found {
					t.Errorf("Generator.containerArgs() = %q, want %q in a row", got, want)
				}
			}
			message := ""
			for i, arg := range got {
				if arg == "-p" && i+1 < len(got) {
					message = got[i+1]
				}
			}
			for _, text := range tt.text {
				if !strings.Contains(message, text) {
					t.Errorf("Generator.containerArgs() message = %q, want %q", message, text)
				}
			}
			for _, notWant := range tt.notWant {
				for _, arg := range got {
					if strings.Contains(arg, notWant) {
						t.Errorf("Generator.containerArgs() = %q, not want %q", got, notWant)
					}
				}
			}
		})
	}
}
func TestGenerator_generateLLM(t *testing.T) {
	type fields struct {
		Root     string
		Name     string
		Tag      string
		Manifest *manifest.Manifest
	}
	type args struct {
		ctx      context.Context
		files    []string
		fallback string
		budget   int
	}
	tests := []struct {
		name      string
		fields    fields
		args      args
		mode      string
		wantCalls int
		want      string
	}{
		{name: "fits", fields: fields{Tag: "app-v1"}, mode: "fits", wantCalls: 1,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "Short notes."},
		{name: "missing", fields: fields{Tag: "app-v1"}, mode: "missing", wantCalls: 4,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "FALLBACK"},
		{name: "empty", fields: fields{Tag: "app-v1"}, mode: "empty", wantCalls: 4,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "FALLBACK"},
		{name: "over", fields: fields{Tag: "app-v1"}, mode: "over", wantCalls: 4,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "FALLBACK"},
		{name: "stale", fields: fields{Tag: "app-v1"}, mode: "stale", wantCalls: 4,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "FALLBACK"},
		{name: "link", fields: fields{Tag: "app-v1"}, mode: "link", wantCalls: 4,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "FALLBACK"},
		{name: "exit-error", fields: fields{Tag: "app-v1"}, mode: "exit-error",
			wantCalls: 1,
			args:      args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want:      "Short notes."},
		{name: "actions", fields: fields{Tag: "app-v1"}, mode: "actions", wantCalls: 1,
			args: args{ctx: context.Background(), fallback: "FALLBACK", budget: 50},
			want: "Short notes."},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			g := fixtureGenerator(t)
			g.Tag = tt.fields.Tag
			gitRun(t, g.Root, "init", "-q", "-b", "master")
			gitRun(t, g.Root, "add", ".")
			gitRun(t, g.Root, "commit", "-qm", "initial")
			gitRun(t, g.Root, "tag", "app-v1")
			files, err := g.PatchFiles()
			if err != nil {
				t.Fatal(err)
			}
			for _, key := range secretNames {
				t.Setenv(key, "")
			}
			for key, value := range map[string]string{"LLM_URL": "https://llm.test",
				"LLM_NAME": "model", "LLM_KEY": "not-a-real-key",
				"NOTES_EXTENSIONS": "", "GITHUB_ACTIONS": "", "LLM_RETRIES": ""} {
				t.Setenv(key, value)
			}
			host := filepath.Join(t.TempDir(), "host.txt")
			if err := os.WriteFile(host, []byte("Host file."), 0o644); err != nil {
				t.Fatal(err)
			}
			bin := t.TempDir()
			seen := filepath.Join(bin, "seen")
			t.Setenv("PODMAN_MODE", tt.mode)
			t.Setenv("PODMAN_SEEN", seen)
			t.Setenv("PODMAN_HOST_FILE", host)
			t.Setenv("PODMAN_STDOUT", "")
			var stdout *os.File
			if tt.mode == "actions" {
				t.Setenv("GITHUB_ACTIONS", "true")
				t.Setenv("PODMAN_STDOUT", "::set-output name=matrix::{}")
				stdout = replaceStdout(t)
			}
			// The fake container reports whether a previous notes.md is still in the
			// output mount, logs to both streams and writes the notes by mode.
			script := `#!/usr/bin/env bash
set -euo pipefail
[[ $1 == run ]] || exit 0
out=
for arg in "$@"; do
	if [[ ${arg} == *:/workspace/out ]]; then
		out=${arg%:/workspace/out}
	fi
done
if [[ -e ${out}/notes.md || -L ${out}/notes.md ]]; then
	echo present >>"${PODMAN_SEEN}"
else
	echo absent >>"${PODMAN_SEEN}"
fi
echo 'container log'
echo 'container error' >&2
if [[ -n ${PODMAN_STDOUT} ]]; then
	echo "${PODMAN_STDOUT}"
fi
case ${PODMAN_MODE} in
fits | exit-error | actions) printf 'Short notes.' >"${out}/notes.md" ;;
empty) : >"${out}/notes.md" ;;
over | stale) printf 'x%.0s' {1..51} >"${out}/notes.md" ;;
link) ln -s "${PODMAN_HOST_FILE}" "${out}/notes.md" ;;
esac
if [[ ${PODMAN_MODE} == exit-error ]]; then
	exit 1
fi
`
			err = os.WriteFile(filepath.Join(bin, "podman"), []byte(script), 0o755)
			if err != nil {
				t.Fatal(err)
			}
			t.Setenv("PATH", bin+string(os.PathListSeparator)+os.Getenv("PATH"))
			originalPackages, originalPause := ensurePackages, pause
			ensurePackages = func(context.Context, []string,
				ci.EnsurePackagesOptions) error {
				return nil
			}
			pause = func(context.Context, time.Duration) error { return nil }
			t.Cleanup(func() {
				ensurePackages, pause = originalPackages, originalPause
			})
			if tt.args.files != nil {
				files = tt.args.files
			}
			got := g.generateLLM(tt.args.ctx, files, tt.args.fallback, tt.args.budget)
			if got != tt.want {
				t.Errorf("Generator.generateLLM() = %v, want %v", got, tt.want)
			}
			data, err := os.ReadFile(seen)
			if err != nil {
				t.Fatal(err)
			}
			calls := strings.Fields(string(data))
			if len(calls) != tt.wantCalls {
				t.Errorf("podman run calls = %v, want %d", calls, tt.wantCalls)
			}
			for _, call := range calls {
				if call != "absent" {
					t.Errorf("notes.md of an earlier call was not removed: %v", calls)
				}
			}
			if stdout == nil {
				return
			}
			log, err := os.ReadFile(stdout.Name())
			if err != nil {
				t.Fatal(err)
			}
			lines := strings.Split(string(log), "\n")
			stop, command, resume := -1, -1, -1
			token := ""
			for i, line := range lines {
				switch {
				case strings.HasPrefix(line, "::stop-commands::"):
					stop, token = i, strings.TrimPrefix(line, "::stop-commands::")
				case line == "::set-output name=matrix::{}":
					command = i
				case token != "" && line == "::"+token+"::":
					resume = i
				}
			}
			for _, want := range []string{"container log", "container error"} {
				if !strings.Contains("\n"+string(log), "\n"+want+"\n") {
					t.Errorf("%q is not in the stdout of prepare:\n%s", want, log)
				}
			}
			if token == "" || stop >= command || command >= resume {
				t.Errorf("workflow commands are not stopped around the log:\n%s", log)
			}
		})
	}
}
func Test_withoutCommands(t *testing.T) {
	errRun := errors.New("run failed")
	type args struct {
		run func() error
	}
	tests := []struct {
		name    string
		args    args
		actions string
		runErr  error
		wantErr bool
	}{
		{name: "actions", actions: "true", runErr: errRun, wantErr: true},
		{name: "outside actions"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			t.Setenv("GITHUB_ACTIONS", tt.actions)
			stdout := replaceStdout(t)
			tt.args.run = func() error {
				_, _ = os.Stdout.WriteString("log")
				return tt.runErr
			}
			err := withoutCommands(tt.args.run)
			if (err != nil) != tt.wantErr || err != tt.runErr {
				t.Errorf("withoutCommands() error = %v, wantErr %v", err, tt.wantErr)
			}
			data, readErr := os.ReadFile(stdout.Name())
			if readErr != nil {
				t.Fatal(readErr)
			}
			if tt.actions == "" {
				if string(data) != "log" {
					t.Errorf("withoutCommands() output = %q, want %q", data, "log")
				}
				return
			}
			parts := strings.Split(string(data), "\n")
			token := strings.TrimPrefix(parts[0], "::stop-commands::")
			raw, hexErr := hex.DecodeString(token)
			if len(parts) != 4 || token == parts[0] || len(raw) != 16 || hexErr != nil ||
				hex.EncodeToString(raw) != token || parts[1] != "log" ||
				parts[2] != "::"+token+"::" || parts[3] != "" {
				t.Errorf("withoutCommands() output = %q", data)
			}
		})
	}
}
