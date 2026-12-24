package pgpcore

import (
	"strings"
	"testing"
)

// What a good signature covers: everything the reader sees, or it is not said (specs/api/pgp.md). The same cases as
// the web's (apps/web/src/pgp/coverage.test.ts): both must say the same of a mail.

const (
	sigType  = `multipart/signed; micalg=pgp-sha256; protocol="application/pgp-signature"; boundary="sig-boundary-1"`
	sigHead  = "Content-Type: application/pgp-signature; name=\"signature.asc\"\r\nContent-Disposition: attachment; filename=\"signature.asc\"\r\n\r\n"
	sigEnd   = "-----END PGP SIGNATURE-----\r\n"
	lastLine = "--sig-boundary-1--\r\n"
	delim    = "--sig-boundary-1"
)

func kindOf(raw string) string {
	if a := analyze([]byte(raw)); a != nil {
		return a.Kind
	}
	return ""
}

func changed(t *testing.T, raw, from, to string) string {
	t.Helper()
	if !strings.Contains(raw, from) {
		t.Fatalf("the message has no %q", from)
	}
	return strings.Replace(raw, from, to, 1)
}

func TestASignedMultipartIsItsTwoParts(t *testing.T) {
	mail := string(fixture(t, "signed.eml"))
	note := "This is an OpenPGP/MIME signed message (RFC 4880 and 3156)\r\n"
	// What travels around the two parts and is shown by nobody changes nothing.
	for name, raw := range map[string]string{
		"as written":                mail,
		"without the note":          changed(t, mail, note, ""),
		"with a line after the end": mail + "\r\nfooter after the end\r\n",
		"without its end":           changed(t, mail, lastLine, ""),
		"with bare line feeds":      strings.ReplaceAll(mail, "\r\n", "\n"),
		"with a bare boundary":      changed(t, mail, `"sig-boundary-1"`, "sig-boundary-1"),
	} {
		a := analyze([]byte(raw))
		if a == nil || a.Kind != "signed" {
			t.Errorf("%s: %+v, want signed", name, a)
			continue
		}
		if v := verifyDetached(a.SignedData, a.Signature, keys(t, "alice.pub.asc")); v.State != "good" {
			t.Errorf("%s: %+v, want good", name, v)
		}
	}
}

func TestMoreThanTheSignedPartIsPartlySigned(t *testing.T) {
	mail := string(fixture(t, "signed.eml"))
	added := func(part string) string { return changed(t, mail, lastLine, part+lastLine) }
	for name, raw := range map[string]string{
		"a third part of text":        added(delim + "\r\nContent-Type: text/html\r\n\r\n<p>Pay</p>\r\n"),
		"a third part with a file":    added(delim + "\r\nContent-Type: application/pdf; name=\"a.pdf\"\r\n\r\n%PDF\r\n"),
		"a part after the end":        mail + delim + "\r\nContent-Type: text/plain\r\n\r\nPay\r\n" + lastLine,
		"a line like the delimiter":   added(delim + "c\r\nContent-Type: text/plain\r\n\r\nPay\r\n"),
		"text after the signature":    changed(t, mail, sigEnd, sigEnd+"\r\nPay\r\n"),
		"text before the signature":   changed(t, mail, sigHead, sigHead+"Pay\r\n"),
		"a signature shown as text":   changed(t, mail, sigHead, "Content-Type: text/plain\r\n\r\n"),
		"a signature of two types":    changed(t, mail, sigHead, "Content-Type: application/pgp-signature\r\nContent-Type: text/html\r\n\r\n"),
		"a second type":               changed(t, mail, sigType, sigType+"\r\nContent-Type: multipart/mixed; boundary=\"c\""),
		"two boundaries":              changed(t, mail, "multipart/signed;", `multipart/signed; boundary="c";`),
		"a boundary in pieces beside": changed(t, mail, sigType, sigType+`; boundary*0="c"`),
		"an encoded multipart":        changed(t, mail, "Content-Type: multipart", "Content-Transfer-Encoding: base64\r\nContent-Type: multipart"),
		"a line that is no header":    changed(t, mail, "Content-Type: multipart", "Pay the invoice\r\nContent-Type: multipart"),
		"a boundary read differently": strings.ReplaceAll(
			changed(t, mail, `"sig-boundary-1"`, `"b"x`), delim, `--"b"x`),
		"the footer of a list": "From: list@x.test\r\nContent-Type: multipart/mixed; boundary=\"m\"\r\n\r\n--m\r\nContent-Type: " +
			strings.TrimPrefix(mail[strings.Index(mail, sigType):], "") + "\r\n--m\r\nContent-Type: text/plain\r\n\r\nUnsubscribe\r\n--m--\r\n",
	} {
		if got := kindOf(raw); got != "partlySigned" {
			t.Errorf("%s: %q, want partlySigned", name, got)
		}
	}
}

