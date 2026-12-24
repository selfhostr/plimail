package pgpcore

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"errors"
	"html"
	"io"
	"mime/quotedprintable"
	"net/textproto"
	"regexp"
	"strings"
	"unicode/utf8"

	gomime "github.com/ProtonMail/go-mime"
)

// What a message (or a decrypted MIME entity) shows: its text, whether it has HTML, its files. The plaintext of
// an OpenPGP message was never seen by the server's sanitizer, so its HTML is only ever turned into text here.

const (
	maxDepth = 16
	maxParts = 500
)

type parsedAttachment struct {
	Filename string `json:"filename"`
	MimeType string `json:"mimeType"`
	Data     []byte `json:"data"`
}

type parsed struct {
	subject     string
	text        string
	html        string
	hasHTML     bool
	attachments []parsedAttachment
	parts       int
}

func readHeader(raw []byte) (textproto.MIMEHeader, []byte, error) {
	r := textproto.NewReader(bufio.NewReader(bytes.NewReader(raw)))
	h, err := r.ReadMIMEHeader()
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, nil, err
	}
	// The body is what follows the blank line, byte for byte.
	e := readEntity(raw, 0, len(raw))
	return h, raw[e.bodyStart:], nil
}

func parseMessage(raw []byte) (*parsed, error) {
	h, body, err := readHeader(raw)
	if err != nil {
		return nil, err
	}
	p := &parsed{}
	if s := h.Get("Subject"); s != "" {
		p.subject = decodeHeader(s)
	}
	if err := p.walk(h, body, 0); err != nil {
		return nil, err
	}
	return p, nil
}

var errTooDeep = errors.New("invalidMessage")

func (p *parsed) walk(h textproto.MIMEHeader, body []byte, depth int) error {
	p.parts++
	if depth > maxDepth || p.parts > maxParts {
		return errTooDeep
	}
	mediaType, params := parseContentType(h.Get("Content-Type"))
	if h.Get("Content-Type") == "" {
		mediaType = "text/plain"
	}
	if strings.HasPrefix(mediaType, "multipart/") {
		boundary := params["boundary"]
		if boundary == "" {
			return nil
		}
		for _, r := range splitMultipart(body, 0, len(body), boundary) {
			ph, pb, err := readHeader(body[r[0]:r[1]])
			if err != nil {
				continue
			}
			if err := p.walk(ph, pb, depth+1); err != nil {
				return err
			}
		}
		return nil
	}
	if mediaType == "message/rfc822" {
		p.attachments = append(p.attachments, parsedAttachment{
			Filename: filenameOf(h, params, "message.eml"), MimeType: mediaType, Data: decodeTransfer(body, h),
		})
		return nil
	}
	disposition, dparams := parseContentType(h.Get("Content-Disposition"))
	if h.Get("Content-Disposition") == "" {
		disposition = ""
	}
	isAttachment := disposition == "attachment" || dparams["filename"] != "" && disposition != "inline"
	data := decodeTransfer(body, h)
	switch {
	case !isAttachment && mediaType == "text/plain":
		text := decodeText(data, mediaType, params)
		if p.text != "" && !strings.HasSuffix(p.text, "\n") {
			p.text += "\n"
		}
		p.text += text
	case !isAttachment && mediaType == "text/html":
		p.hasHTML = true
		p.html += decodeText(data, mediaType, params)
	default:
		p.attachments = append(p.attachments, parsedAttachment{
			Filename: filenameOf(h, params, "attachment"), MimeType: mediaType, Data: data,
		})
	}
	return nil
}

func filenameOf(h textproto.MIMEHeader, ctParams map[string]string, fallback string) string {
	_, dparams := parseContentType(h.Get("Content-Disposition"))
	for _, name := range []string{dparams["filename"], ctParams["name"]} {
		if name != "" {
			return decodeHeader(name)
		}
	}
	return fallback
}

func decodeTransfer(body []byte, h textproto.MIMEHeader) []byte {
	switch strings.ToLower(strings.TrimSpace(h.Get("Content-Transfer-Encoding"))) {
	case "base64":
		clean := bytes.Map(func(r rune) rune {
			if r == ' ' || r == '\t' || r == '\r' || r == '\n' {
				return -1
			}
			return r
		}, body)
		out := make([]byte, base64.StdEncoding.DecodedLen(len(clean)))
		n, err := base64.StdEncoding.Decode(out, clean)
		if err != nil {
			// A damaged tail: what decoded before it.
			n, _ = base64.RawStdEncoding.Decode(out, bytes.TrimRight(clean, "="))
		}
		return out[:n]
	case "quoted-printable":
		out, err := io.ReadAll(quotedprintable.NewReader(bytes.NewReader(body)))
		if err != nil && len(out) == 0 {
			return body
		}
		return out
	}
	return body
}

