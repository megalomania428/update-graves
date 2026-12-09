// Command ctxlog [-w] <root> rewrites log calls of rclone such as fs.Debugf(o, ...)
// into fs.DebugfCtx(ctx, o, ...) where a context variable is in scope, and prints
// the counts; -w writes the files.
package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/token"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// cspell:ignore ctxlog ents blk fset recv repl cnt errw Debugf Infof Logf

// fsPath is the import path of the package with the log functions; the path with
// the major version of the module, such as .../rclone/v2/fs, is accepted too.
const fsPath = "github.com/rclone/rclone/fs"

// isFsPath tells whether the import path is fsPath or its form with a major version
// of 2 or more.
func isFsPath(p string) bool {
	if p == fsPath {
		return true
	}
	root, ok := strings.CutSuffix(p, "/fs")
	if !ok {
		return false
	}
	major, ok := strings.CutPrefix(root, "github.com/rclone/rclone/v")
	n, err := strconv.Atoi(major)
	return ok && err == nil && n >= 2 && strconv.Itoa(n) == major
}

// dirs are the directories of the tree that are rewritten, in this order.
var dirs = []string{"backend", "lib", "fs"}

// funcs maps the log functions to the names of their context variants.
var funcs = map[string]string{
	"Debugf": "DebugfCtx", "Infof": "InfofCtx", "Logf": "LogfCtx", "Errorf": "ErrorfCtx",
	"LogPrintf": "LogPrintfCtx",
}

// counts are the log calls found, the rewritten ones and the ones left with a nil
// object.
type counts struct {
	calls, rewritten, nilLeft int
}

func (c *counts) add(o counts) {
	c.calls += o.calls
	c.rewritten += o.rewritten
	c.nilLeft += o.nilLeft
}

// report is the result of a run: the counts, the number of written files, the calls
// left by file and the directories of dirs that the root lacks.
type report struct {
	counts
	changed int
	left    map[string]int
	skipped []string
}

// output is a rewritten file waiting to be written.
type output struct {
	path string
	data []byte
	perm fs.FileMode
}

type edit struct {
	off  int
	text string
}

// entry is a name declared in the block blk; ctx tells whether it holds a context.
type entry struct {
	name string
	ctx  bool
	blk  int
}

// scope lists the names visible at a point of a function, the innermost last, and
// the current block. Declaring copies the list, so a scope is never changed by the
// scopes derived from it.
type scope struct {
	ents []entry
	blk  int
}

func (s scope) declare(name string, ctx bool) scope {
	if name == "_" {
		return s
	}
	s.ents = append(s.ents[:len(s.ents):len(s.ents)], entry{name, ctx, s.blk})
	return s
}

// find returns the index of the innermost declaration of the name or -1.
func (s scope) find(name string) int {
	for i := len(s.ents) - 1; i >= 0; i-- {
		if s.ents[i].name == name {
			return i
		}
	}
	return -1
}

func (s scope) isCtx(name string) bool {
	i := s.find(name)
	return i >= 0 && s.ents[i].ctx
}

// local tells whether the name is declared in the current block.
func (s scope) local(name string) bool {
	i := s.find(name)
	return i >= 0 && s.ents[i].blk == s.blk
}

// pick returns the context for a call: ctx when it is visible, else the innermost
// visible context variable, or an empty string when there is none.
func (s scope) pick() string {
	if s.isCtx("ctx") {
		return "ctx"
	}
	for i := len(s.ents) - 1; i >= 0; i-- {
		if e := s.ents[i]; e.ctx && s.find(e.name) == i {
			return e.name
		}
	}
	return ""
}

func isContextType(e ast.Expr) bool {
	sel, ok := e.(*ast.SelectorExpr)
	if !ok {
		return false
	}
	x, ok := sel.X.(*ast.Ident)
	return ok && x.Name == "context" && sel.Sel.Name == "Context"
}

// contextFuncs are the functions of the package context that return a context.
var contextFuncs = map[string]bool{
	"Background": true, "WithCancel": true, "WithCancelCause": true,
	"TODO":         true, // DevSkim: ignore DS176209
	"WithDeadline": true, "WithDeadlineCause": true, "WithTimeout": true,
	"WithTimeoutCause": true, "WithValue": true, "WithoutCancel": true,
}

