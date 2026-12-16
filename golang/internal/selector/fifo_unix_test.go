//go:build unix

package selector

import (
	"syscall"
	"testing"
)

func makeFIFO(t *testing.T, file string) {
	t.Helper()
	if err := syscall.Mkfifo(file, 0o644); err != nil {
		t.Fatal(err)
	}
}
