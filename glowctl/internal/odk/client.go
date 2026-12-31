// Package odk talks to ODK Central through the local proxy.
package odk

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/oxwrc/glow/glowctl/internal/config"
	"github.com/oxwrc/glow/glowctl/internal/proxy"
)

// Client is a minimal ODK Central API client. Requests carry Host header host.
type Client struct {
	base string
	host string
	hc   *http.Client
}

// NewClient dials the local Caddy proxy (loopback) with SNI/Host odk.<domain>,
// or plain HTTP to the proxy's HTTP port in off mode.
func NewClient(cfg *config.Config) *Client {
	host := "odk." + cfg.Domain
	tr, base := proxy.Transport(cfg, host)
	return &Client{base: base, host: host, hc: &http.Client{Timeout: 30 * time.Second, Transport: tr}}
}

// NewClientForBase targets baseURL directly (tests), sending Host: host.
func NewClientForBase(baseURL, host string) *Client {
	return &Client{base: baseURL, host: host, hc: &http.Client{Timeout: 30 * time.Second}}
}

// do sends a request and returns status and body. token may be empty.
func (c *Client) do(ctx context.Context, method, path, token string, body any) (int, []byte, error) {
	var rd io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, nil, err
		}
		rd = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.base+path, rd)
	if err != nil {
		return 0, nil, err
	}
	req.Host = c.host
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := c.hc.Do(req)
	if err != nil {
		return 0, nil, fmt.Errorf("%s %s: %w", method, path, err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
	return resp.StatusCode, b, err
}

func statusErr(method, path string, code int) error {
	return fmt.Errorf("ODK %s %s: unexpected HTTP status %d", method, path, code)
}

func (c *Client) getJSON(ctx context.Context, path, token string, out any) error {
	code, b, err := c.do(ctx, "GET", path, token, nil)
	if err != nil {
		return err
	}
	if code/100 != 2 {
		return statusErr("GET", path, code)
	}
	return json.Unmarshal(b, out)
}

// Ready reports whether GET / answers with a non-error status.
func (c *Client) Ready(ctx context.Context) error {
	code, _, err := c.do(ctx, "GET", "/", "", nil)
	if err != nil {
		return err
	}
	if code < 200 || code >= 400 {
		return statusErr("GET", "/", code)
	}
	return nil
}

// WaitReady polls Ready up to attempts times, interval apart, writing a
// progress line to out every `every` while it keeps failing.
func WaitReady(ctx context.Context, c *Client, attempts int, interval time.Duration, out io.Writer, every time.Duration) error {
	var last error
	start := time.Now()
	lastLine := start
	for i := 0; i < attempts; i++ {
		if last = c.Ready(ctx); last == nil {
			return nil
		}
		if i == attempts-1 {
			break
		}
		if now := time.Now(); now.Sub(lastLine) >= every {
			lastLine = now
			fmt.Fprintf(out, "[glowctl] still waiting for ODK Central (%s): %v\n", now.Sub(start).Round(time.Second), last)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(interval):
		}
	}
	return fmt.Errorf("ODK not ready after %d attempts: %w", attempts, last)
}

// Login returns a session token.
func (c *Client) Login(ctx context.Context, email, password string) (string, error) {
	code, b, err := c.do(ctx, "POST", "/v1/sessions", "", map[string]string{"email": email, "password": password})
	if err != nil {
		return "", err
	}
	if code/100 != 2 {
		return "", fmt.Errorf("ODK login as %s failed: HTTP %d", email, code)
	}
	var r struct {
		Token string `json:"token"`
	}
	if err := json.Unmarshal(b, &r); err != nil || r.Token == "" {
		return "", fmt.Errorf("ODK login as %s: no token in response", email)
	}
	return r.Token, nil
}

// Logout deletes the session.
func (c *Client) Logout(ctx context.Context, token string) error {
	path := "/v1/sessions/" + url.PathEscape(token)
	code, _, err := c.do(ctx, "DELETE", path, token, nil)
	if err != nil {
		// The URL (and error text) contains the token; never surface it.
		return fmt.Errorf("ODK logout: request failed")
	}
	if code/100 != 2 {
		return fmt.Errorf("ODK logout: HTTP %d", code)
	}
	return nil
}

// ProjectByName returns the id of the project with exactly this name, or 0.
func (c *Client) ProjectByName(ctx context.Context, token, name string) (int, error) {
	var ps []struct {
		ID   int    `json:"id"`
		Name string `json:"name"`
	}
	if err := c.getJSON(ctx, "/v1/projects", token, &ps); err != nil {
		return 0, err
	}
	for _, p := range ps {
		if p.Name == name {
			return p.ID, nil
		}
	}
	return 0, nil
}

// CreateProject creates a project and returns its id.
func (c *Client) CreateProject(ctx context.Context, token, name string) (int, error) {
	code, b, err := c.do(ctx, "POST", "/v1/projects", token, map[string]string{"name": name})
	if err != nil {
		return 0, err
	}
	if code/100 != 2 {
		return 0, statusErr("POST", "/v1/projects", code)
	}
	var r struct {
		ID int `json:"id"`
	}
	if err := json.Unmarshal(b, &r); err != nil || r.ID == 0 {
		return 0, fmt.Errorf("ODK create project: no id in response")
	}
	return r.ID, nil
}

// UserByEmail returns the actor id of the user, or 0 when absent.
func (c *Client) UserByEmail(ctx context.Context, token, email string) (int, error) {
	var us []struct {
		ID    int    `json:"id"`
		Email string `json:"email"`
	}
	if err := c.getJSON(ctx, "/v1/users", token, &us); err != nil {
		return 0, err
	}
	for _, u := range us {
		if strings.EqualFold(u.Email, email) {
			return u.ID, nil
		}
	}
	return 0, nil
}

// RoleID returns the id of the role ODK knows by system name (e.g. "viewer"):
// ids are not fixed by name, so never hardcode them.
func (c *Client) RoleID(ctx context.Context, token, system string) (int, error) {
	var rs []struct {
		ID     int    `json:"id"`
		System string `json:"system"`
	}
	if err := c.getJSON(ctx, "/v1/roles", token, &rs); err != nil {
		return 0, err
	}
	for _, r := range rs {
		if r.System == system {
			return r.ID, nil
		}
	}
	return 0, fmt.Errorf("ODK has no %q role", system)
}

// RolesOf returns the role ids actor holds on the project.
func (c *Client) RolesOf(ctx context.Context, token string, project, actor int) ([]int, error) {
	var as []struct {
		ActorID int `json:"actorId"`
		RoleID  int `json:"roleId"`
	}
	if err := c.getJSON(ctx, fmt.Sprintf("/v1/projects/%d/assignments", project), token, &as); err != nil {
		return nil, err
	}
	var ids []int
	for _, a := range as {
		if a.ActorID == actor {
			ids = append(ids, a.RoleID)
		}
	}
	return ids, nil
}

// Assign grants roleID to actor on the project. 409 (already assigned) is success.
func (c *Client) Assign(ctx context.Context, token string, project, roleID, actor int) error {
	path := fmt.Sprintf("/v1/projects/%d/assignments/%d/%d", project, roleID, actor)
	code, _, err := c.do(ctx, "POST", path, token, nil)
	if err != nil {
		return err
	}
	if code/100 != 2 && code != http.StatusConflict {
		return statusErr("POST", path, code)
	}
	return nil
}

// Unassign revokes roleID from actor on the project.
func (c *Client) Unassign(ctx context.Context, token string, project, roleID, actor int) error {
	path := fmt.Sprintf("/v1/projects/%d/assignments/%d/%d", project, roleID, actor)
	code, _, err := c.do(ctx, "DELETE", path, token, nil)
	if err != nil {
		return err
	}
	if code/100 != 2 {
		return statusErr("DELETE", path, code)
	}
	return nil
}
