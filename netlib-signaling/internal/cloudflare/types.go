package cloudflare

import (
	"strings"

	"github.com/poki/netlib/internal/turnauth"
)

// Credentials is a type ALIAS (not a new type) to turnauth.Credentials, so
// this package's existing exported API (field names, JSON tags, every
// existing caller of cloudflare.Credentials) is completely unchanged, while
// *CredentialsClient below now also satisfies turnauth.Provider — see that
// package's doc comment for why this seam exists.
type Credentials = turnauth.Credentials

// response is the reply of Cloudflare's generate-ice-servers endpoint: a LIST
// of ICE servers, one STUN-only entry and one TURN entry that carries the
// username/credential and six addresses (UDP, TCP and TLS, on 3478/5349 and on
// 80/443 for networks that block those).
type response struct {
	ICEServers []struct {
		URLs       []string `json:"urls"`
		Username   string   `json:"username"`
		Credential string   `json:"credential"`
	} `json:"iceServers"`
}

// relay returns the TURN entry: every turn:/turns: address, with its login.
func (r response) relay() (urls []string, username, credential string) {
	for _, s := range r.ICEServers {
		if s.Username == "" {
			continue
		}
		for _, u := range s.URLs {
			if strings.HasPrefix(u, "turn:") || strings.HasPrefix(u, "turns:") {
				urls = append(urls, u)
			}
		}
		if len(urls) > 0 {
			return urls, s.Username, s.Credential
		}
	}
	return nil, "", ""
}