// contextValue tells whether the expression likely gives a context: a visible
// context variable or a call of contextFuncs, fs.AddConfig, filter.AddConfig or
// accounting.WithStatsGroup.
func contextValue(e ast.Expr, s scope) bool {
	switch v := e.(type) {
	case *ast.Ident:
		return s.isCtx(v.Name)
	case *ast.CallExpr:
		sel, ok := v.Fun.(*ast.SelectorExpr)
		if !ok {
			return false
		}
		x, ok := sel.X.(*ast.Ident)
		if !ok || s.find(x.Name) >= 0 {
			return false
		}
		switch x.Name {
		case "context":
			return contextFuncs[sel.Sel.Name]
		case "fs", "filter":
			return sel.Sel.Name == "AddConfig"
		case "accounting":
			return sel.Sel.Name == "WithStatsGroup"
		}
	}
	return false
}

// importName returns the name of the imported package fs, or an empty string when
// the file does not import it under a usable name.
func importName(f *ast.File) string {
	for _, imp := range f.Imports {
		if p, err := strconv.Unquote(imp.Path.Value); err != nil || !isFsPath(p) {
			continue
		}
		if imp.Name == nil {
			return "fs"
		}
		if n := imp.Name.Name; n != "_" && n != "." {
			return n
		}
	}
	return ""
}

type walker struct {
	fset   *token.FileSet
	pkgFs  bool   // the file belongs to the package fs itself
	fsName string // the name of the imported package fs, empty when absent
	blocks int
	edits  []edit
	cnt    counts
}

func (w *walker) enter(s scope) scope {
	w.blocks++
	return scope{ents: s.ents, blk: w.blocks}
}

func (w *walker) call(c *ast.CallExpr, s scope) {
	var name string
	var end token.Pos
	switch f := c.Fun.(type) {
	case *ast.SelectorExpr:
		x, ok := f.X.(*ast.Ident)
		if !ok || w.fsName == "" || x.Name != w.fsName || s.find(x.Name) >= 0 {
			return
		}
		name, end = f.Sel.Name, f.Sel.End()
	case *ast.Ident:
		if !w.pkgFs || s.find(f.Name) >= 0 {
			return
		}
		name, end = f.Name, f.End()
	default:
		return
	}
	repl, ok := funcs[name]
	// A single multi-valued argument, as in fs.Debugf(pair()), cannot take a context.
	if !ok || len(c.Args) < 2 || (name == "LogPrintf" && len(c.Args) < 3) {
		return
	}
	w.cnt.calls++
	v := s.pick()
	if v == "" {
		obj := c.Args[0]
		if name == "LogPrintf" {
			obj = c.Args[1]
		}
		if id, ok := obj.(*ast.Ident); ok && id.Name == "nil" {
			w.cnt.nilLeft++
		}
		return
	}
	w.cnt.rewritten++
	w.edits = append(w.edits,
		edit{w.fset.Position(end).Offset, repl[len(name):]},
		edit{w.fset.Position(c.Args[0].Pos()).Offset, v + ", "})
}

func (w *walker) expr(n ast.Node, s scope) {
	if n == nil {
		return
	}
	ast.Inspect(n, func(n ast.Node) bool {
		switch v := n.(type) {
		case *ast.FuncLit:
			w.fn(nil, v.Type, v.Body, s)
			return false
		case *ast.CallExpr:
			w.call(v, s)
		}
		return true
	})
}

// fn walks a function body. The receiver, the type parameters and the results
// never hold a context, the parameters hold one when their type is context.Context.
func (w *walker) fn(recv *ast.FieldList, ft *ast.FuncType, body *ast.BlockStmt, s scope) {
	if body == nil {
		return
	}
	c := w.enter(s)
	for _, fl := range []*ast.FieldList{recv, ft.TypeParams, ft.Params, ft.Results} {
		if fl == nil {
			continue
		}
		for _, f := range fl.List {
			for _, n := range f.Names {
				c = c.declare(n.Name, fl == ft.Params && isContextType(f.Type))
			}
		}
	}
	w.block(body.List, c)
}

func (w *walker) block(list []ast.Stmt, s scope) {
	for _, st := range list {
		s = w.stmt(st, s)
	}
}

// define declares the new names of a short variable declaration or, with a nil
// rhs, of a range clause. The type of a name is unknown, so only ctx and a first
// name with a context value count as contexts.
func (w *walker) define(s scope, lhs, rhs []ast.Expr) scope {
	t := s
	for i, e := range lhs {
		id, ok := e.(*ast.Ident)
		if !ok || id.Name == "_" || s.local(id.Name) {
			continue
		}
		ctx := rhs != nil &&
			(id.Name == "ctx" || (i == 0 && len(rhs) == 1 && contextValue(rhs[0], t)))
		s = s.declare(id.Name, ctx)
	}
	return s
}