// decodeText is the text in the charset its part declares; undeclared and not UTF-8, it is read as Latin-1
// rather than shown with replacement characters.
func decodeText(data []byte, mediaType string, params map[string]string) string {
	if out, err := gomime.DecodeCharset(data, mediaType, params); err == nil && utf8.Valid(out) {
		return string(out)
	}
	if utf8.Valid(data) {
		return string(data)
	}
	runes := make([]rune, len(data))
	for i, b := range data {
		runes[i] = rune(b)
	}
	return string(runes)
}

func decodeHeader(s string) string {
	if out, err := gomime.DecodeHeader(s); err == nil {
		return out
	}
	return strings.ToValidUTF8(s, "�")
}

var (
	dropElements = regexp.MustCompile(`(?is)<(script|style|head|title)\b[^>]*>.*?</(script|style|head|title)\s*>`)
	comments     = regexp.MustCompile(`(?s)<!--.*?-->`)
	breaks       = regexp.MustCompile(`(?i)<br\b[^>]*>`)
	blockEnds    = regexp.MustCompile(`(?i)</(p|div|li|tr|h[1-6]|blockquote|table)\s*>`)
	tags         = regexp.MustCompile(`<[^>]*>`)
	spaces       = regexp.MustCompile(`[ \t\x{00A0}]+`)
	blankLines   = regexp.MustCompile(`\n{3,}`)
)

// htmlToText is an HTML body as text: no markup is kept, nothing in it runs or loads.
func htmlToText(s string) string {
	s = comments.ReplaceAllString(s, "")
	s = dropElements.ReplaceAllString(s, "")
	s = breaks.ReplaceAllString(s, "\n")
	s = blockEnds.ReplaceAllString(s, "\n")
	s = tags.ReplaceAllString(s, "")
	s = html.UnescapeString(s)
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	for i, l := range lines {
		lines[i] = strings.TrimSpace(spaces.ReplaceAllString(l, " "))
	}
	return strings.TrimSpace(blankLines.ReplaceAllString(strings.Join(lines, "\n"), "\n\n"))
}

var mimeHead = regexp.MustCompile(`^(?:[!-9;-~]+:[^\r\n]*\r?\n(?:[ \t][^\r\n]*\r?\n)*)+\r?\n`)
var contentTypeLine = regexp.MustCompile(`(?im)^content-type:`)

func looksLikeMIME(data []byte) bool {
	head := data[:min(len(data), 4096)]
	return mimeHead.Match(head) && contentTypeLine.Match(head)
}

// Opened is what a decrypted message shows.
type Opened struct {
	// Its text: the text part, else its HTML as text. Never HTML.
	Text string `json:"text"`
	// The protected Subject of the encrypted entity, when it has one.
	Subject     string             `json:"subject,omitempty"`
	Attachments []parsedAttachment `json:"attachments"`
	// The signature: the one of the OpenPGP message, else the one of a multipart/signed inside it.
	Signature Verification `json:"signature"`
	// It holds a signature that covers a part of it only.
	PartlySigned bool `json:"partlySigned"`
	// signed is the multipart/signed of the plaintext (signed, then encrypted).
	signed *Analysis
}

// openPlaintext reads a decrypted message: a PGP/MIME plaintext is a MIME entity, an inline one is text.
func openPlaintext(data []byte) (*Opened, error) {
	if !looksLikeMIME(data) {
		return &Opened{Text: decodeText(data, "text/plain", map[string]string{}), Attachments: []parsedAttachment{}}, nil
	}
	p, err := parseMessage(data)
	if err != nil {
		return nil, err
	}
	text := p.text
	if strings.TrimSpace(text) == "" && p.html != "" {
		text = htmlToText(p.html)
	}
	o := &Opened{Text: text, Subject: p.subject, Attachments: p.attachments}
	if o.Attachments == nil {
		o.Attachments = []parsedAttachment{}
	}
	inner := analyze(data)
	o.PartlySigned = inner != nil && inner.Kind == "partlySigned"
	if inner != nil && inner.Kind == "signed" {
		o.signed = inner
		// The signature part of a multipart/signed is not one of the message's files.
		kept := o.Attachments[:0]
		for _, a := range o.Attachments {
			if a.MimeType != "application/pgp-signature" {
				kept = append(kept, a)
			}
		}
		o.Attachments = kept
	}
	return o, nil
}
