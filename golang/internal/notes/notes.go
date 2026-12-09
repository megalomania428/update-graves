// cspell:ignore pipefail userns

// Package notes prepares release context and runs an optional release notes LLM.
package notes

import (
	"context"
	"crypto/rand"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"math"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	ci "github.com/megalomania428/go-lib-ci"
	"github.com/megalomania428/update-graves/golang/internal/builder"
	"github.com/megalomania428/update-graves/golang/internal/manifest"
)

//go:embed prompt.md
var prompt string
var commandOutput = ci.CommandOutput
var runCommand = ci.RunCommand
var pause = sleep
var ensurePackages = ci.EnsurePackages

// extensionNames are the review-pi_dev extensions in load order: log.ts prints the
// notices of retry.ts.
var extensionNames = []string{"log.ts", "retry.ts"}

// maxNotesSize bounds the notes file the model writes, far above any notes budget.
const maxNotesSize = 1 << 20

// maxSafeInteger is Number.MAX_SAFE_INTEGER, the largest llmRetries retry.ts accepts.
const maxSafeInteger int64 = 1<<53 - 1

// secretNames are the variables that .github/workflows/build.yaml fills from secrets.
var secretNames = []string{"GH_TOKEN", "RELEASES_TOKEN", "LLM_URL", "LLM_NAME",
	"LLM_KEY", "SEARCH_MCP_URL", "SEARCH_MCP_KEY", "FETCH_MCP_URL", "FETCH_MCP_KEY",
	"TELEGRAM_BOT_TOKEN"}

// Generator owns the context of one application's tagged release.
type Generator struct {
	Root, Name, Tag string
	Manifest        *manifest.Manifest
}

// Header is added only to the Telegram post, not the GitHub notes.
func Header(name, version string) string { return "# " + name + " " + version + "\n\n" }

// Budget subtracts the Unicode header length from the configured limit.
func Budget(limit int, name, version string) int {
	return limit - utf8.RuneCountInString(Header(name, version))
}

// PatchFiles returns unique regular patch files in target and application order.
func (g *Generator) PatchFiles() ([]string, error) {
	seen := map[string]bool{}
	var files []string
	for _, target := range g.Manifest.Targets {
		for _, dir := range target.Patches {
			full := filepath.Join(g.Root, "sources", g.Name, dir)
			if seen[full] {
				continue
			}
			seen[full] = true
			entries, err := os.ReadDir(full)
			if err != nil {
				return nil, fmt.Errorf("read patches: %w", err)
			}
			for _, entry := range entries {
				ext := filepath.Ext(entry.Name())
				if entry.Type().IsRegular() && (ext == ".diff" || ext == ".patch") {
					files = append(files, filepath.Join(full, entry.Name()))
				}
			}
		}
	}
	return files, nil
}

// Fallback produces deterministic notes and shortens the patch list to the budget.
func Fallback(name, version string, upstream manifest.Upstream, files []string,
	budget int) string {
	prefix := fmt.Sprintf("%s %s\n\nUpstream: %s\n\nPatches:\n",
		name, version, upstream.Source())
	suffix := "\nGenerated without LLM release notes."
	patches, seen := []string{}, map[string]bool{}
	for _, file := range files {
		base := filepath.Base(file)
		if !seen[base] {
			patches = append(patches, "- "+base+"\n")
			seen[base] = true
		}
	}
	for keep := len(patches); keep >= 0; keep-- {
		text := prefix + strings.Join(patches[:keep], "")
		if keep < len(patches) {
			text += fmt.Sprintf("- …and %d more\n", len(patches)-keep)
		}
		text += suffix
		if utf8.RuneCountInString(text) <= budget {
			return text
		}
	}
	// Extremely long release labels or URLs cannot fit even without patches.
	if budget <= 0 {
		return ""
	}
	minimal := prefix
	if len(patches) > 0 {
		minimal += fmt.Sprintf("- …and %d more\n", len(patches))
	}
	runes := []rune(minimal + suffix)
	return string(runes[:min(budget-1, len(runes))]) + "…"
}