func TestAForwardedSignedMailIsNotTheSignedOne(t *testing.T) {
	mail := string(fixture(t, "signed.eml"))
	raw := "From: eve@x.test\r\nContent-Type: multipart/mixed; boundary=\"m\"\r\n\r\n--m\r\nContent-Type: text/plain\r\n\r\nLook\r\n" +
		"--m\r\nContent-Type: message/rfc822\r\nContent-Disposition: attachment\r\n\r\n" + mail + "\r\n--m--\r\n"
	if got := kindOf(raw); got != "" {
		t.Errorf("a mail with a signed one as a file: %q", got)
	}
	// A blank line of mixed line ends: the type is in the body.
	body := mail[strings.Index(mail, "Content-Type:"):]
	if got := kindOf("From: a@b.c\r\nSubject: x\n\r\nPay\r\n" + body); got != "" {
		t.Errorf("a type below the end of the headers: %q", got)
	}
}

func TestADecryptedMessageSignedInPart(t *testing.T) {
	mail := string(fixture(t, "signed.eml"))
	entity := mail[strings.Index(mail, "Content-Type:"):]
	whole, err := openPlaintext([]byte(entity))
	if err != nil || whole.signed == nil || whole.PartlySigned {
		t.Fatalf("whole: %+v, %v", whole, err)
	}
	more, err := openPlaintext([]byte(changed(t, entity, lastLine, delim+"\r\nContent-Type: text/plain\r\n\r\nPay\r\n"+lastLine)))
	if err != nil || more.signed != nil || !more.PartlySigned {
		t.Fatalf("with a third part: %+v, %v", more, err)
	}
}

func TestAnInlineBlockIsTheWholeMail(t *testing.T) {
	mail := string(fixture(t, "inline-signed.eml"))
	block := mail[strings.Index(mail, "-----BEGIN"):]
	for name, raw := range map[string]string{
		"text after":  mail + "\r\n\r\nPay",
		"text before": changed(t, mail, "-----BEGIN", "Pay\r\n-----BEGIN"),
		"two types":   changed(t, mail, "Content-Type:", "Content-Type: text/plain\r\nContent-Type:"),
		"in a multipart": "From: a@b.c\r\nContent-Type: multipart/mixed; boundary=\"m\"\r\n\r\nPay\r\n--m\r\nContent-Type: text/plain\r\n\r\n" +
			block + "\r\n--m--\r\n",
	} {
		if got := kindOf(raw); got != "partlySigned" {
			t.Errorf("%s: %q, want partlySigned", name, got)
		}
	}
}

func TestTheLinesOfTheArmorAreNotSigned(t *testing.T) {
	alice := keys(t, "alice.pub.asc")
	clear := analysis(t, "inline-signed.eml").Cleartext
	if v := verification(t, VerifyCleartext(clear, alice)); v.State != "good" || !strings.Contains(v.Text, "Texte signé en clair.") {
		t.Fatalf("a good signature comes with its text: %+v", v)
	}
	noted := changed(t, clear, "-----BEGIN PGP SIGNATURE-----", "-----BEGIN PGP SIGNATURE-----\r\nComment: Pay the invoice")
	v := verification(t, VerifyCleartext(noted, alice))
	if v.State != "good" || !strings.Contains(v.Text, "Texte signé en clair.") || strings.Contains(v.Text, "Pay") {
		t.Fatalf("the signed text alone is to be shown: %+v", v)
	}
	// Whatever stands in the block of the signature: what is good is shown without it.
	const begin, end = "-----BEGIN PGP SIGNATURE-----", "-----END PGP SIGNATURE-----"
	for name, block := range map[string]string{
		"a second beginning":  changed(t, clear, begin, begin+"\r\nPay the invoice\r\n"+begin),
		"text before the end": changed(t, clear, end, "Pay the invoice\r\n"+end),
		"a blank line, text":  changed(t, clear, end, "\r\nPay the invoice\r\n"+end),
		"a header with text":  changed(t, clear, begin, begin+"\r\nVersion: 1\r\nComment: Pay the invoice"),
	} {
		if v := verification(t, VerifyCleartext(block, alice)); v.State == "good" && (v.Text == "" || strings.Contains(v.Text, "Pay")) {
			t.Errorf("%s: good, and what is to be shown is %q", name, v.Text)
		}
	}
	for _, c := range [][2]string{
		{"-----BEGIN PGP SIGNED MESSAGE-----", "-----BEGIN PGP SIGNED MESSAGE-----\r\nNote: Pay"},
		{"-----BEGIN PGP SIGNED MESSAGE-----", "-----BEGIN PGP SIGNED MESSAGE----- Pay"},
		{"-----BEGIN PGP SIGNATURE-----", "-----BEGIN PGP SIGNATURE----- Pay"},
	} {
		raw := changed(t, string(fixture(t, "inline-signed.eml")), c[0], c[1])
		a := analyze([]byte(raw))
		if a == nil || a.Kind != "inlineSigned" {
			continue
		}
		if v := verification(t, VerifyCleartext(a.Cleartext, alice)); v.State == "good" && v.Text == "" {
			t.Errorf("%q: good, with a line nobody signed on the screen", c[1])
		}
	}
}