// genDecl walks a declaration inside a function and declares its names. The scope
// of a variable starts after its spec, so the values of a spec do not see it.
func (w *walker) genDecl(g *ast.GenDecl, s scope) scope {
	for _, sp := range g.Specs {
		switch v := sp.(type) {
		case *ast.TypeSpec:
			s = s.declare(v.Name.Name, false)
			w.expr(v.Type, s)
		case *ast.ValueSpec:
			w.expr(v.Type, s)
			for _, e := range v.Values {
				w.expr(e, s)
			}
			for _, n := range v.Names {
				s = s.declare(n.Name, g.Tok == token.VAR && v.Type != nil && isContextType(v.Type))
			}
		}
	}
	return s
}

// clauses walks the clauses of a switch, a type switch or a select statement; bind
// is the variable of a type switch, declared in every clause.
func (w *walker) clauses(body *ast.BlockStmt, s scope, bind *ast.Ident) {
	for _, st := range body.List {
		c := w.enter(s)
		switch cl := st.(type) {
		case *ast.CaseClause:
			for _, e := range cl.List {
				w.expr(e, s)
			}
			if bind != nil {
				c = c.declare(bind.Name, false)
			}
			w.block(cl.Body, c)
		case *ast.CommClause:
			c = w.stmt(cl.Comm, c)
			w.block(cl.Body, c)
		}
	}
}

func (w *walker) stmt(st ast.Stmt, s scope) scope {
	switch v := st.(type) {
	case nil:
	case *ast.BlockStmt:
		w.block(v.List, w.enter(s))
	case *ast.IfStmt:
		c := w.stmt(v.Init, w.enter(s))
		w.expr(v.Cond, c)
		w.stmt(v.Body, c)
		w.stmt(v.Else, c)
	case *ast.ForStmt:
		c := w.stmt(v.Init, w.enter(s))
		w.expr(v.Cond, c)
		w.stmt(v.Post, c)
		w.stmt(v.Body, c)
	case *ast.RangeStmt:
		w.expr(v.X, s)
		c := w.enter(s)
		if v.Tok == token.DEFINE {
			c = w.define(c, []ast.Expr{v.Key, v.Value}, nil)
		} else {
			w.expr(v.Key, s)
			w.expr(v.Value, s)
		}
		w.stmt(v.Body, c)
	case *ast.SwitchStmt:
		c := w.stmt(v.Init, w.enter(s))
		w.expr(v.Tag, c)
		w.clauses(v.Body, c, nil)
	case *ast.TypeSwitchStmt:
		c := w.stmt(v.Init, w.enter(s))
		var bind *ast.Ident
		switch a := v.Assign.(type) {
		case *ast.AssignStmt:
			for _, e := range a.Rhs {
				w.expr(e, c)
			}
			if len(a.Lhs) == 1 {
				bind, _ = a.Lhs[0].(*ast.Ident)
			}
		case *ast.ExprStmt:
			w.expr(a.X, c)
		}
		w.clauses(v.Body, c, bind)
	case *ast.SelectStmt:
		w.clauses(v.Body, s, nil)
	case *ast.LabeledStmt:
		return w.stmt(v.Stmt, s)
	case *ast.AssignStmt:
		for _, e := range v.Rhs {
			w.expr(e, s)
		}
		for _, e := range v.Lhs {
			w.expr(e, s)
		}
		if v.Tok == token.DEFINE {
			return w.define(s, v.Lhs, v.Rhs)
		}
	case *ast.DeclStmt:
		if g, ok := v.Decl.(*ast.GenDecl); ok {
			return w.genDecl(g, s)
		}
	default:
		w.expr(st, s)
	}
	return s
}

// rewrite returns the rewritten source of the file rel and the counts of its log
// calls. The result is formatted only when the source is, so the text around the
// calls stays as it is.
func rewrite(rel string, src []byte) ([]byte, counts, error) {
	fset := token.NewFileSet()
	f, err := parser.ParseFile(fset, rel, src, parser.SkipObjectResolution)
	if err != nil {
		return nil, counts{}, err
	}
	w := &walker{
		fset:   fset,
		pkgFs:  f.Name.Name == "fs" && path.Dir(rel) == "fs",
		fsName: importName(f),
	}
	for _, d := range f.Decls {
		switch v := d.(type) {
		case *ast.FuncDecl:
			w.fn(v.Recv, v.Type, v.Body, scope{})
		case *ast.GenDecl:
			w.expr(v, scope{})
		}
	}
	if len(w.edits) == 0 {
		return src, w.cnt, nil
	}
	sort.Slice(w.edits, func(i, j int) bool { return w.edits[i].off > w.edits[j].off })
	out := append([]byte{}, src...)
	for _, e := range w.edits {
		out = append(out[:e.off], append([]byte(e.text), out[e.off:]...)...)
	}
	if formatted, err := format.Source(src); err == nil && bytes.Equal(formatted, src) {
		if out, err = format.Source(out); err != nil {
			return nil, counts{}, err
		}
	}
	return out, w.cnt, nil
}