// Generate writes both notes.md and fallback.md, using no LLM in dry-run mode.
func (g *Generator) Generate(ctx context.Context, dry bool) (string, error) {
	version := builder.Version("release", g.Manifest)
	budget := Budget(g.Manifest.Release.NotesLimit, g.Name, version)
	if budget <= 0 {
		return "", fmt.Errorf("release header exceeds notes_limit")
	}
	files, err := g.PatchFiles()
	if err != nil {
		return "", err
	}
	fallback := Fallback(g.Name, version, g.Manifest.Upstream, files, budget)
	text := fallback
	if !dry {
		missing := os.Getenv("LLM_URL") == "" || os.Getenv("LLM_NAME") == "" ||
			os.Getenv("LLM_KEY") == ""
		if missing {
			warn(fmt.Errorf("missing LLM credentials"))
		} else {
			text = g.generateLLM(ctx, files, fallback, budget)
		}
	}
	dir := filepath.Join(g.Root, ".graves", "notes")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", err
	}
	for name, data := range map[string]string{"notes.md": text, "fallback.md": fallback} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644); err != nil {
			return "", err
		}
	}
	return text, nil
}
func (g *Generator) generateLLM(ctx context.Context, files []string, fallback string,
	budget int) string {
	// The deadline leaves the prepare job time for the fallback and the releases.
	ctx, cancel := context.WithTimeout(ctx, notesTimeout())
	defer cancel()
	dir, err := os.MkdirTemp("", "graves-notes-")
	if err == nil {
		err = os.Chmod(dir, 0o755)
	}
	if err != nil {
		warn(err)
		return fallback
	}
	defer func() { _ = os.RemoveAll(dir) }()
	if err := g.makeContext(ctx, dir, files, budget); err != nil {
		warn(err)
		return fallback
	}
	ext, err := g.extensions()
	if err != nil {
		warn(err)
		return fallback
	}
	cfg, err := os.MkdirTemp("", "graves-notes-config-")
	if err != nil {
		warn(err)
		return fallback
	}
	defer func() { _ = os.RemoveAll(cfg) }()
	if err := writeConfig(cfg, ext != ""); err != nil {
		warn(err)
		return fallback
	}
	// The model writes the notes here, apart from the context it must not overwrite.
	out, err := os.MkdirTemp("", "graves-notes-out-")
	if err != nil {
		warn(err)
		return fallback
	}
	defer func() { _ = os.RemoveAll(out) }()
	err = ensurePackages(ctx, []string{"podman"}, ci.EnsurePackagesOptions{})
	if err != nil {
		warn(err)
		return fallback
	}
	attached, err := contextFiles(dir)
	if err != nil {
		warn(err)
		return fallback
	}
	commits, err := g.commits(ctx)
	if err != nil {
		warn(err)
		return fallback
	}
	args := g.containerArgs(dir, cfg, out, ext, attached, commits, budget)
	name := containerName(dir)
	notes := filepath.Join(out, "notes.md")
	text, err := attemptNotes(ctx, budget, func(ctx context.Context) (string, error) {
		// A file left by the previous call must not pass for the notes of this one.
		if err := os.RemoveAll(notes); err != nil {
			return "", err
		}
		// Killing the podman client at the deadline leaves the container running.
		removed := make(chan struct{})
		stop := context.AfterFunc(ctx, func() {
			defer close(removed)
			removeContainer(name)
		})
		// Like 2>&1 of review-pi_dev, the whole container output is the live CI log.
		err := withoutCommands(func() error {
			return runCommand(ctx, ci.WithCommand("podman", args...),
				ci.WithCommandStdout(os.Stdout), ci.WithCommandStderr(os.Stdout))
		})
		if !stop() {
			<-removed
		}
		// The client has exited, so a container it created late is removed now.
		if ctx.Err() != nil {
			removeContainer(name)
		}
		// pi may fail after writing the notes, for example on a later request.
		text, readErr := readNotes(notes)
		if readErr != nil {
			return "", errors.Join(err, readErr)
		}
		if err != nil {
			fmt.Fprintf(os.Stderr, "WARNING: release notes container failed: %v\n", err)
		}
		return redact(text), nil
	})
	if err != nil {
		warn(err)
		return fallback
	}
	return text
}
func warn(err error) {
	fmt.Fprintf(os.Stderr, "WARNING: LLM release notes failed: %v\n", err)
}
func attemptNotes(ctx context.Context, budget int,
	run func(context.Context) (string, error)) (string, error) {
	var last error
	delays := []time.Duration{0, 3 * time.Second, 9 * time.Second, 15 * time.Second}
	for i, delay := range delays {
		if i > 0 {
			if err := pause(ctx, delay); err != nil {
				return "", errors.Join(err, last)
			}
		}
		// No call starts after the deadline, even when a pause returns without waiting.
		if err := ctx.Err(); err != nil {
			return "", errors.Join(err, last)
		}
		text, err := run(ctx)
		// An answer that finished after the deadline still yields the fallback.
		if ctxErr := ctx.Err(); ctxErr != nil {
			return "", errors.Join(ctxErr, err)
		}
		text = strings.TrimSpace(text)
		if err == nil && text != "" && utf8.RuneCountInString(text) <= budget {
			return text, nil
		}
		last = err
		if err == nil {
			last = fmt.Errorf("empty or over-budget answer (%d characters, budget %d)",
				utf8.RuneCountInString(text), budget)
		}
	}
	return "", last
}
func sleep(ctx context.Context, delay time.Duration) error {
	timer := time.NewTimer(delay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// extensions returns the directory with log.ts and retry.ts of review-pi_dev from
// NOTES_EXTENSIONS, or "" when it is unset. A relative path starts at the repository
// root.
func (g *Generator) extensions() (string, error) {
	dir := os.Getenv("NOTES_EXTENSIONS")
	if dir == "" {
		return "", nil
	}
	if !filepath.IsAbs(dir) {
		dir = filepath.Join(g.Root, dir)
	}
	for _, name := range extensionNames {
		file := filepath.Join(dir, name)
		info, err := os.Stat(file)
		if err != nil {
			return "", fmt.Errorf("NOTES_EXTENSIONS: %w", err)
		}
		if !info.Mode().IsRegular() {
			return "", fmt.Errorf("NOTES_EXTENSIONS: %s is not a regular file", file)
		}
	}
	return dir, nil
}

// readNotes reads the notes file of one call. The model controls the output directory,
// so a link, another file type or an oversized file fails the call.
func readNotes(file string) (string, error) {
	info, err := os.Lstat(file)
	if err != nil {
		return "", fmt.Errorf("notes file: %w", err)
	}
	if !info.Mode().IsRegular() || info.Size() > maxNotesSize {
		return "", fmt.Errorf("notes file %s is not a regular file up to %d bytes", file,
			maxNotesSize)
	}
	data, err := os.ReadFile(file)
	return string(data), err
}

// withoutCommands stops GitHub workflow commands while run prints the live log: the
// untrusted release context can make the model print one, such as a step output.
func withoutCommands(run func() error) error {
	if os.Getenv("GITHUB_ACTIONS") != "true" {
		return run()
	}
	token := make([]byte, 16)
	if _, err := rand.Read(token); err != nil {
		return err
	}
	resume := hex.EncodeToString(token)
	fmt.Printf("::stop-commands::%s\n", resume)
	// The log may end without a newline, and the command must start a line.
	defer fmt.Printf("\n::%s::\n", resume)
	return run()
}
func (g *Generator) makeContext(ctx context.Context, dir string, files []string,
	budget int) error {
	write := func(name, data string) error {
		return os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644)
	}
	source := filepath.Join(g.Root, "sources", g.Name)
	build, err := os.ReadFile(filepath.Join(source, "build.yaml"))
	if err != nil {
		return err
	}
	readme, err := os.ReadFile(filepath.Join(source, "README.md"))
	if err != nil {
		return err
	}
	app := fmt.Sprintf("Application: %s\nTag: %s\nUpstream: %s\n\n%s\n\n%s",
		g.Name, g.Tag, g.Manifest.Upstream.Source(), build, readme)
	previous, err := g.previousTag(ctx)
	if err != nil {
		return err
	}
	if previous == "" {
		app += "\nThis is the first release of this application.\n"
	}
	if err := write("app.md", app); err != nil {
		return err
	}
	var list []string
	for i, file := range files {
		data, err := os.ReadFile(file)
		if err != nil {
			return err
		}
		owner := "shared"
		for _, target := range g.Manifest.Targets {
			for _, patchDir := range target.Patches {
				if filepath.Dir(file) == filepath.Join(source, patchDir) {
					owner = target.Name
					break
				}
			}
			if owner != "shared" {
				break
			}
		}
		rel := filepath.Join("patches", owner, filepath.Base(file))
		dest := filepath.Join(dir, rel)
		if _, err := os.Stat(dest); err == nil {
			return fmt.Errorf("duplicate context patch path %s", rel)
		}
		if err := os.MkdirAll(filepath.Dir(dest), 0o755); err != nil {
			return err
		}
		if err := os.WriteFile(dest, data, 0o644); err != nil {
			return err
		}
		repo, err := filepath.Rel(g.Root, file)
		if err != nil {
			return err
		}
		list = append(list, fmt.Sprintf("%d. %s (repository: %s)", i+1,
			filepath.ToSlash(rel), filepath.ToSlash(repo)))
	}
	if err := write("patches.md", strings.Join(list, "\n")); err != nil {
		return err
	}
	system := strings.ReplaceAll(prompt, "<budget>", strconv.Itoa(budget))
	if err := write("prompt.md", system); err != nil {
		return err
	}
	if previous == "" {
		return nil
	}
	paths := append([]string{"sources/" + g.Name}, g.Manifest.Shared...)
	opts := []ci.GitOption{ci.WithGitDir(g.Root), ci.WithGitBase(previous),
		ci.WithGitHead(g.Tag), ci.WithGitPaths(paths...)}
	diff, err := ci.GitDiff(ctx, opts...)
	if err != nil {
		return err
	}
	if err := write("changes.diff", diff); err != nil {
		return err
	}
	log, err := ci.GitLog(ctx, opts...)
	if err != nil {
		return err
	}
	if err := write("changes.log", log); err != nil {
		return err
	}
	if err := g.upstreamLog(ctx, previous, dir); err != nil {
		fmt.Fprintf(os.Stderr, "WARNING: upstream release context unavailable: %v\n", err)
	}
	return nil
}
func (g *Generator) upstreamLog(ctx context.Context, previous, dir string) error {
	// A release asset has no git history to compare.
	if g.Manifest.Upstream.Release != nil {
		return nil
	}
	old, err := ci.GitShow(ctx, ci.WithGitDir(g.Root), ci.WithGitRef(previous),
		ci.WithGitPaths("sources/"+g.Name+"/build.yaml"))
	if err != nil {
		return err
	}
	m, err := manifest.Decode([]byte(old), previous+":build.yaml")
	if err != nil {
		return err
	}
	current := g.Manifest.Upstream
	if m.Upstream.Release != nil || m.Upstream.URL != current.URL ||
		m.Upstream.Ref == current.Ref {
		return nil
	}
	clone, err := os.MkdirTemp("", "graves-upstream-log-")
	if err != nil {
		return err
	}
	defer func() { _ = os.RemoveAll(clone) }()
	base, head := m.Upstream.Ref, current.Ref
	if manifest.IsCommitSHA(base) || manifest.IsCommitSHA(head) {
		err = builder.GitInitFetch(ctx, m.Upstream.URL, clone, true, "--filter=blob:none",
			"origin", base+":refs/graves/base", head+":refs/graves/head")
		base, head = "refs/graves/base", "refs/graves/head"
	} else {
		err = ci.GitClone(ctx, ci.WithGitURL(m.Upstream.URL), ci.WithGitRef(current.Ref),
			ci.WithGitDir(clone), ci.WithGitBare(true), ci.WithGitFilter("blob:none"))
	}
	if err != nil {
		return err
	}
	log, err := ci.GitLog(ctx, ci.WithGitDir(clone), ci.WithGitBase(base),
		ci.WithGitHead(head), ci.WithGitMaxCount(300))
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "upstream.log"), []byte(log), 0o644)
}

