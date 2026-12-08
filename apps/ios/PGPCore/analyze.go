// Package pgpcore is the OpenPGP of the iOS app: what the web app does in the browser with OpenPGP.js
// (apps/web/src/pgp), done on the phone with GopenPGP. The server never sees a passphrase, an unlocked key or a
// decrypted message; everything that touches them happens here.
//
// It is bound to Swift with gomobile (apps/ios/scripts/build-pgpcore.sh), so its API is made of what gomobile can
// carry: strings, byte slices, booleans and one opaque type, UnlockedKey. Structured answers are JSON.
package pgpcore

import (
	"bytes"
	"encoding/json"
	"mime"
	"regexp"
	"strings"
)

// This file reads where the OpenPGP content of a raw message is (RFC 3156), as apps/web/src/pgp/mime.ts does.
// Bytes are kept as they are: a multipart/signed signature covers the exact bytes of its first part.

type entity struct {
	mediaType string
	params    map[string]string
	start     int
	end       int
	bodyStart int
}

// readEntity is the entity between start and end: its Content-Type and where its body starts.
func readEntity(raw []byte, start, end int) entity {
	sub := raw[start:end]
	crlf := bytes.Index(sub, []byte("\r\n\r\n"))
	lf := bytes.Index(sub, []byte("\n\n"))
	headEnd, bodyOffset := len(sub), len(sub)
	switch {
	case bytes.HasPrefix(sub, []byte("\r\n")):
		headEnd, bodyOffset = 0, 2
	case bytes.HasPrefix(sub, []byte("\n")):
		headEnd, bodyOffset = 0, 1
	case crlf >= 0 && (lf < 0 || crlf <= lf):
		headEnd, bodyOffset = crlf, crlf+4
	case lf >= 0:
		headEnd, bodyOffset = lf, lf+2
	}
	unfolded := foldRe.ReplaceAllString(string(sub[:headEnd]), " ")
	value := "text/plain"
	for _, line := range strings.Split(unfolded, "\n") {
		line = strings.TrimRight(line, "\r")
		if len(line) > 13 && strings.EqualFold(line[:13], "content-type:") {
			value = line[13:]
			break
		}
	}
	mediaType, params := parseContentType(value)
	return entity{mediaType: mediaType, params: params, start: start, end: end, bodyStart: start + bodyOffset}
}

var foldRe = regexp.MustCompile(`\r?\n[ \t]+`)

func parseContentType(value string) (string, map[string]string) {
	mediaType, params, err := mime.ParseMediaType(strings.TrimSpace(value))
	if err != nil && mediaType == "" {
		// A header Go refuses as a whole still names its type before the first parameter.
		mediaType = strings.TrimSpace(strings.SplitN(value, ";", 2)[0])
	}
	if mediaType == "" {
		mediaType = "text/plain"
	}
	if params == nil {
		params = map[string]string{}
	}
	return strings.ToLower(mediaType), params
}

// splitMultipart gives the [start, end) of each part of a multipart body; a part ends before the line break of
// the next delimiter.
func splitMultipart(raw []byte, start, end int, boundary string) [][2]int {
	delim := []byte("--" + boundary)
	var ranges [][2]int
	pos, partStart := start, -1
	for {
		idx := indexFrom(raw, delim, pos)
		for idx >= 0 && idx < end && !(idx == start || raw[idx-1] == '\n') {
			idx = indexFrom(raw, delim, idx+1)
		}
		if idx < 0 || idx >= end {
			if partStart >= 0 {
				ranges = append(ranges, [2]int{partStart, end})
			}
			return ranges
		}
		if partStart >= 0 {
			partEnd := idx
			if partEnd > partStart && raw[partEnd-1] == '\n' {
				partEnd--
			}
			if partEnd > partStart && raw[partEnd-1] == '\r' {
				partEnd--
			}
			ranges = append(ranges, [2]int{partStart, max(partStart, partEnd)})
		}
		after := idx + len(delim)
		if bytes.HasPrefix(raw[after:], []byte("--")) {
			return ranges
		}
		eol := indexFrom(raw, []byte("\n"), after)
		if eol < 0 || eol >= end {
			return ranges
		}
		partStart = eol + 1
		pos = partStart
	}
}

func indexFrom(b, sep []byte, from int) int {
	if from > len(b) {
		return -1
	}
	i := bytes.Index(b[from:], sep)
	if i < 0 {
		return -1
	}
	return from + i
}

var (
	armoredMessage   = regexp.MustCompile(`(?s)-----BEGIN PGP MESSAGE-----.*?-----END PGP MESSAGE-----`)
	armoredSignature = regexp.MustCompile(`(?s)-----BEGIN PGP SIGNATURE-----.*?-----END PGP SIGNATURE-----`)
	// Inline PGP is a body that IS an armored block: one quoted or pasted in the middle of ordinary mail is that
	// mail's text, not an encrypted or signed message.
	wholeEncrypted   = regexp.MustCompile(`(?s)^-----BEGIN PGP MESSAGE-----.*?-----END PGP MESSAGE-----`)
	cleartextSigned  = regexp.MustCompile(`(?s)-----BEGIN PGP SIGNED MESSAGE-----.*?-----END PGP SIGNATURE-----`)
	lineBreak        = regexp.MustCompile(`\r?\n`)
)

