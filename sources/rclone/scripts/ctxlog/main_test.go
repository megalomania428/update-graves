package main

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"testing"
)

// cspell:ignore ctxlog ents blk fset recv repl cnt errgroup errw Debugf Infof Logf

// file returns a formatted Go file of the package p that imports context and the
// package fs of rclone, followed by body.
func file(body string) []byte {
	return fileFrom("github.com/rclone/rclone/fs", body)
}

// fileFrom is file with the package fs imported from the path imp.
func fileFrom(imp, body string) []byte {
	head := "package p\n\nimport (\n\t\"context\"\n\n"
	head += "\t\"" + imp + "\"\n)\n\n"
	return []byte(head + body)
}

func Test_rewrite(t *testing.T) {
	type args struct {
		rel string
		src []byte
	}
	tests := []struct {
		name    string
		args    args
		want    []byte
		want1   counts
		wantErr bool
	}{
		{
			name: "parameter ctx",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context, o any) {
	fs.Debugf(o, "x")
}
`)},
			want: file(`func f(ctx context.Context, o any) {
	fs.DebugfCtx(ctx, o, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "parameter of another name",
			args: args{rel: "backend/p/p.go", src: file(`func f(c context.Context) {
	fs.Infof(nil, "x")
}
`)},
			want: file(`func f(c context.Context) {
	fs.InfofCtx(c, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "short declaration from context.WithCancel",
			args: args{rel: "lib/p/p.go", src: file(`func f() {
	c, cancel := context.WithCancel(context.Background())
	defer cancel()
	fs.Logf(nil, "x")
}
`)},
			want: file(`func f() {
	c, cancel := context.WithCancel(context.Background())
	defer cancel()
	fs.LogfCtx(c, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "short declaration from fs.AddConfig is the nearest",
			args: args{rel: "fs/sync/p.go", src: file(`func f(parent context.Context) {
	newCtx, ci := fs.AddConfig(parent)
	ci.LowLevelRetries = 1
	fs.Errorf(nil, "x")
}
`)},
			want: file(`func f(parent context.Context) {
	newCtx, ci := fs.AddConfig(parent)
	ci.LowLevelRetries = 1
	fs.ErrorfCtx(newCtx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "var of type context.Context",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	var ctx context.Context
	fs.Debugf(nil, "x")
}
`)},
			want: file(`func f() {
	var ctx context.Context
	fs.DebugfCtx(ctx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "scope of if",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	if ctx := context.TODO(); ctx != nil {
		fs.Debugf(nil, "in")
	}
	fs.Debugf(nil, "out")
}
`)},
			want: file(`func f() {
	if ctx := context.TODO(); ctx != nil {
		fs.DebugfCtx(ctx, nil, "in")
	}
	fs.Debugf(nil, "out")
}
`),
			want1: counts{calls: 2, rewritten: 1, nilLeft: 1},
		},
		{
			name: "scope of for",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	for c := context.TODO(); c != nil; c = nil {
		fs.Infof(nil, "in")
	}
	fs.Infof(nil, "out")
}
`)},
			want: file(`func f() {
	for c := context.TODO(); c != nil; c = nil {
		fs.InfofCtx(c, nil, "in")
	}
	fs.Infof(nil, "out")
}
`),
			want1: counts{calls: 2, rewritten: 1, nilLeft: 1},
		},
		{
			name: "closure with a parameter",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	g := func(c context.Context) {
		fs.Debugf(nil, "x")
	}
	_ = g
}
`)},
			want: file(`func f() {
	g := func(c context.Context) {
		fs.DebugfCtx(c, nil, "x")
	}
	_ = g
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "closure without a parameter",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	go func() {
		fs.Debugf(nil, "x")
	}()
}
`)},
			want: file(`func f(ctx context.Context) {
	go func() {
		fs.DebugfCtx(ctx, nil, "x")
	}()
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "ctx wins over a nearer context",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	g := func(c context.Context) {
		fs.Debugf(nil, "x")
	}
	_ = g
}
`)},
			want: file(`func f(ctx context.Context) {
	g := func(c context.Context) {
		fs.DebugfCtx(ctx, nil, "x")
	}
	_ = g
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "range variable shadows the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(c context.Context, xs []string) {
	for _, c := range xs {
		fs.Debugf(c, "x")
	}
}
`)},
			want: file(`func f(c context.Context, xs []string) {
	for _, c := range xs {
		fs.Debugf(c, "x")
	}
}
`),
			want1: counts{calls: 1},
		},
		{
			name: "range variable shadows ctx",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context, n []int) {
	for ctx := range n {
		fs.Debugf(nil, "%d", ctx)
	}
}
`)},
			want: file(`func f(ctx context.Context, n []int) {
	for ctx := range n {
		fs.Debugf(nil, "%d", ctx)
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "type switch binding shadows ctx",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context, v any) {
	switch ctx := v.(type) {
	case int:
		fs.Debugf(nil, "%d", ctx)
	}
}
`)},
			want: file(`func f(ctx context.Context, v any) {
	switch ctx := v.(type) {
	case int:
		fs.Debugf(nil, "%d", ctx)
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "var without a type shadows ctx",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	{
		var ctx = 42
		fs.Debugf(nil, "%d", ctx)
	}
}
`)},
			want: file(`func f(ctx context.Context) {
	{
		var ctx = 42
		fs.Debugf(nil, "%d", ctx)
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "ctx after the first name of a short declaration",
			args: args{rel: "backend/p/p.go", src: file(`func f(parent context.Context) {
	g, ctx := errgroup.WithContext(parent)
	_ = g
	fs.Debugf(nil, "x")
}
`)},
			want: file(`func f(parent context.Context) {
	g, ctx := errgroup.WithContext(parent)
	_ = g
	fs.DebugfCtx(ctx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "context.Cause gives no context",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	err := context.Cause(nil)
	fs.Debugf(nil, "%v", err)
}
`)},
			want: file(`func f() {
	err := context.Cause(nil)
	fs.Debugf(nil, "%v", err)
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "var of a group shadows ctx in the next specs",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	{
		var (
			ctx = 42
			g   = func() {
				fs.Debugf(nil, "%d", ctx)
			}
		)
		g()
	}
}
`)},
			want: file(`func f(ctx context.Context) {
	{
		var (
			ctx = 42
			g   = func() {
				fs.Debugf(nil, "%d", ctx)
			}
		)
		g()
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "closure in a var value",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	var g = func() {
		fs.Debugf(nil, "x")
	}
	g()
}
`)},
			want: file(`func f(ctx context.Context) {
	var g = func() {
		fs.DebugfCtx(ctx, nil, "x")
	}
	g()
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "parameter shadows ctx",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	func(ctx string) {
		fs.Debugf(nil, ctx)
	}("x")
}
`)},
			want: file(`func f(ctx context.Context) {
	func(ctx string) {
		fs.Debugf(nil, ctx)
	}("x")
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "shadowed context falls back to the next one",
			args: args{rel: "backend/p/p.go", src: file(`func f(a, b context.Context) {
	func(b int) {
		fs.Debugf(nil, "x")
	}(1)
}
`)},
			want: file(`func f(a, b context.Context) {
	func(b int) {
		fs.DebugfCtx(a, nil, "x")
	}(1)
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "call before the declaration",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	fs.Debugf(nil, "x")
	ctx := context.TODO()
	_ = ctx
}
`)},
			want: file(`func f() {
	fs.Debugf(nil, "x")
	ctx := context.TODO()
	_ = ctx
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "no context",
			args: args{rel: "backend/p/p.go", src: file(`func f(o any) {
	fs.Errorf(o, "x")
}
`)},
			want: file(`func f(o any) {
	fs.Errorf(o, "x")
}
`),
			want1: counts{calls: 1},
		},
		{
			name: "unqualified call in the package fs",
			args: args{rel: "fs/config.go", src: []byte(`package fs

import "context"

func f(ctx context.Context) {
	Debugf(nil, "x")
}
`)},
			want: []byte(`package fs

import "context"

func f(ctx context.Context) {
	DebugfCtx(ctx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "unqualified call in another package",
			args: args{rel: "lib/p/p.go", src: []byte(`package p

import "context"

func f(ctx context.Context) {
	Debugf(nil, "x")
}
`)},
			want: []byte(`package p

import "context"

func f(ctx context.Context) {
	Debugf(nil, "x")
}
`),
		},
		{
			name: "LogPrintf",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	fs.LogPrintf(fs.LogLevelInfo, nil, "x")
}
`)},
			want: file(`func f(ctx context.Context) {
	fs.LogPrintfCtx(ctx, fs.LogLevelInfo, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "unformatted file keeps its text",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	x :=   1
	_ = x
	fs.Debugf(nil, "x")
}
`)},
			want: file(`func f(ctx context.Context) {
	x :=   1
	_ = x
	fs.DebugfCtx(ctx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "named result of a closure hides the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(c context.Context) {
	g := func() (c int) {
		fs.Debugf(nil, "x")
		return
	}
	_ = g
}
`)},
			want: file(`func f(c context.Context) {
	g := func() (c int) {
		fs.Debugf(nil, "x")
		return
	}
	_ = g
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "short declaration in a nested block hides the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(c context.Context) {
	{
		c := 1
		fs.Debugf(nil, "%d", c)
	}
}
`)},
			want: file(`func f(c context.Context) {
	{
		c := 1
		fs.Debugf(nil, "%d", c)
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "select case declaration hides the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(c context.Context, ch chan int) {
	select {
	case c := <-ch:
		fs.Debugf(nil, "%d", c)
	}
}
`)},
			want: file(`func f(c context.Context, ch chan int) {
	select {
	case c := <-ch:
		fs.Debugf(nil, "%d", c)
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "short declaration of the same block keeps the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(c context.Context) {
	c, err := g(c)
	_ = err
	fs.Debugf(nil, "x")
}
`)},
			want: file(`func f(c context.Context) {
	c, err := g(c)
	_ = err
	fs.DebugfCtx(c, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "LogPrintf without a context counts a nil object",
			args: args{rel: "backend/p/p.go", src: file(`func f() {
	fs.LogPrintf(fs.LogLevelInfo, nil, "x")
}
`)},
			want: file(`func f() {
	fs.LogPrintf(fs.LogLevelInfo, nil, "x")
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "LogPrintf without a context ignores a nil level",
			args: args{rel: "backend/p/p.go", src: file(`func f(o any) {
	fs.LogPrintf(nil, o, "x")
}
`)},
			want: file(`func f(o any) {
	fs.LogPrintf(nil, o, "x")
}
`),
			want1: counts{calls: 1},
		},
		{
			name: "local variable fs hides the package",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	fs := newFs()
	fs.Debugf(nil, "x")
}
`)},
			want: file(`func f(ctx context.Context) {
	fs := newFs()
	fs.Debugf(nil, "x")
}
`),
		},
		{
			name: "receiver fs hides the package",
			args: args{rel: "backend/p/p.go", src: file(`func (fs *T) f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: file(`func (fs *T) f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`),
		},
		{
			name: "type ctx hides the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	{
		type ctx int
		fs.Debugf(nil, "x")
	}
}
`)},
			want: file(`func f(ctx context.Context) {
	{
		type ctx int
		fs.Debugf(nil, "x")
	}
}
`),
			want1: counts{calls: 1, nilLeft: 1},
		},
		{
			name: "label ctx does not hide the context",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
ctx:
	for {
		fs.Debugf(nil, "x")
		break ctx
	}
}
`)},
			want: file(`func f(ctx context.Context) {
ctx:
	for {
		fs.DebugfCtx(ctx, nil, "x")
		break ctx
	}
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "unqualified call in a package fs outside the directory fs",
			args: args{rel: "lib/fs/p.go", src: []byte(`package fs

import "context"

func f(ctx context.Context) {
	Debugf(nil, "x")
}
`)},
			want: []byte(`package fs

import "context"

func f(ctx context.Context) {
	Debugf(nil, "x")
}
`),
		},
		{
			name: "call with a single multi-valued argument stays",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	fs.Debugf(pair())
}
`)},
			want: file(`func f(ctx context.Context) {
	fs.Debugf(pair())
}
`),
		},
		{
			name: "LogPrintf with a single multi-valued argument stays",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	fs.LogPrintf(pair3())
}
`)},
			want: file(`func f(ctx context.Context) {
	fs.LogPrintf(pair3())
}
`),
		},
		{
			name: "LogPrintf with two arguments stays",
			args: args{rel: "backend/p/p.go", src: file(`func f(ctx context.Context) {
	fs.LogPrintf(fs.LogLevelInfo, nil)
}
`)},
			want: file(`func f(ctx context.Context) {
	fs.LogPrintf(fs.LogLevelInfo, nil)
}
`),
		},
		{
			name: "import path with the major version 2",
			args: args{rel: "backend/p/p.go", src: fileFrom("github.com/rclone/rclone/v2/fs",
				`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: fileFrom("github.com/rclone/rclone/v2/fs", `func f(ctx context.Context) {
	fs.DebugfCtx(ctx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "import path with the major version 10",
			args: args{rel: "backend/p/p.go", src: fileFrom("github.com/rclone/rclone/v10/fs",
				`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: fileFrom("github.com/rclone/rclone/v10/fs", `func f(ctx context.Context) {
	fs.DebugfCtx(ctx, nil, "x")
}
`),
			want1: counts{calls: 1, rewritten: 1},
		},
		{
			name: "import path with the version v2x is not the package fs",
			args: args{rel: "backend/p/p.go", src: fileFrom("github.com/rclone/rclone/v2x/fs",
				`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: fileFrom("github.com/rclone/rclone/v2x/fs", `func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`),
		},
		{
			name: "import path with the directory vendor is not the package fs",
			args: args{rel: "backend/p/p.go", src: fileFrom("github.com/rclone/rclone/vendor/fs",
				`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: fileFrom("github.com/rclone/rclone/vendor/fs", `func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`),
		},
		{
			name: "import path with the version v02 is not the package fs",
			args: args{rel: "backend/p/p.go", src: fileFrom("github.com/rclone/rclone/v02/fs",
				`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: fileFrom("github.com/rclone/rclone/v02/fs", `func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`),
		},
		{
			name: "import path with the version v1 is not the package fs",
			args: args{rel: "backend/p/p.go", src: fileFrom("github.com/rclone/rclone/v1/fs",
				`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`)},
			want: fileFrom("github.com/rclone/rclone/v1/fs", `func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}
`),
		},
		{
			name:    "syntax error",
			args:    args{rel: "lib/p/p.go", src: []byte("package p\n\nfunc {\n")},
			wantErr: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, got1, err := rewrite(tt.args.rel, tt.args.src)
			if (err != nil) != tt.wantErr {
				t.Errorf("rewrite() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("rewrite() got = %s, want %s", got, tt.want)
			}
			if !reflect.DeepEqual(got1, tt.want1) {
				t.Errorf("rewrite() got1 = %+v, want %+v", got1, tt.want1)
			}
			if tt.wantErr {
				return
			}
			// A second run over the result changes nothing.
			again, again1, err := rewrite(tt.args.rel, got)
			if err != nil || !reflect.DeepEqual(again, got) || again1.rewritten != 0 {
				t.Errorf("rewrite() again = %s, %+v, %v, want the same text and no rewrites",
					again, again1, err)
			}
		})
	}
}

// writeTree creates the files of the map under root.
func writeTree(t *testing.T, root string, files map[string]string) {
	t.Helper()
	for rel, text := range files {
		p := filepath.Join(root, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(text), 0o644); err != nil {
			t.Fatal(err)
		}
	}
}

// readTree returns the files under root by their slash-separated paths.
func readTree(t *testing.T, root string) map[string]string {
	t.Helper()
	files := map[string]string{}
	err := filepath.WalkDir(root, func(p string, d os.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		text, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(root, p)
		files[filepath.ToSlash(rel)] = string(text)
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	return files
}

// with returns a copy of files with the file rel set to text.
func with(files map[string]string, rel, text string) map[string]string {
	out := map[string]string{rel: text}
	for k, v := range files {
		if k != rel {
			out[k] = v
		}
	}
	return out
}

func Test_run(t *testing.T) {
	type args struct {
		root  string
		write bool
	}
	pkg := string(file(`func f(ctx context.Context) {
	fs.Debugf(nil, "x")
}

func g(o any) {
	fs.Infof(o, "y")
}
`))
	pkgDone := string(file(`func f(ctx context.Context) {
	fs.DebugfCtx(ctx, nil, "x")
}

func g(o any) {
	fs.Infof(o, "y")
}
`))
	fsPkg := `package fs

import "context"

func f(ctx context.Context) {
	Debugf(nil, "x")
}
`
	fsPkgDone := `package fs

import "context"

func f(ctx context.Context) {
	DebugfCtx(ctx, nil, "x")
}
`
	tree := map[string]string{
		"backend/a/a.go":          pkg,
		"backend/a/a_test.go":     pkg,
		"backend/a/testdata/t.go": pkg,
		"backend/_x/x.go":         pkg,
		"backend/a/notes.txt":     "fs.Debugf(nil, \"x\")\n",
		"cmd/c/c.go":              pkg,
		"fs/log.go":               fsPkg,
		"fs/config.go":            fsPkg,
	}
	done := with(with(tree, "backend/a/a.go", pkgDone), "fs/config.go", fsPkgDone)
	tests := []struct {
		name      string
		args      args
		files     map[string]string
		links     map[string]string
		want      report
		wantFiles map[string]string
		wantErr   bool
	}{
		{
			name:  "dry run only counts",
			args:  args{write: false},
			files: tree,
			want: report{
				counts:  counts{calls: 3, rewritten: 2},
				left:    map[string]int{"backend/a/a.go": 1},
				skipped: []string{"lib"},
			},
			wantFiles: tree,
		},
		{
			name:  "write rewrites only the selected files",
			args:  args{write: true},
			files: tree,
			want: report{
				counts:  counts{calls: 3, rewritten: 2},
				changed: 2,
				left:    map[string]int{"backend/a/a.go": 1},
				skipped: []string{"lib"},
			},
			wantFiles: done,
		},
		{
			name:  "second run changes nothing",
			args:  args{write: true},
			files: done,
			want: report{
				counts:  counts{calls: 1},
				left:    map[string]int{"backend/a/a.go": 1},
				skipped: []string{"lib"},
			},
			wantFiles: done,
		},
		{
			name:    "no directory to rewrite",
			args:    args{write: true},
			files:   map[string]string{"cmd/c/c.go": pkg},
			wantErr: true,
		},
		{
			name:    "syntax error",
			args:    args{write: true},
			files:   with(tree, "lib/bad/bad.go", "package bad\n\nfunc {\n"),
			wantErr: true,
		},
		{
			name: "syntax error keeps the skipped directories",
			args: args{write: true},
			files: map[string]string{
				"lib/bad/bad.go": "package bad\n\nfunc {\n",
			},
			want:    report{skipped: []string{"backend", "fs"}},
			wantErr: true,
		},
		{
			name:    "stat error keeps the skipped directories",
			args:    args{write: true},
			links:   map[string]string{"lib": "lib"},
			want:    report{skipped: []string{"backend"}},
			wantErr: true,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			tt.args.root = t.TempDir()
			writeTree(t, tt.args.root, tt.files)
			for name, target := range tt.links {
				if err := os.Symlink(target, filepath.Join(tt.args.root, name)); err != nil {
					t.Fatal(err)
				}
			}
			got, err := run(tt.args.root, tt.args.write)
			if (err != nil) != tt.wantErr {
				t.Errorf("run() error = %v, wantErr %v", err, tt.wantErr)
				return
			}
			if !reflect.DeepEqual(got, tt.want) {
				t.Errorf("run() = %+v, want %+v", got, tt.want)
			}
			if tt.wantErr {
				return
			}
			if files := readTree(t, tt.args.root); !reflect.DeepEqual(files, tt.wantFiles) {
				t.Errorf("run() files = %v, want %v", files, tt.wantFiles)
			}
		})
	}
}

func Test_printReport(t *testing.T) {
	type args struct {
		r report
	}
	tests := []struct {
		name     string
		args     args
		wantW    string
		wantErrw string
	}{
		{
			name: "skipped directories go to errw",
			args: args{r: report{
				counts:  counts{calls: 5, rewritten: 2, nilLeft: 1},
				changed: 1,
				left:    map[string]int{"lib/b.go": 1, "backend/a.go": 1, "fs/c.go": 2},
				skipped: []string{"backend", "lib"},
			}},
			wantW: "ctxlog: calls=5 rewritten=2 left=3 left_nil=1 files_changed=1\n" +
				"ctxlog: left    2 fs/c.go\n" +
				"ctxlog: left    1 backend/a.go\n" +
				"ctxlog: left    1 lib/b.go\n",
			wantErrw: "ctxlog: no directory backend, skipped\n" +
				"ctxlog: no directory lib, skipped\n",
		},
		{
			name:  "nothing skipped",
			args:  args{r: report{left: map[string]int{}}},
			wantW: "ctxlog: calls=0 rewritten=0 left=0 left_nil=0 files_changed=0\n",
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := &bytes.Buffer{}
			errw := &bytes.Buffer{}
			printReport(w, errw, tt.args.r)
			if gotW := w.String(); gotW != tt.wantW {
				t.Errorf("printReport() gotW = %v, want %v", gotW, tt.wantW)
			}
			if gotErrw := errw.String(); gotErrw != tt.wantErrw {
				t.Errorf("printReport() gotErrw = %v, want %v", gotErrw, tt.wantErrw)
			}
		})
	}
}