// writeConfig writes the pi configuration. With extensions, retry.ts replaces the pi
// retries and refuses to load while they are enabled.
func writeConfig(dir string, extensions bool) error {
	boolEnv := func(key string) (bool, error) {
		return strconv.ParseBool(ci.EnvDefault(key, "true"))
	}
	eff, err := boolEnv("LLM_EFF")
	if err != nil {
		return fmt.Errorf("LLM_EFF: %w", err)
	}
	reasoning, err := boolEnv("LLM_RSN")
	if err != nil {
		return fmt.Errorf("LLM_RSN: %w", err)
	}
	window, err := ci.ParseIntEnv("LLM_CTX", 1000000)
	if err != nil {
		return err
	}
	maxTokens, err := ci.ParseIntEnv("LLM_MAX", 131072)
	if err != nil {
		return err
	}
	if window <= 0 || maxTokens <= 0 {
		return fmt.Errorf("LLM_CTX and LLM_MAX must be positive")
	}
	name := os.Getenv("LLM_NAME")
	settings := map[string]any{
		"packages": []string{"npm:pi-mcp-adapter"}, "quietStartup": true,
		"enableAnalytics": false, "collapseChangelog": true, "enableInstallTelemetry": false,
		"lastChangelogVersion": "0.85.1", "defaultProvider": "omni", "defaultModel": name,
		"defaultThinkingLevel": ci.EnvDefault("LLM_LVL", "max"), "theme": "dark"}
	if extensions {
		// llmRetries is the budget of retry delays in seconds, as LLM_RETRIES of the action.
		retries, err := ci.ParseIntEnv("LLM_RETRIES", 111)
		if err != nil {
			return err
		}
		if retries < 0 || int64(retries) > maxSafeInteger {
			return fmt.Errorf("LLM_RETRIES must be from 0 to %d, got %d", maxSafeInteger,
				retries)
		}
		settings["retry"] = map[string]any{"enabled": false,
			"provider": map[string]int{"maxRetries": 0}}
		settings["llmRetries"] = retries
	}
	model := map[string]any{"id": name, "reasoning": reasoning, "contextWindow": window,
		"maxTokens": maxTokens,
		"thinkingLevelMap": map[string]string{"low": "low", "medium": "medium",
			"high": "high", "xhigh": "xhigh", "max": "max"}}
	provider := map[string]any{"baseUrl": os.Getenv("LLM_URL"),
		"api": ci.EnvDefault("LLM_API", "openai-responses"), "apiKey": os.Getenv("LLM_KEY"),
		"compat": map[string]bool{"supportsReasoningEffort": eff},
		"models": []any{model}}
	servers := map[string]any{}
	prefixes := map[string]string{"wripy": "FETCH_MCP", "snomcy": "SEARCH_MCP"}
	for name, prefix := range prefixes {
		u, key := os.Getenv(prefix+"_URL"), os.Getenv(prefix+"_KEY")
		if u != "" && key != "" {
			servers[name] = map[string]any{"url": u,
				"headers":     map[string]string{"Authorization": "Bearer " + key},
				"directTools": false}
		}
	}
	for file, value := range map[string]any{"settings.json": settings,
		"models.json": map[string]any{"providers": map[string]any{"omni": provider}},
		"mcp.json":    map[string]any{"mcpServers": servers}} {
		data, err := json.Marshal(value)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dir, file), data, 0o644); err != nil {
			return err
		}
	}
	return nil
}

