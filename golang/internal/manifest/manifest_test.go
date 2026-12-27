// cspell:ignore testsx
package manifest

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

const validYAML = "upstream:\n  url: https://example.test/upstream.git\n" +
	"  ref: v1.2.3\n  patch: 0\nshared: [_shared/tool]\nrelease:\n" +
	"  notes_limit: 4096\n  targets:\n    - type: self\n    - type: repo\n" +
	"      repo: private-releases\n    - type: telegram\n      chat: '@releases'\n" +
	"targets:\n  - name: linux\n    patches: [patches/common]\n    cache:\n" +
	"      paths: ['~/.cache/app']\n      key_files: ['scripts/**']\n" +
	"    steps: [bash scripts/build.sh]\n"

// The block style keeps values with '?' and '#' intact, unlike the flow style.
var validRelease = "upstream:\n  release:\n    repo: owner/sources\n" +
	"    tag: sources-app\n    asset: app.apk\n    sha256: " + strings.Repeat("a", 64) +
	"\n  version: 1.2.3\n  patch: 0\ntargets:\n  - name: android\n    downloads:\n" +
	"      - repo: owner/tools\n        tag: v1.0.0\n        asset: tool.jar\n" +
	"        sha256: " + strings.Repeat("b", 64) + "\n    secrets: [SIGN_KEY]\n" +
	"    vars: [SIGN_CERT]\n    steps: [bash scripts/build.sh]\n"