// skipDir tells whether the walk skips the directory, like the go command does.
func skipDir(name string) bool {
	return name == "testdata" || name == "vendor" ||
		strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_")
}

// run counts the log calls of the tree under root and, when write is set, writes
// the rewritten files. Nothing is written when any file fails to read or parse. The
// report of a run that fails holds only the directories found missing so far, so that
// the caller can print them before the error; none is reported when no directory exists.
func run(root string, write bool) (report, error) {
	r := report{left: map[string]int{}}
	var outs []output
	var tops []string
	for _, dir := range dirs {
		top := filepath.Join(root, dir)
		fi, err := os.Stat(top)
		if errors.Is(err, fs.ErrNotExist) || (err == nil && !fi.IsDir()) {
			r.skipped = append(r.skipped, dir)
			continue
		}
		if err != nil {
			return report{skipped: r.skipped}, err
		}
		tops = append(tops, top)
	}
	if len(r.skipped) == len(dirs) {
		return report{}, fmt.Errorf("%s: no directory %s", root, strings.Join(dirs, ", "))
	}
	fail := report{skipped: r.skipped}
	for _, top := range tops {
		err := filepath.WalkDir(top, func(p string, d fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			if d.IsDir() {
				if p != top && skipDir(d.Name()) {
					return filepath.SkipDir
				}
				return nil
			}
			name := d.Name()
			if !d.Type().IsRegular() || !strings.HasSuffix(name, ".go") ||
				strings.HasSuffix(name, "_test.go") {
				return nil
			}
			rel, err := filepath.Rel(root, p)
			if err != nil {
				return err
			}
			rel = filepath.ToSlash(rel)
			if rel == "fs/log.go" {
				return nil
			}
			src, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			out, c, err := rewrite(rel, src)
			if err != nil {
				return fmt.Errorf("%s: %w", rel, err)
			}
			r.add(c)
			if n := c.calls - c.rewritten; n > 0 {
				r.left[rel] = n
			}
			if !write || bytes.Equal(out, src) {
				return nil
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			outs = append(outs, output{p, out, info.Mode().Perm()})
			return nil
		})
		if err != nil {
			return fail, err
		}
	}
	for _, o := range outs {
		if err := os.WriteFile(o.path, o.data, o.perm); err != nil {
			return fail, err
		}
		r.changed++
	}
	return r, nil
}

// printSkipped prints the skipped directories to errw.
func printSkipped(errw io.Writer, skipped []string) {
	for _, dir := range skipped {
		fmt.Fprintf(errw, "ctxlog: no directory %s, skipped\n", dir)
	}
}

// printReport prints the skipped directories to errw and the counts and the 25
// files with the most calls left to w.
func printReport(w, errw io.Writer, r report) {
	printSkipped(errw, r.skipped)
	fmt.Fprintf(w, "ctxlog: calls=%d rewritten=%d left=%d left_nil=%d files_changed=%d\n",
		r.calls, r.rewritten, r.calls-r.rewritten, r.nilLeft, r.changed)
	files := make([]string, 0, len(r.left))
	for f := range r.left {
		files = append(files, f)
	}
	sort.Slice(files, func(i, j int) bool {
		if r.left[files[i]] != r.left[files[j]] {
			return r.left[files[i]] > r.left[files[j]]
		}
		return files[i] < files[j]
	})
	for i, f := range files {
		if i == 25 {
			break
		}
		fmt.Fprintf(w, "ctxlog: left %4d %s\n", r.left[f], f)
	}
}

func main() {
	write := flag.Bool("w", false, "write the rewritten files")
	flag.Usage = func() {
		fmt.Fprintln(flag.CommandLine.Output(), "usage: ctxlog [-w] <root>")
		flag.PrintDefaults()
	}
	flag.Parse()
	if flag.NArg() != 1 {
		flag.Usage()
		os.Exit(2)
	}
	r, err := run(flag.Arg(0), *write)
	if err != nil {
		printSkipped(os.Stderr, r.skipped)
		fmt.Fprintln(os.Stderr, "ctxlog:", err)
		os.Exit(1)
	}
	printReport(os.Stdout, os.Stderr, r)
}