// contextFiles lists the small files attached to the prompt. Patch copies and
// changes.diff overflowed the model context, so the model reads them from the mount.
func contextFiles(dir string) ([]string, error) {
	attach := map[string]bool{"app.md": true, "patches.md": true, "changes.log": true,
		"upstream.log": true}
	var files []string
	err := filepath.WalkDir(dir, func(file string, entry fs.DirEntry, err error) error {
		if err != nil || !entry.Type().IsRegular() {
			return err
		}
		rel, err := filepath.Rel(dir, file)
		if err == nil && attach[filepath.ToSlash(rel)] {
			files = append(files, filepath.ToSlash(rel))
		}
		return err
	})
	return files, err
}
func (g *Generator) containerArgs(dir, cfg, out, ext string, files, commits []string,
	budget int) []string {
	const repo = "/workspace/repo"
	// keep-id maps the runner user to the image user, so the data mounts are writable.
	args := []string{"run", "--rm", "--network=host", "--userns=keep-id:uid=1000,gid=1000",
		"-e", "PI_MCP_CONFIG_MODE=exclusive", "-e", "GIT_CONFIG_COUNT=1",
		"-e", "GIT_CONFIG_KEY_0=safe.directory", "-e", "GIT_CONFIG_VALUE_0=" + repo}
	for _, env := range builder.ProxyEnvironment() {
		args = append(args, "-e", env)
	}
	for _, name := range []string{"settings", "models", "mcp"} {
		mount := filepath.Join(
			cfg,
			name+".json",
		) + ":/home/coder/.pi/agent/" + name + ".json:ro"
		args = append(args, "-v", mount)
	}
	version := builder.Version("release", g.Manifest)
	scope := strings.Join(append([]string{"sources/" + g.Name}, g.Manifest.Shared...), ", ")
	message := fmt.Sprintf("Write the release notes for %s %s. ", g.Name, version)
	if len(commits) == 2 {
		message += fmt.Sprintf("Study the changes of %s in the Git repository %s "+
			"between the previous release commit %s and the current commit %s. ",
			scope, repo, commits[0], commits[1])
	} else {
		message += fmt.Sprintf("This is the first release: the Git repository %s has "+
			"the current commit %s of %s and no previous release to compare. ",
			repo, commits[0], scope)
	}
	message += fmt.Sprintf("The release context is in /workspace/notes. Write the release "+
		"notes with the write tool to /workspace/out/notes.md; the file must not exceed %d "+
		"characters. Before finishing, check its length with wc -m and shorten it when it "+
		"is longer.", budget)
	args = append(args, "-v", g.Root+":"+repo, "-v", dir+":/workspace/notes",
		"-v", out+":/workspace/out", "-w", "/workspace/notes")
	var extensions []string
	if ext != "" {
		for _, name := range extensionNames {
			args = append(args, "-v", filepath.Join(ext, name)+":/opt/notes/"+name+":ro")
			extensions = append(extensions, "-e", "/opt/notes/"+name)
		}
	}
	args = append(args, "--name", containerName(dir),
		ci.EnvDefault("NOTES_IMAGE", "ghcr.io/megalomania428/review-pi_dev:latest"), "pi",
		"--mcp-config", "/home/coder/.pi/agent/mcp.json", "--no-session",
		"--no-context-files", "--append-system-prompt", "/workspace/notes/prompt.md")
	args = append(append(args, extensions...), "-p", message)
	for _, file := range files {
		args = append(args, "@"+file)
	}
	return args
}