func TestDecode(t *testing.T) {
	for _, tt := range []struct{ name, from, to, field string }{
		{"url", "  url: https://example.test/upstream.git", "  url: ''", "upstream.url"},
		{"ref", "  ref: v1.2.3", "  ref: ''", "upstream.ref"},
		{"patch required", "  patch: 0\n", "", "upstream.patch"},
		{"patch negative", "patch: 0", "patch: -1", "upstream.patch"},
		{"shared root", "_shared/tool", "scripts/tool", "shared[0]"},
		{"shared escape", "_shared/tool", "_shared/../tool", "shared[0]"},
		{"shared glob", "_shared/tool", "'_shared/[bad'", "shared[0]"},
		{"budget", "notes_limit: 4096", "notes_limit: 200", "release.notes_limit"},
		{"budget zero", "notes_limit: 4096", "notes_limit: 0", "release.notes_limit"},
		{"release type", "type: self", "type: unknown", "release.targets[0].type"},
		{"repo required", "repo: private-releases", "repo: ''", ".repo"},
		{"repo owner", "repo: private-releases", "repo: owner/repo", ".repo"},
		{"chat required", "chat: '@releases'", "chat: ''", ".chat"},
		{"targets required", "  - name: linux", "  - name: ''", "targets[0].name"},
		{"target regex", "name: linux", "name: Linux!", "targets[0].name"},
		{"target duplicate", "targets:\n  - name: linux", "targets:\n  - name: linux\n    " +
			"steps: [true]\n  - name: linux", "duplicate target"},
		{"patch escape", "patches/common", "../patches", ".patches"},
		{"steps required", "steps: [bash scripts/build.sh]", "steps: []", ".steps"},
		{"step empty", "steps: [bash scripts/build.sh]", "steps: ['']", ".steps"},
		{"cache paths", "paths: ['~/.cache/app']", "paths: []", ".cache"},
		{"cache files", "key_files: ['scripts/**']", "key_files: []", ".cache"},
		{
			"cache relative",
			"key_files: ['scripts/**']",
			"key_files: ['../scripts']",
			".cache.key_files",
		},
		{
			"cache glob",
			"key_files: ['scripts/**']",
			"key_files: ['[bad']",
			".cache.key_files",
		},
		{"cache scalar", "key_files: ['scripts/**']", "key_files: scripts/**", "sequence"},
		{"cache map", "key_files: ['scripts/**']", "key_files: {a: b}", "sequence"},
		{"cache map item", "key_files: ['scripts/**']", "key_files: [{a: b}]", "!!map"},
		{"cache nested map", "key_files: ['scripts/**']", "key_files: [[{a: b}]]", "!!map"},
		{
			"cache null item",
			"key_files: ['scripts/**']",
			"key_files: [~]",
			".cache.key_files",
		},
		{"cache nested empty", "key_files: ['scripts/**']", "key_files: [[], []]", ".cache"},
		{
			"cache nested relative",
			"key_files: ['scripts/**']",
			"key_files: [scripts/**, ['../scripts']]",
			".cache.key_files",
		},
		{
			"cache nested glob",
			"key_files: ['scripts/**']",
			"key_files: [[scripts/**, '[bad']]",
			".cache.key_files",
		},
		{
			"cache self alias",
			"key_files: ['scripts/**']",
			"key_files: &files [scripts/**, *files]",
			"contains itself",
		},
		{
			"cache nested self alias",
			"key_files: ['scripts/**']",
			"key_files: [scripts/**, &inner [patches/**, [*inner]]]",
			"contains itself",
		},
		{"short sha", "  ref: v1.2.3", "  ref: abcdef1", "upstream.ref"},
		{"upper sha", "  ref: v1.2.3", "  ref: " + strings.Repeat("A", 40), "upstream.ref"},
		{
			"sha version",
			"  ref: v1.2.3",
			"  ref: " + strings.Repeat("a", 40),
			"upstream.version",
		},
		{"version v", "  ref: v1.2.3", "  ref: v1.2.3\n  version: v3.3.0", "upstream.version"},
		{
			"version zero",
			"  ref: v1.2.3",
			"  ref: v1.2.3\n  version: 3.03.0",
			"upstream.version",
		},
		{"width range", "  patch: 0", "  patch: 0\n  patch_width: 0", "upstream.patch_width"},
		{
			"width narrow",
			"  patch: 0",
			"  patch: 1000\n  patch_width: 3",
			"upstream.patch_width",
		},
		{"unknown", "  ref: v1.2.3", "  ref: v1.2.3\n  typo: true", "field typo"},
		{"target tests", "name: linux", "name: tests", "targets[0].name"},
		{"target tests prefix", "name: linux", "name: tests-x", "targets[0].name"},
		{"timeout", "    steps: [bash", "    timeout: 361\n    steps: [bash", ".timeout"},
		{"timeout fraction", "    steps: [bash", "    timeout: 1.5\n    steps: [bash",
			"targets[0].timeout"},
		{"tests timeout fraction", "\ntargets:", "\ntests: {timeout: 1.5}\ntargets:",
			"tests.timeout"},
		{"timeout negative fraction", "    steps: [bash", "    timeout: -0.1\n    steps: [bash",
			"targets[0].timeout"},
		{"tests timeout negative fraction", "\ntargets:", "\ntests: {timeout: -0.1}\ntargets:",
			"tests.timeout"},
		{"timeout over fraction", "    steps: [bash", "    timeout: 360.9\n    steps: [bash",
			"targets[0].timeout"},
		{"tests timeout over fraction", "\ntargets:", "\ntests: {timeout: 360.9}\ntargets:",
			"tests.timeout"},
		{"timeout string", "    steps: [bash", "    timeout: soon\n    steps: [bash",
			"targets[0].timeout"},
		{"tests timeout string", "\ntargets:", "\ntests: {timeout: soon}\ntargets:",
			"tests.timeout"},
		{"timeout quoted", "    steps: [bash", "    timeout: '22'\n    steps: [bash",
			"targets[0].timeout"},
		{"tests timeout quoted", "\ntargets:", "\ntests: {timeout: '22'}\ntargets:",
			"tests.timeout"},
		{"tests name", "\ntargets:", "\ntests: {name: ''}\ntargets:", "tests.name"},
		{"tests name x", "\ntargets:", "\ntests: {name: x}\ntargets:", "tests.name"},
		{"tests name null", "\ntargets:", "\ntests: {name: null}\ntargets:", "tests.name"},
		{"tests vars", "\ntargets:", "\ntests: {vars: []}\ntargets:", "tests.vars"},
		{"tests vars null", "\ntargets:", "\ntests: {vars: null}\ntargets:", "tests.vars"},
		{"tests vars X", "\ntargets:", "\ntests: {vars: [X]}\ntargets:", "tests.vars"},
		{"tests vars scalar", "\ntargets:", "\ntests: {vars: X}\ntargets:", "tests.vars"},
		{"tests secrets", "\ntargets:", "\ntests: {secrets: null}\ntargets:", "tests.secrets"},
		{"tests secrets []", "\ntargets:", "\ntests: {secrets: []}\ntargets:", "tests.secrets"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Decode(
				[]byte(strings.Replace(validYAML, tt.from, tt.to, 1)),
				"recipe.yaml",
			)
			if err == nil || !strings.Contains(err.Error(), "recipe.yaml") ||
				!strings.Contains(err.Error(), tt.field) {
				t.Fatalf("expected %s: %v", tt.field, err)
			}
		})
	}
	for _, data := range []string{"", "[broken", validYAML + "---\n{}\n", "upstream: {ur" +
		"l: u, ref: r, patch: 0}\ntargets: []"} {
		if _, err := Decode([]byte(data), "bad.yaml"); err == nil {
			t.Fatal("expected invalid document")
		}
	}
	testsDeps := func(body string) string {
		return strings.Replace(validYAML, "\ntargets:", "\ntests:\n  steps: [echo ok]\n"+
			body+"targets:", 1)
	}
	for _, tt := range []struct{ name, data, field string }{
		{"deps in a target", strings.Replace(validYAML, "    steps:",
			"    deps: [{source: pi, target: npm}]\n    steps:", 1), "targets[0].deps"},
		{"source empty", testsDeps("  deps: [{source: '', target: npm}]\n"),
			"tests.deps[0].source"},
		{"source slash", testsDeps("  deps: [{source: a/b, target: npm}]\n"),
			"tests.deps[0].source"},
		{"source backslash", testsDeps("  deps: [{source: 'a\\b', target: npm}]\n"),
			"tests.deps[0].source"},
		{"source newline", testsDeps("  deps: [{source: \"a\\nb\", target: npm}]\n"),
			"tests.deps[0].source"},
		{"source dot", testsDeps("  deps: [{source: ., target: npm}]\n"),
			"tests.deps[0].source"},
		{"source dotdot", testsDeps("  deps: [{source: .., target: npm}]\n"),
			"tests.deps[0].source"},
		{"target empty", testsDeps("  deps: [{source: pi, target: ''}]\n"),
			"tests.deps[0].target"},
		{"target invalid", testsDeps("  deps: [{source: pi, target: Npm!}]\n"),
			"tests.deps[0].target"},
		{"target tests", testsDeps("  deps: [{source: pi, target: tests}]\n"),
			"tests.deps[0].target"},
		{"target tests job", testsDeps("  deps: [{source: pi, target: tests-x}]\n"),
			"tests.deps[0].target"},
		{"jobs in a target", strings.Replace(validYAML, "    steps:",
			"    jobs: [{name: a, steps: [x]}]\n    steps:", 1), "targets[0].jobs"},
		{"jobs empty in a target", strings.Replace(validYAML, "    steps:",
			"    jobs: []\n    steps:", 1), "targets[0].jobs: allowed only in tests"},
		{"jobs null in a target", strings.Replace(validYAML, "    steps:",
			"    jobs: ~\n    steps:", 1), "targets[0].jobs: allowed only in tests"},
		{"jobs scalar in a target", strings.Replace(validYAML, "    steps:",
			"    jobs: a\n    steps:", 1), "targets[0].jobs: allowed only in tests"},
		{"jobs of scalars in a target", strings.Replace(validYAML, "    steps:",
			"    jobs: [a]\n    steps:", 1), "targets[0].jobs: allowed only in tests"},
		{"job name empty", testsDeps("  jobs: [{name: '', steps: [x]}]\n"),
			"tests.jobs[0].name: invalid job name"},
		{"job name invalid", testsDeps("  jobs: [{name: A!, steps: [x]}]\n"),
			"tests.jobs[0].name: invalid job name"},
		{"job name duplicate", testsDeps("  jobs: [{name: a, steps: [x]}, " +
			"{name: a, steps: [y]}]\n"), "tests.jobs[1].name: duplicate job name"},
		{"job null", testsDeps("  jobs: [{name: a, steps: [x]}, ~]\n"),
			"tests.jobs[1]: must be a mapping"},
		{"job scalar", testsDeps("  jobs: [a]\n"), "tests.jobs[0]: must be a mapping"},
		{"job steps", testsDeps("  jobs: [{name: a}]\n"), "tests.jobs[0].steps"},
		{"job step empty", testsDeps("  jobs: [{name: a, steps: ['']}]\n"),
			"tests.jobs[0].steps"},
		{"job timeout", testsDeps("  jobs: [{name: a, timeout: 361, steps: [x]}]\n"),
			"tests.jobs[0].timeout"},
		{"job timeout negative", testsDeps("  jobs: [{name: a, timeout: -1, steps: [x]}]\n"),
			"tests.jobs[0].timeout"},
		{"job timeout fraction", testsDeps("  jobs: [{name: a, timeout: 1.5, steps: [x]}]\n"),
			"tests.jobs[0].timeout"},
		{"job unknown", testsDeps("  jobs: [{name: a, typo: 1, steps: [x]}]\n"), "field typo"},
		{"job jobs", testsDeps("  jobs: [{name: a, jobs: [], steps: [x]}]\n"), "field jobs"},
		{"job patches", testsDeps("  jobs: [{name: a, patches: [], steps: [x]}]\n"),
			"tests.jobs[0].patches: not allowed, shared from tests"},
		{"job deps", testsDeps("  jobs: [{name: a, deps: null, steps: [x]}]\n"),
			"tests.jobs[0].deps: not allowed, shared from tests"},
		{"job downloads", testsDeps("  jobs: [{name: a, downloads: [], steps: [x]}]\n"),
			"tests.jobs[0].downloads: not allowed, shared from tests"},
		{"job cache", testsDeps("  jobs: [{name: b, steps: [x]}, " +
			"{name: a, cache: null, steps: [x]}]\n"),
			"tests.jobs[1].cache: not allowed, shared from tests"},
		{"job secrets", testsDeps("  jobs: [{name: a, secrets: [], steps: [x]}]\n"),
			"tests.jobs[0].secrets: not allowed in tests"},
		{"job vars", testsDeps("  jobs: [{name: a, vars: [X], steps: [x]}]\n"),
			"tests.jobs[0].vars: not allowed in tests"},
		{"job host with image", testsDeps("  jobs: [{name: a, host: true, image: x, " +
			"steps: [x]}]\n"), "tests.jobs[0].host: conflicts with image"},
		{"job merged mapping", testsDeps("  jobs: [{name: a, steps: [x], " +
			"<<: {secrets: [X]}}]\n"), "tests.jobs[0].secrets: not allowed in tests"},
		{"job merged target", strings.Replace(validYAML, "  - name: linux\n",
			"  - &t\n    name: linux\n", 1) + "tests:\n  steps: [echo ok]\n" +
			"  jobs: [{<<: *t, name: a}]\n",
			"tests.jobs[0].patches: not allowed, shared from tests"},
		{"job merged list", testsDeps("  jobs: [&a {name: a, steps: [x]}, " +
			"{name: c, <<: [*a, {vars: [X]}]}]\n"), "tests.jobs[1].vars: not allowed in tests"},
		{"duplicate pair", testsDeps("  deps: [{source: pi, target: npm}, " +
			"{source: pi-web, target: npm}, {source: pi, target: npm}]\n"),
			"tests.deps[2]: duplicate dependency"},
		{"glob syntax", testsDeps("  deps: [{source: pi, target: npm, assets: ['[bad']}]\n"),
			"tests.deps[0].assets[0]"},
		{"glob empty", testsDeps("  deps: [{source: pi, target: npm, assets: ['']}]\n"),
			"tests.deps[0].assets[0]"},
		{"glob slash", testsDeps("  deps: [{source: pi, target: npm, assets: [a/b]}]\n"),
			"tests.deps[0].assets[0]"},
		{"glob backslash", testsDeps("  deps: [{source: pi, target: npm, " +
			"assets: ['a\\\\b']}]\n"), "tests.deps[0].assets[0]"},
		{"glob duplicate", testsDeps("  deps: [{source: pi, target: npm, " +
			"assets: ['a*', 'a*']}]\n"), "tests.deps[0].assets[1]: duplicate glob"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Decode([]byte(tt.data), "recipe.yaml")
			if err == nil || !strings.Contains(err.Error(), "recipe.yaml") ||
				!strings.Contains(err.Error(), tt.field) {
				t.Fatalf("expected %s: %v", tt.field, err)
			}
		})
	}
	merged, err := Decode([]byte(testsDeps("  jobs: [&a {name: a, steps: [x]}, "+
		"{<<: *a, name: b}]\n")), "recipe.yaml")
	if err != nil || len(merged.TestJobs) != 2 || merged.TestJobs[1].Name != "tests-b" ||
		!reflect.DeepEqual(merged.TestJobs[1].Steps, []string{"x"}) {
		t.Fatalf("merged job: %+v %v", merged, err)
	}
	cacheWithDeps := func(p string, deps bool) string {
		path, _ := json.Marshal([]string{p})
		body := "  cache: {paths: " + string(path) + ", key_files: ['scripts/**']}\n"
		if deps {
			body += "  deps: [{source: pi, target: npm}]\n"
		}
		return testsDeps(body)
	}
	for _, tt := range []struct{ path, field string }{
		{".graves/deps", "must not overlap .graves/deps"},
		{".graves/deps/x", "must not overlap .graves/deps"},
		{".graves", "must not overlap .graves/deps"},
		{"./.graves/deps", "must not overlap .graves/deps"},
		{".", "must not overlap .graves/deps"},
		{".graves/*", "must be a literal path with deps"},
		{".graves/**", "must be a literal path with deps"},
		{"*", "must be a literal path with deps"},
		{"**/node_modules", "must be a literal path with deps"},
		{"!x", "must be a literal path with deps"},
		{`.graves\deps`, "must be a literal path with deps"},
		{"out\n.graves/deps", "must be a literal path with deps"},
		{"~/.npm\n.graves/deps", "must be a literal path with deps"},
		{"/opt/x\r\n.graves/deps", "must be a literal path with deps"},
		{" .graves/deps", "must be a literal path with deps"},
		{".graves/deps ", "must be a literal path with deps"},
		{"{.graves,out}/deps", "must be a literal path with deps"},
		{"x?y", "must be a literal path with deps"},
		{"", "must be a literal path with deps"},
		{"..", "must stay inside the repository with deps"},
		{"../x", "must stay inside the repository with deps"},
		{"a/../..", "must stay inside the repository with deps"},
	} {
		t.Run("cache path "+tt.path, func(t *testing.T) {
			_, err := Decode([]byte(cacheWithDeps(tt.path, true)), "recipe.yaml")
			if err == nil || !strings.Contains(err.Error(), "tests.cache.paths[0]: "+tt.field) {
				t.Fatalf("expected %s: %v", tt.field, err)
			}
			_, err = Decode([]byte(cacheWithDeps(tt.path, false)), "recipe.yaml")
			if err != nil && !strings.Contains(err.Error(), "tests.cache") {
				t.Fatalf("a path without deps: %v", err)
			}
		})
	}
	for _, valid := range []string{
		testsDeps("  deps: [{source: pi, target: npm}]\n"),
		testsDeps("  deps: [{source: pi, target: npm, assets: ['*.tgz', 'x-?.zip']}]\n"),
		testsDeps("  deps: null\n"),
		testsDeps("  deps: []\n"),
		cacheWithDeps(".graves/upstream/x", true),
		cacheWithDeps("~/.cache/*", true),
		cacheWithDeps("/opt/x", true),
		cacheWithDeps("~/.npm", true),
		cacheWithDeps("out/cache_1-a.b", true),
		cacheWithDeps(".graves/*", false),
		cacheWithDeps("**/node_modules", false),
	} {
		if m, err := Decode([]byte(valid), "valid.yaml"); err != nil || m.Tests == nil {
			t.Fatalf("%s: %v", valid, err)
		}
	}
	m, err := Decode([]byte(validYAML), "valid.yaml")
	if err != nil || m.Targets[0].Runner != "ubuntu-24.04" || len(m.Release.Targets) != 3 {
		t.Fatalf("%+v %v", m, err)
	}
	defaults := "upstream: {url: u, ref: r, patch: 0}\ntargets:\n  - name" +
		": npm\n    steps: [echo ok]\n"
	m, err = Decode([]byte(defaults), "defaults.yaml")
	if err != nil || m.Release.NotesLimit != 4096 || len(m.Release.Targets) != 1 ||
		m.Release.Targets[0].Type != "self" || m.Targets[0].Timeout != 22 || m.Tests != nil {
		t.Fatalf("%+v %v", m, err)
	}
	tested := strings.Replace(defaults, "targets:", "tests: {steps: [echo ok]}\ntargets:", 1)
	if m, err := Decode([]byte(tested), "tests.yaml"); err != nil || m.Tests == nil ||
		m.Tests.Name != TestsName || m.Tests.Runner != "ubuntu-24.04" || m.Tests.Timeout != 22 {
		t.Fatalf("%+v %v", m, err)
	} else if tests, err := m.TargetByName(TestsName); err != nil || tests != m.Tests {
		t.Fatalf("tests section is not found by name: %v", err)
	}
	jobs := strings.Replace(tested, "tests: {steps: [echo ok]}", "tests:\n"+
		"  timeout: 30\n  image: node\n  patches: [patches]\n"+
		"  deps: [{source: pi, target: npm}]\n  steps: [echo ok]\n  jobs:\n"+
		"    - {name: a, steps: [echo a]}\n"+
		"    - {name: b, runner: big, timeout: 9, image: go, steps: [echo b]}\n"+
		"    - {name: c, host: true, steps: [echo c]}", 1)
	m, err = Decode([]byte(jobs), "jobs.yaml")
	if err != nil || len(m.TestJobs) != 3 {
		t.Fatalf("%+v %v", m, err)
	}
	a, b := m.TestJobs[0], m.TestJobs[1]
	if a.Name != "tests-a" || a.Runner != "ubuntu-24.04" || a.Timeout != 30 ||
		a.Image != "node" || fmt.Sprint(a.Steps) != "[echo a]" ||
		fmt.Sprint(a.Patches) != "[patches]" || len(a.Deps) != 1 || a.Jobs != nil ||
		b.Name != "tests-b" || b.Runner != "big" || b.Timeout != 9 || b.Image != "go" ||
		fmt.Sprint(b.Steps) != "[echo b]" || len(b.Deps) != 1 ||
		m.Tests.Name != TestsName || fmt.Sprint(m.Tests.Steps) != "[echo ok]" {
		t.Fatalf("jobs do not inherit the tests section: %+v", m.TestJobs)
	}
	host := m.TestJobs[2]
	if host.Name != "tests-c" || host.Image != "" || host.Runner != "ubuntu-24.04" ||
		host.Timeout != 30 || fmt.Sprint(host.Steps) != "[echo c]" || len(host.Deps) != 1 {
		t.Fatalf("a host job keeps the image of the tests section: %+v", host)
	}
	if job, err := m.TargetByName("tests-b"); err != nil || job != &m.TestJobs[1] {
		t.Fatalf("job of tests.jobs is not found by name: %v", err)
	}
	if _, err := m.TargetByName("tests-d"); err == nil {
		t.Fatal("unknown job of tests.jobs")
	}
	if !IsTests(TestsName) || !IsTests("tests-b") || IsTests("testsx") || IsTests("npm") {
		t.Fatal("IsTests")
	}
	pinned := strings.Replace(validYAML, "  ref: v1.2.3", "  ref: "+strings.Repeat("a", 40)+
		"\n  version: 3.3.0\n  patch_width: 3", 1)
	if _, err := Decode([]byte(pinned), "pinned.yaml"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.TargetByName("npm"); err != nil {
		t.Fatal(err)
	}
	if _, err := m.TargetByName("missing"); err == nil {
		t.Fatal("missing target")
	}
}
func TestGlobsUnmarshalYAML(t *testing.T) {
	const head = "upstream: {url: u, ref: r, patch: 0}\ntargets:\n"
	target := func(name, cache string) string {
		return "  - name: " + name + "\n    cache:\n      paths: [p]\n" + cache +
			"    steps: [true]\n"
	}
	for _, tt := range []struct {
		name, data string
		want       [][]string
	}{
		{
			"flat",
			target("a", "      key_files: [Dockerfile, scripts/**]\n"),
			[][]string{{"Dockerfile", "scripts/**"}},
		},
		{
			"inline nested",
			target("a", "      key_files: [Dockerfile, [scripts/**, [patches/**]], []]\n"),
			[][]string{{"Dockerfile", "scripts/**", "patches/**"}},
		},
		{
			"flow alias",
			target("a", "      key_files: &files [Dockerfile, scripts/**]\n") +
				target("b", "      key_files: [*files, patches/windows/**]\n"),
			[][]string{
				{"Dockerfile", "scripts/**"},
				{"Dockerfile", "scripts/**", "patches/windows/**"},
			},
		},
		{
			"block alias first and last",
			target("a", "      key_files: &files\n        - Dockerfile\n") +
				target("b", "      key_files:\n        - *files\n        - scripts/**\n") +
				target("c", "      key_files:\n        - scripts/**\n        - *files\n"),
			[][]string{
				{"Dockerfile"},
				{"Dockerfile", "scripts/**"},
				{"scripts/**", "Dockerfile"},
			},
		},
		{
			"whole list alias",
			target("a", "      key_files: &files [Dockerfile]\n") +
				target("b", "      key_files: *files\n"),
			[][]string{{"Dockerfile"}, {"Dockerfile"}},
		},
		{
			"chained aliases",
			target("a", "      key_files: &base [Dockerfile]\n") +
				target("b", "      key_files: &common [*base, patches/common/**]\n") +
				target("c", "      key_files: [*common, patches/windows/**]\n"),
			[][]string{
				{"Dockerfile"},
				{"Dockerfile", "patches/common/**"},
				{"Dockerfile", "patches/common/**", "patches/windows/**"},
			},
		},
		{
			"repeated alias",
			target("a", "      key_files: &files [Dockerfile]\n") +
				target("b", "      key_files: [*files, *files]\n"),
			[][]string{{"Dockerfile"}, {"Dockerfile", "Dockerfile"}},
		},
		{
			"scalar alias",
			target("a", "      key_files: [&file Dockerfile]\n") +
				target("b", "      key_files: [*file, scripts/**]\n"),
			[][]string{{"Dockerfile"}, {"Dockerfile", "scripts/**"}},
		},
		{
			"merge key",
			"  - name: a\n    cache: &cache\n      paths: [p]\n      key_files: &files\n" +
				"        - Dockerfile\n    steps: [true]\n  - name: b\n    cache:\n" +
				"      <<: *cache\n      key_files:\n        - *files\n" +
				"        - patches/windows/**\n    steps: [true]\n",
			[][]string{{"Dockerfile"}, {"Dockerfile", "patches/windows/**"}},
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			m, err := Decode([]byte(head+tt.data), "recipe.yaml")
			if err != nil {
				t.Fatal(err)
			}
			var got [][]string
			for _, target := range m.Targets {
				if len(target.Cache.Paths) != 1 {
					t.Fatalf("%s paths %v", target.Name, target.Cache.Paths)
				}
				got = append(got, target.Cache.KeyFiles)
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Fatalf("got %q, want %q", got, tt.want)
			}
		})
	}
}
func TestDecodeRelease(t *testing.T) {
	type decodeCase struct{ name, from, to, field string }
	cases := []decodeCase{
		{"url", "  version: 1.2.3\n", "  version: 1.2.3\n  url: u\n", "upstream.release"},
		{"ref", "  version: 1.2.3\n", "  version: 1.2.3\n  ref: r\n", "upstream.release"},
		{"version required", "  version: 1.2.3\n", "", "upstream.version"},
		{"patches", "    steps:", "    patches: [patches]\n    steps:", "targets[0].patches"},
		{"empty patches", "    steps:", "    patches: []\n    steps:", "targets[0].patches"},
		{"null patches", "    steps:", "    patches: null\n    steps:", "targets[0].patches"},
		{"tilde patches", "    steps:", "    patches: ~\n    steps:", "targets[0].patches"},
		{"bare patches", "    steps:", "    patches:\n    steps:", "targets[0].patches"},
		{
			"download duplicate",
			"    secrets:",
			"      - repo: owner/tools\n        tag: v1.0.1\n        asset: tool.jar\n" +
				"        sha256: " + strings.Repeat("b", 64) + "\n    secrets:",
			".downloads[1].asset",
		},
		{
			"download sha256",
			"        sha256: " + strings.Repeat("b", 64),
			"        sha256: " + strings.Repeat("B", 64),
			"targets[0].downloads[0].sha256",
		},
		{"secret and var", "vars: [SIGN_CERT]", "vars: [SIGN_KEY]", "targets[0].vars[0]"},
	}
	sum := strings.Repeat("a", 64)
	for _, list := range []struct {
		field, from, key string
		values           []string
	}{
		{".repo", "    repo: owner/sources\n", "repo", []string{
			"owner", "owner/", "/name", "a/b/c", `a\b/c`, "./name", "../name", "owner/.",
			"owner/..", "own#er/name", "owner/na?me", "owner/na me",
		}},
		{".tag", "    tag: sources-app\n", "tag", []string{
			"", "a b", "release/1.2", "v1#fix", "v1?x", ".v1", "-v1",
		}},
		{".asset", "    asset: app.apk\n", "asset", []string{
			"dir/app.apk", `dir\app.apk`, "..",
		}},
		{".sha256", "    sha256: " + sum + "\n", "sha256", []string{
			strings.Repeat("A", 64), sum[:63],
		}},
	} {
		for _, value := range list.values {
			cases = append(cases, decodeCase{fmt.Sprintf("%s %q", list.field, value),
				list.from, "    " + list.key + ": '" + value + "'\n", list.field})
		}
	}
	for _, tt := range cases {
		t.Run(tt.name, func(t *testing.T) {
			_, err := Decode(
				[]byte(strings.Replace(validRelease, tt.from, tt.to, 1)),
				"recipe.yaml",
			)
			if err == nil || !strings.Contains(err.Error(), "recipe.yaml") ||
				!strings.Contains(err.Error(), tt.field) {
				t.Fatalf("expected %s: %v", tt.field, err)
			}
		})
	}
	for _, field := range []string{"secrets", "vars"} {
		for _, name := range []string{"lower", "1KEY", "GRAVES_X", "GITHUB_X"} {
			t.Run(field+" "+name, func(t *testing.T) {
				from := map[string]string{"secrets": "[SIGN_KEY]", "vars": "[SIGN_CERT]"}[field]
				data := strings.Replace(validRelease, field+": "+from, field+": ["+name+"]", 1)
				_, err := Decode([]byte(data), "recipe.yaml")
				want := "targets[0]." + field + "[0]"
				if err == nil || !strings.Contains(err.Error(), "recipe.yaml") ||
					!strings.Contains(err.Error(), want) {
					t.Fatalf("expected %s: %v", want, err)
				}
			})
		}
	}
	nullTarget := strings.Replace(validRelease, "targets:\n", "targets:\n  - ~\n", 1)
	head, _, ok := strings.Cut(validRelease, "targets:")
	if !ok {
		t.Fatal("validRelease has no targets section")
	}
	for _, tt := range []struct{ name, data, field string }{
		{"null target", nullTarget, ""},
		{"null target patches", strings.Replace(nullTarget, "    steps:",
			"    patches: ~\n    steps:", 1), "targets[0].patches"},
		{"only null target", head + "targets: [~]\n", "targets"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			m, err := Decode([]byte(tt.data), "recipe.yaml")
			if tt.field == "" {
				if err != nil || len(m.Targets) != 1 {
					t.Fatalf("%+v %v", m, err)
				}
				return
			}
			if err == nil || !strings.Contains(err.Error(), "recipe.yaml: "+tt.field+":") {
				t.Fatalf("expected %s: %v", tt.field, err)
			}
		})
	}
	m, err := Decode([]byte(validRelease), "release.yaml")
	if err != nil || m.Upstream.PinnedRef() != "sources-app" ||
		m.Upstream.Source() != "owner/sources release sources-app asset app.apk" ||
		len(m.Targets[0].Downloads) != 1 || m.Targets[0].Downloads[0].Asset != "tool.jar" ||
		!reflect.DeepEqual(m.Targets[0].Secrets, []string{"SIGN_KEY"}) ||
		!reflect.DeepEqual(m.Targets[0].Vars, []string{"SIGN_CERT"}) {
		t.Fatalf("%+v %v", m, err)
	}
	m, err = Decode([]byte(validYAML), "valid.yaml")
	if err != nil || m.Upstream.PinnedRef() != "v1.2.3" ||
		m.Upstream.Source() != "https://example.test/upstream.git v1.2.3" {
		t.Fatalf("%+v %v", m, err)
	}
}
func TestLoad(t *testing.T) {
	file := filepath.Join(t.TempDir(), "build.yaml")
	if _, err := Load(file); err == nil {
		t.Fatal("read error")
	}
	if err := os.WriteFile(file, []byte(validYAML), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(file); err != nil {
		t.Fatal(err)
	}
}
func Test_safeRelative(t *testing.T) {
	for _, path := range []string{
		"",
		".",
		"..",
		"/tmp/file",
		"../x",
		"a/../x",
		"a/..",
		`a\b`,
	} {
		if safeRelative(path) {
			t.Fatal(path)
		}
	}
	if !safeRelative("patches/common") {
		t.Fatal("relative path")
	}
}

func TestManifest_ResolveDeps(t *testing.T) {
	const header = "upstream: {url: u, ref: v1, patch: 0}\n"
	single := header + "targets:\n  - name: npm\n    secrets: [KEY]\n    vars: [CERT]\n" +
		"    steps: [echo ok]\n"
	multi := header + "targets:\n  - name: npm\n    steps: [echo ok]\n" +
		"  - name: apk\n    vars: [OTHER]\n    steps: [echo ok]\n"
	withTests := func(deps string) string {
		return header + "tests:\n  steps: [echo ok]\n  deps:\n" + deps +
			"targets:\n  - name: t1\n    steps: [echo ok]\n"
	}
	type args struct {
		recipes map[string]string
		name    string
	}
	tests := []struct {
		name    string
		args    args
		want    []string
		wantErr string
	}{
		{"no tests section", args{map[string]string{"app": single}, "app"}, nil, ""},
		{"no deps", args{map[string]string{
			"app": header + "tests: {steps: [echo ok]}\ntargets:\n  - name: t1\n" +
				"    steps: [echo ok]\n"}, "app"}, nil, ""},
		{"declared order", args{map[string]string{
			"app": withTests("    - {source: zeta, target: npm}\n" +
				"    - {source: alpha, target: apk, assets: ['*.apk']}\n" +
				"    - {source: alpha, target: npm, assets: ['*.tgz']}\n"),
			"zeta": single, "alpha": multi}, "app"},
			[]string{"zeta/npm", "alpha/apk", "alpha/npm"}, ""},
		{"dependency with own deps", args{map[string]string{
			"app": withTests("    - {source: mid, target: t1}\n"),
			"mid": withTests("    - {source: lib, target: npm}\n")},
			"app"}, []string{"mid/t1"}, ""},
		{"unknown source", args{map[string]string{
			"app": withTests("    - {source: ghost, target: npm}\n")}, "app"},
			nil, "tests.deps[0].source: unknown source ghost"},
		{"unknown target", args{map[string]string{
			"app": withTests("    - {source: lib, target: apk}\n"), "lib": single},
			"app"}, nil, "tests.deps[0].target: lib has no target apk"},
		{"itself", args{map[string]string{
			"app": withTests("    - {source: app, target: t1}\n")}, "app"},
			nil, "tests.deps[0].source: a recipe cannot depend on itself"},
		{"several targets without assets", args{map[string]string{
			"app": withTests("    - {source: lib, target: npm}\n"), "lib": multi},
			"app"}, nil, "tests.deps[0].assets: required, lib has several targets"},
		{"broken dependency", args{map[string]string{
			"app": withTests("    - {source: lib, target: npm}\n"),
			"lib": "broken: [\n"}, "app"}, nil, "tests.deps[0].source"},
		{"secret and variable", args{map[string]string{
			"app": withTests("    - {source: lib, target: npm}\n" +
				"    - {source: other, target: npm}\n"),
			"lib": single, "other": strings.Replace(single, "secrets: [KEY]\n    vars: [CERT]",
				"vars: [KEY]", 1)}, "app"}, nil,
			"tests.deps[1]: KEY is a secret of lib/npm and a variable of other/npm"},
		{"variable and secret", args{map[string]string{
			"app": withTests("    - {source: other, target: npm}\n" +
				"    - {source: lib, target: npm}\n"),
			"lib": single, "other": strings.Replace(single, "secrets: [KEY]\n    vars: [CERT]",
				"vars: [KEY]", 1)}, "app"}, nil,
			"tests.deps[1]: KEY is a secret of lib/npm and a variable of other/npm"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			root := t.TempDir()
			for name, data := range tt.args.recipes {
				file := filepath.Join(root, "sources", name, "build.yaml")
				if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(file, []byte(data), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			m, err := Load(filepath.Join(root, "sources", tt.args.name, "build.yaml"))
			if err != nil {
				t.Fatal(err)
			}
			got, err := m.ResolveDeps(root, tt.args.name)
			if tt.wantErr != "" {
				label := filepath.Join(root, "sources", tt.args.name, "build.yaml")
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) ||
					!strings.HasPrefix(err.Error(), label+": ") {
					t.Fatalf("ResolveDeps() error = %v, want %q", err, tt.wantErr)
				}
				return
			}
			if err != nil {
				t.Fatalf("ResolveDeps() error = %v", err)
			}
			var labels []string
			for _, dep := range got {
				labels = append(labels, dep.Dep.Source+"/"+dep.Dep.Target)
				if dep.Manifest == nil || dep.Target == nil ||
					dep.Target.Name != dep.Dep.Target {
					t.Errorf("incomplete dependency %+v", dep)
				}
			}
			if !reflect.DeepEqual(labels, tt.want) {
				t.Errorf("ResolveDeps() = %v, want %v", labels, tt.want)
			}
		})
	}
}
