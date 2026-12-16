//go:build !unix

package selector

import "testing"

func makeFIFO(t *testing.T, _ string) {
	t.Helper()
}
