package odk

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"

	"github.com/oxwrc/glow/glowctl/internal/state"
)

// PublicLinkName must match the API's PUBLIC_LINK_NAME (glow_api/odk_client.py).
const PublicLinkName = "GLOW students"

// PublicLinksDir (under GLOW_STATE_DIR) is mounted read-only into the api
// container; a directory, not a file, so atomic rewrites are seen live.
const PublicLinksDir = "odk-public-links"

// PublicLink is one entry of the links file the API reads.
type PublicLink struct {
	Title string `json:"title"`
	Token string `json:"token"`
}

// EnsurePublicLinks makes sure each form has a live "GLOW students" public
// link and writes {formID: {title, token}} to path. Listing and creating public
// links needs Project Manager, so this runs with the admin token: the API's
// own ODK account stays a Project Viewer and builds each URL on demand from
// the form's enketoId, so nothing here waits for Enketo. Forms missing from
// ODK are skipped with a warning.
func EnsurePublicLinks(ctx context.Context, c *Client, token string, project int, formIDs []string, path string, out io.Writer) error {
	links := map[string]PublicLink{}
	for _, id := range formIDs {
		formPath := fmt.Sprintf("/v1/projects/%d/forms/%s", project, url.PathEscape(id))
		code, b, err := c.do(ctx, "GET", formPath, token, nil)
		if err != nil {
			return err
		}
		if code == http.StatusNotFound {
			fmt.Fprintf(out, "[glowctl] WARNING: no student survey link for %s: not found in ODK\n", id)
			continue
		}
		if code/100 != 2 {
			return formErr("GET", formPath, code, b)
		}
		var form struct {
			Name string `json:"name"`
		}
		if err := json.Unmarshal(b, &form); err != nil {
			return err
		}
		var existing []struct {
			DisplayName string `json:"displayName"`
			Token       string `json:"token"`
		}
		if err := c.getJSON(ctx, formPath+"/public-links", token, &existing); err != nil {
			return err
		}
		tok := ""
		for _, l := range existing {
			if l.DisplayName == PublicLinkName && l.Token != "" { // revoked links have no token
				tok = l.Token
				break
			}
		}
		if tok == "" {
			code, b, err := c.do(ctx, "POST", formPath+"/public-links", token, map[string]any{"displayName": PublicLinkName, "once": false})
			if err != nil {
				return err
			}
			if code/100 != 2 {
				return formErr("POST", formPath+"/public-links", code, b)
			}
			var created struct {
				Token string `json:"token"`
			}
			if err := json.Unmarshal(b, &created); err != nil || created.Token == "" {
				return fmt.Errorf("ODK create public link for %s: no token in response", id)
			}
			tok = created.Token
		}
		title := form.Name
		if title == "" {
			title = id
		}
		links[id] = PublicLink{Title: title, Token: tok}
	}
	b, err := json.MarshalIndent(links, "", "  ")
	if err != nil {
		return err
	}
	// 0644: the api container reads it; public-link tokens are public by design.
	return state.WriteFileAtomic(path, append(b, '\n'), 0o644)
}
