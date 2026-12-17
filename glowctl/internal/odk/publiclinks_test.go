package odk

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

// linkODK fakes the form and public-link endpoints of ODK Central.
type linkODK struct {
	mu    sync.Mutex
	forms map[string]string   // id -> enketoId ("" = not yet registered)
	links map[string][]string // id -> JSON link objects
	gets  map[string]int      // id -> form reads
	posts []string
	auth  []string
}

func (f *linkODK) server() *httptest.Server {
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		f.auth = append(f.auth, r.Header.Get("Authorization"))
		rest, ok := strings.CutPrefix(r.URL.Path, "/v1/projects/1/forms/")
		if !ok {
			w.WriteHeader(404)
			return
		}
		id, sub, _ := strings.Cut(rest, "/")
		enketo, exists := f.forms[id]
		if !exists {
			w.WriteHeader(404)
			return
		}
		switch {
		case r.Method == "GET" && sub == "":
			f.gets[id]++
			e := "null"
			if enketo != "" {
				e = fmt.Sprintf("%q", enketo)
			}
			fmt.Fprintf(w, `{"xmlFormId":%q,"name":"Title %s","enketoId":%s}`, id, id, e)
		case r.Method == "GET" && sub == "public-links":
			fmt.Fprintf(w, "[%s]", strings.Join(f.links[id], ","))
		case r.Method == "POST" && sub == "public-links":
			b, _ := io.ReadAll(r.Body)
			f.posts = append(f.posts, id+" "+string(b))
			l := fmt.Sprintf(`{"displayName":"GLOW students","once":false,"token":"new-%s"}`, id)
			f.links[id] = append(f.links[id], l)
			fmt.Fprint(w, l)
		default:
			w.WriteHeader(404)
		}
	}))
}

func readLinks(t *testing.T, p string) map[string]PublicLink {
	t.Helper()
	b, err := os.ReadFile(p)
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]PublicLink
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	return m
}

func TestEnsurePublicLinks(t *testing.T) {
	f := &linkODK{
		// c: not yet registered with Enketo; its token is recorded anyway (no polling).
		forms: map[string]string{"a": "ENKA", "b": "ENKB", "c": ""},
		gets:  map[string]int{},
		links: map[string][]string{
			// a: a revoked student link (token null), another name, then a live one to reuse.
			"a": {`{"displayName":"GLOW students","token":null}`, `{"displayName":"Other","token":"x"}`, `{"displayName":"GLOW students","token":"live-a"}`},
		},
	}
	srv := f.server()
	defer srv.Close()
	c := NewClientForBase(srv.URL, "odk.x")
	p := filepath.Join(t.TempDir(), "links.json")
	var out strings.Builder
	if err := EnsurePublicLinks(context.Background(), c, "TOK", 1, []string{"a", "b", "c", "missing"}, p, &out); err != nil {
		t.Fatal(err)
	}
	got := readLinks(t, p)
	want := map[string]PublicLink{
		"a": {Title: "Title a", Token: "live-a"},
		"b": {Title: "Title b", Token: "new-b"},
		"c": {Title: "Title c", Token: "new-c"},
	}
	if len(got) != len(want) || got["a"] != want["a"] || got["b"] != want["b"] || got["c"] != want["c"] {
		t.Fatalf("links = %+v", got)
	}
	for _, id := range []string{"a", "b", "c"} {
		if f.gets[id] != 1 {
			t.Fatalf("form %s read %d times, want 1 (no polling)", id, f.gets[id])
		}
	}
	if len(f.posts) != 2 || f.posts[0] != `b {"displayName":"GLOW students","once":false}` || !strings.HasPrefix(f.posts[1], "c ") {
		t.Fatalf("posts = %v", f.posts)
	}
	for _, a := range f.auth {
		if a != "Bearer TOK" {
			t.Fatalf("auth %q", a)
		}
	}
	if !strings.Contains(out.String(), "missing: not found in ODK") {
		t.Errorf("output lacks the missing-form warning:\n%s", out.String())
	}
	if fi, _ := os.Stat(p); fi.Mode().Perm() != 0o644 {
		t.Fatalf("mode %v", fi.Mode())
	}

	// Rerun reuses every link: no new public links.
	f.posts = nil
	if err := EnsurePublicLinks(context.Background(), c, "TOK", 1, []string{"a", "b"}, p, io.Discard); err != nil {
		t.Fatal(err)
	}
	if len(f.posts) != 0 {
		t.Fatalf("rerun posted %v", f.posts)
	}
	if got := readLinks(t, p)["b"]; got != want["b"] {
		t.Fatalf("rerun b = %+v", got)
	}
}
