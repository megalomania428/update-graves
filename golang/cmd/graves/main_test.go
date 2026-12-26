package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	ci "github.com/megalomania428/go-lib-ci"
	"github.com/megalomania428/update-graves/golang/internal/selector"
	"gopkg.in/yaml.v3"
)

func cliFixture(t *testing.T) string {
	t.Helper()
	root := t.TempDir()
	for _, name := range []string{"opencode", "pi-web"} {
		dir := filepath.Join(root, "sources", name)
		if err := os.MkdirAll(filepath.Join(dir, "scripts"), 0o755); err != nil {
			t.Fatal(err)
		}
		data := "upstream: {url: 'https://example.test/repo', ref: v1, patch: 0}\n" +
			"targets:\n"
		targets := []string{"npm"}
		if name == "opencode" {
			targets = []string{"linux", "windows"}
		}
		for _, target := range targets {
			data += "  - name: " + target + "\n    steps: [echo ok]\n"
			if name == "opencode" {
				data += "    cache: {paths: ['~/.cache/app'], key_files: ['scripts/**']}\n"
			}
		}
		if name == "pi-web" {
			data += "tests:\n  cache: {paths: ['~/.npm'], key_files: ['scripts/**']}\n" +
				"  jobs: [{name: part, timeout: 9, steps: [echo part]}]\n" +
				"  steps: [echo ok]\n"
		}
		for file, value := range map[string]string{
			"build.yaml":       data,
			"README.md":        "Description",
			"scripts/build.sh": "echo ok\n",
		} {
			if err := os.WriteFile(filepath.Join(dir, file), []byte(value), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	dir := filepath.Join(root, "sources", "app")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(appAsset))
	data := "upstream:\n  release: {repo: owner/sources, tag: sources-app, " +
		"asset: app.apk, sha256: " + hex.EncodeToString(sum[:]) + "}\n" +
		"  version: 1.2.3\n  patch: 0\n" +
		"release:\n  targets: [{type: repo, repo: bunker}]\n" +
		"targets:\n  - name: android\n    secrets: [SIGN_KEY]\n    steps: [echo ok]\n"
	for file, value := range map[string]string{"build.yaml": data, "README.md": "App"} {
		if err := os.WriteFile(filepath.Join(dir, file), []byte(value), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return root
}

// appAsset is the body of the app.apk release asset of the app fixture recipe.
const appAsset = "apk body"

// captureStdout returns everything fn writes to os.Stdout.
func captureStdout(t *testing.T, fn func()) string {
	t.Helper()
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	saved := os.Stdout
	os.Stdout = w
	done := make(chan string)
	go func() {
		data, _ := io.ReadAll(r)
		done <- string(data)
	}()
	defer func() { os.Stdout = saved }()
	fn()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return <-done
}
func captureStderr(t *testing.T, fn func()) string {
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
	fn()
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return <-done
}
func readOutputs(t *testing.T, file string) map[string]string {
	t.Helper()
	data, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	out := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
		key, value, _ := strings.Cut(line, "=")
		out[key] = value
	}
	return out
}
func Test_prepare(t *testing.T) {
	root := cliFixture(t)
	out := filepath.Join(t.TempDir(), "outputs")
	t.Setenv("GITHUB_OUTPUT", out)
	t.Setenv("GITHUB_REPOSITORY", "owner/repo")
	t.Setenv("GITHUB_REF_NAME", "feature")
	t.Setenv("GITHUB_EVENT_NAME", "workflow_dispatch")
	t.Setenv("GRAVES_SOURCES", "pi-web opencode app")
	t.Setenv("GRAVES_DRY_RUN", "1")
	var err error
	stdout := captureStdout(t, func() { err = prepare(context.Background(), root, true) })
	if err != nil {
		t.Fatal(err)
	}
	values := readOutputs(t, out)
	var matrix selector.Matrix
	if err := json.Unmarshal([]byte(values["matrix"]), &matrix); err != nil {
		t.Fatal(err)
	}
	if _, ok := values["release_id"]; ok || values["mode"] != "draft" ||
		values["has_jobs"] != "true" || values["telegram"] != "false" ||
		len(matrix.Include) != 3 || matrix.Include[0].Source != "app" ||
		matrix.Include[0].HasTests || len(matrix.Include[0].Builds.Include) != 1 ||
		len(matrix.Include[1].Builds.Include) != 2 ||
		len(matrix.Include[2].Builds.Include) != 1 {
		t.Fatal(values)
	}
	app := matrix.Include[0].Builds.Include[0]
	// A manual run starts both tests jobs of pi-web; its target takes the cache key of
	// the job named tests, and the job of tests.jobs has its own key.
	pi := matrix.Include[2]
	if app.CacheKey != "" || app.ReleaseRepo != "owner/bunker" ||
		fmt.Sprint(app.Secrets) != "[SIGN_KEY]" ||
		matrix.Include[1].Builds.Include[0].CacheKey == "" ||
		!pi.HasTests || pi.Tests == nil || len(pi.Tests.Include) != 2 ||
		pi.Tests.Include[0].Target != "tests" || pi.Tests.Include[0].CacheKey == "" ||
		pi.Tests.Include[1].Target != "tests-part" || pi.Tests.Include[1].Timeout != 9 ||
		!strings.HasPrefix(pi.Tests.Include[1].CacheKey, "graves-pi-web-tests-part-") ||
		pi.Builds.Include[0].CacheKey != pi.Tests.Include[0].CacheKey {
		t.Fatal(values)
	}
	for _, p := range matrix.Include {
		for _, e := range p.Builds.Include {
			if e.ReleaseID != 0 || (e.Source != "app" && e.ReleaseRepo != "owner/repo") {
				t.Fatal(values)
			}
		}
	}
	for _, line := range []string{
		"DRY-RUN ensure release owner/bunker v999 draft=true\n",
		"DRY-RUN ensure release owner/repo v999 draft=true\n",
	} {
		if strings.Count(stdout, line) != 1 {
			t.Fatal(stdout)
		}
	}
	t.Setenv("GITHUB_EVENT_NAME", "push")
	t.Setenv("GITHUB_REF_TYPE", "tag")
	t.Setenv("GITHUB_REF_NAME", "pi-web-v1.202609.0p1")
	if err := prepare(context.Background(), root, true); err != nil {
		t.Fatal(err)
	}
	values = readOutputs(t, out)
	if values["mode"] != "release" || values["tag"] != "pi-web-v1.202609.0p1" {
		t.Fatal(values)
	}
	// A tag runs no tests job, as a recipe without one, and keeps the cache key of it.
	var tagged selector.Matrix
	if err := json.Unmarshal([]byte(values["matrix"]), &tagged); err != nil {
		t.Fatal(err)
	}
	if len(tagged.Include) != 1 || tagged.Include[0].HasTests ||
		tagged.Include[0].Tests != nil ||
		!strings.Contains(values["matrix"], `"has_tests":false,"tests":null`) ||
		tagged.Include[0].Builds.Include[0].CacheKey != pi.Tests.Include[0].CacheKey {
		t.Fatal(values)
	}
	data, err := os.ReadFile(filepath.Join(root, ".graves", "notes", "notes.md"))
	if err != nil || !strings.Contains(string(data), "Generated without LLM") {
		t.Fatalf("%s %v", data, err)
	}
	t.Setenv("GITHUB_REF_NAME", "app-v1.2.3p0")
	stdout = captureStdout(t, func() { err = prepare(context.Background(), root, true) })
	if err != nil || !strings.Contains(stdout,
		"DRY-RUN ensure release owner/bunker app-v1.2.3p0 draft=false\n") ||
		strings.Contains(stdout, "owner/repo") {
		t.Fatalf("%s %v", stdout, err)
	}
	data, err = os.ReadFile(filepath.Join(root, ".graves", "notes", "notes.md"))
	if err != nil || !strings.Contains(string(data),
		"Upstream: owner/sources release sources-app asset app.apk") {
		t.Fatalf("%s %v", data, err)
	}
	t.Setenv("GITHUB_REF_NAME", "nope-v1")
	if err := prepare(context.Background(), root, true); err == nil {
		t.Fatal("bad tag")
	}
	t.Setenv("GITHUB_REF_TYPE", "branch")
	if err := prepare(context.Background(), root, true); err == nil {
		t.Fatal("branch build")
	}
	t.Setenv("GITHUB_EVENT_NAME", "schedule")
	if err := prepare(context.Background(), root, true); err == nil {
		t.Fatal("schedule build")
	}
	// A deleted dependency stays out of the matrix of its dependent and of others.
	recipe := filepath.Join(root, "sources", "pi-web", "build.yaml")
	data, err = os.ReadFile(recipe)
	if err != nil {
		t.Fatal(err)
	}
	data = []byte(strings.Replace(string(data), "tests:\n",
		"tests:\n  deps: [{source: ghost, target: npm}]\n", 1))
	if err := os.WriteFile(recipe, data, 0o644); err != nil {
		t.Fatal(err)
	}
	t.Setenv("GITHUB_EVENT_NAME", "workflow_dispatch")
	t.Setenv("GRAVES_SOURCES", "pi-web opencode")
	stderr := captureStderr(t, func() {
		err = prepare(context.Background(), root, true)
	})
	if err != nil {
		t.Fatalf("a deleted dependency blocks the draft matrix: %v", err)
	}
	if !strings.Contains(stderr, "prepare: pi-web: ") ||
		!strings.Contains(stderr, "unknown source ghost") {
		t.Errorf("a deleted dependency is not reported:\n%s", stderr)
	}
	values = readOutputs(t, out)
	var drafted selector.Matrix
	if err := json.Unmarshal([]byte(values["matrix"]), &drafted); err != nil {
		t.Fatal(err)
	}
	if values["mode"] != "draft" || values["has_jobs"] != "true" ||
		len(drafted.Include) != 2 || drafted.Include[0].Source != "opencode" ||
		drafted.Include[1].Source != "pi-web" || !drafted.Include[1].HasTests {
		t.Errorf("matrix of a deleted dependency: %v", values)
	}
	t.Setenv("GITHUB_EVENT_NAME", "push")
	t.Setenv("GITHUB_REF_TYPE", "tag")
	t.Setenv("GITHUB_REF_NAME", "pi-web-v1.202609.0p1")
	if err := prepare(context.Background(), root, true); err != nil {
		t.Fatalf("a deleted dependency blocks the release of its dependent: %v", err)
	}
}
func Test_preparePullRequest(t *testing.T) {
	root := cliFixture(t)
	ctx := context.Background()
	git := func(args ...string) {
		t.Helper()
		if err := ci.RunCommand(
			ctx,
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
	git("init", "-q", "-b", "master")
	git("add", ".")
	git("commit", "-qm", "initial")
	git("update-ref", "refs/remotes/origin/master", "HEAD")
	if err := os.WriteFile(
		filepath.Join(root, "common"),
		[]byte("common code"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	git("add", ".")
	git("commit", "-qm", "common")
	out := filepath.Join(t.TempDir(), "output")
	t.Setenv("GITHUB_EVENT_NAME", "pull_request")
	t.Setenv("GITHUB_BASE_REF", "master")
	t.Setenv("GITHUB_EVENT_PATH", "")
	t.Setenv("GITHUB_OUTPUT", out)
	t.Setenv("GITHUB_REPOSITORY", "owner/repo")
	if err := prepare(ctx, root, true); err != nil {
		t.Fatal(err)
	}
	if values := readOutputs(t, out); values["has_jobs"] != "false" ||
		values["matrix"] != `{"include":[]}` {
		t.Fatal(values)
	}
	if err := os.WriteFile(
		filepath.Join(root, "sources", "pi-web", "README.md"),
		[]byte("changed"),
		0o644,
	); err != nil {
		t.Fatal(err)
	}
	git("add", ".")
	git("commit", "-qm", "app")
	if err := prepare(ctx, root, true); err != nil {
		t.Fatal(err)
	}
	var matrix selector.Matrix
	err := json.Unmarshal([]byte(readOutputs(t, out)["matrix"]), &matrix)
	if err != nil || len(matrix.Include) != 1 || matrix.Include[0].Source != "pi-web" {
		t.Fatalf("%+v %v", matrix, err)
	}
}
func Test_executeFetchRelease(t *testing.T) {
	root := cliFixture(t)
	var server *httptest.Server
	handler := func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/repos/owner/sources/releases/tags/sources-app":
			sum := sha256.Sum256([]byte(appAsset))
			_, _ = fmt.Fprintf(w, `{"tag_name":"sources-app","assets":[{"name":"app.apk",`+
				`"url":"%s/download/app.apk","digest":"sha256:%x"}]}`, server.URL, sum)
		case "/download/app.apk":
			_, _ = io.WriteString(w, appAsset)
		default:
			http.NotFound(w, r)
		}
	}
	server = httptest.NewServer(http.HandlerFunc(handler))
	t.Cleanup(server.Close)
	out := filepath.Join(t.TempDir(), "outputs")
	t.Setenv("GITHUB_API_URL", server.URL)
	t.Setenv("GITHUB_OUTPUT", out)
	t.Setenv("RELEASES_TOKEN", "")
	t.Setenv("GRAVES_SOURCE", "app")
	t.Setenv("GRAVES_TARGET", "android")
	t.Setenv("GRAVES_MODE", "draft")
	if err := execute(context.Background(), root, "fetch"); err != nil {
		t.Fatal(err)
	}
	sum := sha256.Sum256([]byte(appAsset))
	if got := readOutputs(t, out)["sha"]; got != hex.EncodeToString(sum[:]) {
		t.Fatal(got)
	}
	data, err := os.ReadFile(filepath.Join(root, ".graves", "upstream", "app.apk"))
	if err != nil || string(data) != appAsset {
		t.Fatalf("%q %v", data, err)
	}
}
func Test_run(t *testing.T) {
	for _, args := range [][]string{nil, {"unknown"}, {"prepare", "extra"}} {
		if got := run(context.Background(), args); got != 2 {
			t.Fatal(got)
		}
	}
	for _, args := range [][]string{{"help"}, {"-h"}, {"--help"}} {
		if got := run(context.Background(), args); got != 0 {
			t.Fatal(got)
		}
	}
	t.Setenv("GITHUB_EVENT_NAME", "schedule")
	if got := run(context.Background(), []string{"prepare"}); got != 1 {
		t.Fatal(got)
	}
	// The command removes .graves/deps-work of the repository it runs in.
	temp := t.TempDir()
	if err := ci.RunCommand(context.Background(),
		ci.WithCommand("git", "init", "-q"), ci.WithCommandDir(temp)); err != nil {
		t.Fatal(err)
	}
	t.Chdir(temp)
	t.Setenv("GRAVES_SOURCE", "")
	if got := run(context.Background(), []string{"deps"}); got != 1 {
		t.Fatalf("deps is not a known subcommand: %d", got)
	}
	out := captureStdout(t, func() { run(context.Background(), []string{"help"}) })
	if !strings.Contains(out, "usage: graves <prepare|fetch|deps|build|upload|telegram>") {
		t.Fatal(out)
	}
	t.Run("fetch checks the token of dependencies first", func(t *testing.T) {
		root := cliFixture(t)
		sum := sha256.Sum256([]byte(appAsset))
		data := "upstream:\n  release: {repo: owner/sources, tag: sources-app, " +
			"asset: app.apk, sha256: " + hex.EncodeToString(sum[:]) + "}\n" +
			"  version: 1.2.3\n  patch: 0\ntests:\n  steps: [echo ok]\n  deps:\n" +
			"    - {source: pi-web, target: npm}\ntargets:\n  - name: android\n" +
			"    steps: [echo ok]\n"
		dir := filepath.Join(root, "sources", "user")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "build.yaml"), []byte(data),
			0o644); err != nil {
			t.Fatal(err)
		}
		t.Setenv("GITHUB_ACTIONS", "true")
		t.Setenv("RELEASES_TOKEN", "")
		t.Setenv("GITHUB_API_URL", "http://127.0.0.1:1")
		t.Setenv("GRAVES_SOURCE", "user")
		t.Setenv("GRAVES_MODE", "draft")
		t.Setenv("GRAVES_TARGET", "tests")
		err := execute(context.Background(), root, "fetch")
		if err == nil || !strings.Contains(err.Error(), "RELEASES_TOKEN is empty: the "+
			"fetch step needs secrets.BUNKER_RELEASES_TOKEN") {
			t.Fatalf("execute() error = %v", err)
		}
		if _, err := os.Stat(filepath.Join(root, ".graves")); !os.IsNotExist(err) {
			t.Fatalf("fetch started before the token check: %v", err)
		}
	})
	for _, tt := range []struct{ name, source, mode, target string }{
		{"missing manifest", "ghost", "draft", "android"},
		{"wrong mode", "app", "weekly", "android"},
		{"unknown target", "app", "draft", "ghost"},
		{"no dependencies", "app", "draft", "android"},
	} {
		t.Run("deps "+tt.name, func(t *testing.T) {
			root := cliFixture(t)
			work := filepath.Join(root, ".graves", "deps-work", "pi", "npm")
			if err := os.MkdirAll(work, 0o755); err != nil {
				t.Fatal(err)
			}
			t.Setenv("GRAVES_SOURCE", tt.source)
			t.Setenv("GRAVES_MODE", tt.mode)
			t.Setenv("GRAVES_TARGET", tt.target)
			err := execute(context.Background(), root, "deps")
			if (err == nil) != (tt.name == "no dependencies") {
				t.Fatalf("execute() error = %v", err)
			}
			_, err = os.Stat(filepath.Join(root, ".graves", "deps-work"))
			if !os.IsNotExist(err) {
				t.Fatalf("deps-work survived: %v", err)
			}
		})
	}
}
func TestWorkflowContract(t *testing.T) {
	load := func(name string) map[string]any {
		t.Helper()
		file := filepath.Join("..", "..", "..", ".github", "workflows", name)
		data, err := os.ReadFile(file)
		if err != nil {
			t.Fatal(err)
		}
		var workflow map[string]any
		if err := yaml.Unmarshal(data, &workflow); err != nil {
			t.Fatal(err)
		}
		return workflow
	}
	build := load("build.yaml")
	events := build["on"].(map[string]any)
	if _, exists := events["schedule"]; exists {
		t.Fatal("scheduled application build")
	}
	if _, exists := events["push"].(map[string]any)["branches"]; exists {
		t.Fatal("branch application build")
	}
	jobs := build["jobs"].(map[string]any)
	pipeline := load("pipeline.yaml")["jobs"].(map[string]any)
	// A job calling a reusable workflow has no steps.
	steps := func(job any) []map[string]any {
		raw, _ := job.(map[string]any)["steps"].([]any)
		list := make([]map[string]any, 0, len(raw))
		for _, step := range raw {
			list = append(list, step.(map[string]any))
		}
		return list
	}
	for _, job := range []any{jobs["prepare"], pipeline["build"]} {
		for _, step := range steps(job) {
			uses, _ := step["uses"].(string)
			if !strings.HasPrefix(uses, "actions/upload-artifact@") {
				continue
			}
			settings := step["with"].(map[string]any)
			if settings["include-hidden-files"] != true ||
				settings["if-no-files-found"] != "error" {
				t.Fatal("hidden .graves artifacts would be silently omitted")
			}
		}
	}
	tests := load("repo-test.yaml")["jobs"].(map[string]any)
	allGreen, _ := tests["all-green"].(map[string]any)
	if fmt.Sprintf("%#v", allGreen["needs"]) !=
		`[]interface {}{"tests", "linters", "MegaLinter"}` ||
		allGreen["if"] != "always() && github.event_name == 'pull_request' && "+
			"(github.event.pull_request.head.repo.full_name == github.repository && "+
			"github.event.pull_request.user.login != 'dependabot[bot]')" {
		t.Fatalf("all-green job: needs %v, if %q", allGreen["needs"], allGreen["if"])
	}
	pipedSteps := 0
	for _, raw := range tests["linters"].(map[string]any)["steps"].([]any) {
		step := raw.(map[string]any)
		run, _ := step["run"].(string)
		if !strings.Contains(run, "| bash") {
			continue
		}
		pipedSteps++
		if step["shell"] != "bash" {
			t.Fatalf("linters step %q pipes into bash without shell: bash, "+
				"so a failed download would pass; shell is %v",
				step["name"], step["shell"])
		}
	}
	if pipedSteps == 0 {
		t.Fatal("linters job has no step piping a script into bash")
	}
	for _, name := range []string{"tests", "linters", "MegaLinter"} {
		job := tests[name].(map[string]any)
		guard := job["if"].(string)
		if !strings.Contains(guard, "dependabot[bot]") ||
			!strings.Contains(guard, "head.repo.full_name == github.repository") {
			t.Fatal("untrusted PR guard missing")
		}
	}
	for _, workflowJobs := range []map[string]any{jobs, pipeline, tests} {
		for name, job := range workflowJobs {
			for _, step := range steps(job) {
				settings, ok := step["with"].(map[string]any)
				if ok && settings["repository"] == "megalomania428/go-lib-ci" {
					t.Fatalf("%s checks out go-lib-ci instead of using the Go module", name)
				}
			}
		}
	}
	for _, workflowJobs := range []map[string]any{jobs, pipeline} {
		for jobName, rawJob := range workflowJobs {
			job := rawJob.(map[string]any)
			if env, ok := job["env"].(map[string]any); ok {
				if _, exists := env["RELEASES_TOKEN"]; exists {
					t.Fatalf("job %s exposes RELEASES_TOKEN to all its steps", jobName)
				}
			}
			for _, step := range steps(job) {
				name, _ := step["name"].(string)
				env, _ := step["env"].(map[string]any)
				_, exposed := env["RELEASES_TOKEN"]
				allowed := name == "prepare matrix, releases and notes" ||
					name == "fetch upstream and downloads" || name == "upload assets"
				if exposed != allowed {
					t.Fatalf("%s/%s: RELEASES_TOKEN exposed %t, expected %t",
						jobName, name, exposed, allowed)
				}
			}
		}
	}
	caller := jobs["build"].(map[string]any)
	with, _ := caller["with"].(map[string]any)
	if caller["uses"] != "./.github/workflows/pipeline.yaml" ||
		caller["secrets"] != "inherit" ||
		with["has_tests"] != "${{ matrix.has_tests }}" ||
		with["tests"] != "${{ toJSON(matrix.tests) }}" ||
		with["builds"] != "${{ toJSON(matrix.builds) }}" {
		t.Fatalf("build job does not call the source pipeline: %v", caller)
	}
	testsJob := pipeline["tests"].(map[string]any)
	strategy, _ := testsJob["strategy"].(map[string]any)
	if testsJob["if"] != "inputs.has_tests" ||
		testsJob["name"] != "${{ matrix.target }}" || len(strategy) != 2 ||
		strategy["fail-fast"] != false ||
		strategy["matrix"] != "${{ fromJSON(inputs.tests) }}" {
		t.Fatalf("tests jobs are not a matrix run only with tests: if %v, name %v, "+
			"strategy %v",
			testsJob["if"], testsJob["name"], testsJob["strategy"])
	}
	// Every runner of the matrix runs the steps of its own entry.
	testsEnv, _ := testsJob["env"].(map[string]any)
	if testsEnv["GRAVES_TARGET"] != "${{ matrix.target }}" {
		t.Fatalf("GRAVES_TARGET of the tests jobs is %v", testsEnv["GRAVES_TARGET"])
	}
	buildJob := pipeline["build"].(map[string]any)
	if buildJob["needs"] != "tests" || buildJob["if"] != "${{ !cancelled() && "+
		"(needs.tests.result == 'success' || needs.tests.result == 'skipped') }}" {
		t.Fatalf("builds do not wait for the tests job: needs %v, if %v",
			buildJob["needs"], buildJob["if"])
	}
	var packageStep map[string]any
	for _, step := range steps(buildJob) {
		if step["name"] == "build and package" {
			packageStep = step
		}
	}
	env, _ := packageStep["env"].(map[string]any)
	key, _ := env["APK_SIGNING_KEY"].(string)
	cert, _ := env["APK_SIGNING_CERT"].(string)
	if len(env) != 2 ||
		!strings.Contains(key, "contains(matrix.secrets, 'APK_SIGNING_KEY')") ||
		!strings.Contains(cert, "contains(matrix.vars, 'APK_SIGNING_CERT')") {
		t.Fatalf("build and package env: %v", env)
	}
	jobEnv, _ := buildJob["env"].(map[string]any)
	if jobEnv["GRAVES_RELEASE_ID"] != "${{ matrix.release_id }}" ||
		jobEnv["GRAVES_RELEASE_REPO"] != "${{ matrix.release_repo }}" {
		t.Fatalf("release entry is not taken from the matrix: %v", jobEnv)
	}
	for _, step := range steps(pipeline["tests"]) {
		env, _ := step["env"].(map[string]any)
		_, signKey := env["APK_SIGNING_KEY"]
		_, signCert := env["APK_SIGNING_CERT"]
		if (signKey || signCert) && step["name"] != "build dependencies" ||
			step["name"] == "upload assets" {
			t.Fatalf("tests step %v signs or uploads", step["name"])
		}
	}
	var order []string
	var depsStep map[string]any
	for _, step := range steps(pipeline["tests"]) {
		name, _ := step["name"].(string)
		order = append(order, name)
		if name == "build dependencies" {
			depsStep = step
		}
	}
	at := slices.Index(order, "fetch upstream and downloads")
	if at < 0 || len(order) < at+3 || order[at+1] != "build dependencies" ||
		order[at+2] != "restore cache" || slices.Contains(order[at+2:], "build dependencies") {
		t.Fatalf("build dependencies is not between fetch and restore cache: %v", order)
	}
	if depsStep["run"] != `"${RUNNER_TEMP}/graves" deps` {
		t.Fatalf("build dependencies runs %v", depsStep["run"])
	}
	if _, guarded := depsStep["if"]; guarded {
		t.Fatalf("build dependencies has a condition: %v", depsStep["if"])
	}
	testsJobEnv, _ := pipeline["tests"].(map[string]any)["env"].(map[string]any)
	for name := range env {
		if _, exposed := testsJobEnv[name]; exposed {
			t.Errorf("env of the tests job exposes %s of build and package", name)
		}
	}
	depsEnv, _ := depsStep["env"].(map[string]any)
	if len(depsEnv) != len(env) || len(depsEnv) == 0 {
		t.Fatalf("build dependencies env %v differs from build and package env %v",
			depsEnv, env)
	}
	// Every job reads its own matrix entry, so the tests entry gives the names to
	// build dependencies exactly as the build entry gives them to build and package.
	for name, raw := range env {
		got, _ := depsEnv[name].(string)
		want, _ := raw.(string)
		if got != want {
			t.Errorf("%s of build dependencies is %q, build and package has %q",
				name, got, want)
		}
	}
	for _, name := range []string{"build.yaml", "pipeline.yaml"} {
		text, err := os.ReadFile(filepath.Join("..", "..", "..", ".github", "workflows", name))
		if err != nil {
			t.Fatal(err)
		}
		for _, banned := range []string{
			"toJSON(secrets)", "secrets[", "rev-parse", "outputs.release_id",
		} {
			if strings.Contains(string(text), banned) {
				t.Fatalf("%s contains %s", name, banned)
			}
		}
	}
}
func Test_guardPR(t *testing.T) {
	file := filepath.Join(t.TempDir(), "event.json")
	t.Setenv("GITHUB_EVENT_PATH", file)
	t.Setenv("GITHUB_REPOSITORY", "owner/repo")
	for _, tt := range []struct {
		repo, user string
		fail       bool
	}{{
		"owner/repo",
		"human",
		false,
	}, {
		"fork/repo",
		"human",
		true,
	}, {
		"owner/repo",
		"dependabot[bot]",
		true,
	}} {
		data, _ := json.Marshal(
			map[string]any{
				"pull_request": map[string]any{
					"head": map[string]any{"repo": map[string]any{"full_name": tt.repo}},
					"user": map[string]string{"login": tt.user},
				},
			},
		)
		if err := os.WriteFile(file, data, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := guardPR(); (err != nil) != tt.fail {
			t.Fatalf("%+v %v", tt, err)
		}
	}
	if err := os.WriteFile(file, []byte("broken"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := guardPR(); err == nil {
		t.Fatal("invalid event")
	}
}