// previousTag returns the previous release tag of the application, if any.
// Release tags look like <name>-v<version>p<patch>; the "-v" keeps tags of
// applications whose names start with "<name>-" out of the match.
func (g *Generator) previousTag(ctx context.Context) (string, error) {
	return ci.GitPreviousTag(ctx, ci.WithGitDir(g.Root), ci.WithGitRef(g.Tag),
		ci.WithGitMatch(g.Name+"-v*"))
}

// commits returns full commit hashes of the previous release tag, if any, and the tag.
func (g *Generator) commits(ctx context.Context) ([]string, error) {
	previous, err := g.previousTag(ctx)
	if err != nil {
		return nil, err
	}
	var commits []string
	for _, ref := range []string{previous, g.Tag} {
		if ref == "" {
			continue
		}
		// Annotated tags resolve to tag objects without ^{commit}.
		hash, err := commandOutput(ctx, ci.WithCommand("git", "rev-parse", "--verify",
			"--quiet", ref+"^{commit}"), ci.WithCommandDir(g.Root))
		if err != nil {
			return nil, fmt.Errorf("resolve %s: %w", ref, err)
		}
		commits = append(commits, strings.TrimSpace(hash))
	}
	return commits, nil
}
func containerName(dir string) string {
	run := ci.EnvDefault("GITHUB_RUN_ID", "local")
	return "graves-notes-" + run + "-" + filepath.Base(dir)
}
func removeContainer(name string) {
	// The notes deadline has already expired, so the removal gets its own one.
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	_, err := commandOutput(ctx, ci.WithCommand("podman", "rm", "-ft0", name))
	if err != nil {
		fmt.Fprintf(os.Stderr, "WARNING: release notes container not removed: %v\n", err)
	}
}

// redact replaces secret values longest first, so a secret containing another one
// does not stay partly visible.
func redact(text string) string {
	var values []string
	for _, name := range secretNames {
		if value := os.Getenv(name); value != "" {
			values = append(values, value)
		}
	}
	slices.SortFunc(values, func(a, b string) int { return len(b) - len(a) })
	for _, value := range values {
		text = strings.ReplaceAll(text, value, "REDACTED")
	}
	return text
}
func notesTimeout() time.Duration {
	minutes, err := ci.ParseIntEnv("NOTES_TIMEOUT", 25)
	if err != nil || minutes <= 0 || minutes > int(math.MaxInt64/time.Minute) {
		minutes = 25
	}
	return time.Duration(minutes) * time.Minute
}