// Analysis is where the OpenPGP content of a message is. Kind is one of "encrypted", "signed",
// "inlineEncrypted", "inlineSigned", "partlySigned", or "" for none.
type Analysis struct {
	Kind string `json:"kind"`
	// The ciphertext, armored (encrypted, inlineEncrypted).
	Armored string `json:"armored,omitempty"`
	// The exact bytes a multipart/signed signature covers, CRLF line ends (signed).
	SignedData []byte `json:"signedData,omitempty"`
	// The armored detached signature (signed).
	Signature string `json:"signature,omitempty"`
	// The whole cleartext-signed block (inlineSigned).
	Cleartext string `json:"cleartext,omitempty"`
}

func findPGPMIME(raw []byte, node entity) *Analysis {
	boundary := node.params["boundary"]
	if boundary == "" {
		return nil
	}
	protocol := strings.ToLower(node.params["protocol"])
	if node.mediaType == "multipart/encrypted" && protocol == "application/pgp-encrypted" {
		parts := splitMultipart(raw, node.bodyStart, node.end, boundary)
		if len(parts) < 2 {
			return nil
		}
		second := readEntity(raw, parts[1][0], parts[1][1])
		m := armoredMessage.Find(raw[second.bodyStart:second.end])
		if m == nil {
			return nil
		}
		return &Analysis{Kind: "encrypted", Armored: string(m)}
	}
	if node.mediaType == "multipart/signed" && protocol == "application/pgp-signature" {
		parts := splitMultipart(raw, node.bodyStart, node.end, boundary)
		if len(parts) < 2 {
			return nil
		}
		second := readEntity(raw, parts[1][0], parts[1][1])
		sig := armoredSignature.Find(raw[second.bodyStart:second.end])
		if sig == nil {
			return nil
		}
		signed := lineBreak.ReplaceAll(raw[parts[0][0]:parts[0][1]], []byte("\r\n"))
		return &Analysis{Kind: "signed", SignedData: signed, Signature: string(sig)}
	}
	return nil
}

// analyze is the OpenPGP content of a message's raw source, or nil. Only a signature over everything the reader
// shows can say the message is signed; one over a part (a list footer added after it, a signed block quoted in a
// reply) says nothing about the rest, so it is partlySigned.
func analyze(raw []byte) *Analysis {
	root := readEntity(raw, 0, len(raw))
	if top := findPGPMIME(raw, root); top != nil {
		return top
	}
	if root.mediaType == "multipart/mixed" && root.params["boundary"] != "" {
		parts := splitMultipart(raw, root.bodyStart, root.end, root.params["boundary"])
		if len(parts) > 0 {
			if first := findPGPMIME(raw, readEntity(raw, parts[0][0], parts[0][1])); first != nil && first.Kind == "signed" {
				return &Analysis{Kind: "partlySigned"}
			}
		}
	}
	parsed, err := parseMessage(raw)
	if err != nil {
		return nil
	}
	text := strings.TrimSpace(parsed.text)
	if m := wholeEncrypted.FindString(text); m != "" {
		return &Analysis{Kind: "inlineEncrypted", Armored: m}
	}
	if loc := cleartextSigned.FindStringIndex(text); loc != nil {
		// Signed only when the signed text is all the reader shows: no HTML alternative, no other part.
		if loc[0] == 0 && loc[1] == len(text) && !parsed.hasHTML && len(parsed.attachments) == 0 {
			return &Analysis{Kind: "inlineSigned", Cleartext: text}
		}
		return &Analysis{Kind: "partlySigned"}
	}
	return nil
}

// Analyze is the OpenPGP content of a raw message (RFC 5322 bytes) as JSON Analysis; kind "" when there is none.
func Analyze(raw []byte) ([]byte, error) {
	a := analyze(raw)
	if a == nil {
		a = &Analysis{}
	}
	return json.Marshal(a)
}

var addressRe = regexp.MustCompile(`[^\s<>,;:"]+@[^\s<>,;:"]+`)

// DeliveryAddresses is the addresses the message was delivered to, from its own headers (To, Cc, Delivered-To,
// X-Original-To), lower case, as a JSON array: which of the user's keys to try first for a hidden recipient.
func DeliveryAddresses(raw []byte) []byte {
	head := raw[:min(len(raw), 64*1024)]
	if i := bytes.Index(head, []byte("\r\n\r\n")); i >= 0 {
		head = head[:i]
	} else if i := bytes.Index(head, []byte("\n\n")); i >= 0 {
		head = head[:i]
	}
	unfolded := foldRe.ReplaceAllString(string(head), " ")
	seen := map[string]bool{}
	out := []string{}
	for _, line := range strings.Split(unfolded, "\n") {
		name, value, ok := strings.Cut(strings.TrimRight(line, "\r"), ":")
		if !ok {
			continue
		}
		switch strings.ToLower(name) {
		case "to", "cc", "delivered-to", "x-original-to":
			for _, a := range addressRe.FindAllString(value, -1) {
				a = strings.ToLower(a)
				if !seen[a] {
					seen[a] = true
					out = append(out, a)
				}
			}
		}
	}
	data, _ := json.Marshal(out)
	return data
}
