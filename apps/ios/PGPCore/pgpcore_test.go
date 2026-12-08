package pgpcore

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

// The vectors in testdata are made by OpenPGP.js, the web app's library (testdata/generate.mjs): the phone must
// read what the browser writes.

func fixture(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func keys(t *testing.T, names ...string) []byte {
	t.Helper()
	list := []string{}
	for _, n := range names {
		list = append(list, string(fixture(t, n)))
	}
	data, _ := json.Marshal(list)
	return data
}

func analysis(t *testing.T, name string) Analysis {
	t.Helper()
	data, err := Analyze(fixture(t, name))
	if err != nil {
		t.Fatal(err)
	}
	var a Analysis
	if err := json.Unmarshal(data, &a); err != nil {
		t.Fatal(err)
	}
	return a
}

func verification(t *testing.T, data []byte) Verification {
	t.Helper()
	var v Verification
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

func fingerprintOf(t *testing.T, name string) string {
	t.Helper()
	data, err := InspectKeys(string(fixture(t, name)))
	if err != nil {
		t.Fatal(err)
	}
	var infos []KeyInfo
	_ = json.Unmarshal(data, &infos)
	return infos[0].Fingerprint
}

func TestAnalyzeKinds(t *testing.T) {
	cases := map[string]string{
		"signed.eml":                 "signed",
		"signed-tampered.eml":        "signed",
		"partly-signed.eml":          "partlySigned",
		"encrypted-signed.eml":       "encrypted",
		"encrypted-hidden-html.eml":  "encrypted",
		"inline-encrypted.eml":       "inlineEncrypted",
		"inline-signed.eml":          "inlineSigned",
		"inline-quoted.eml":          "partlySigned",
		"plain.eml":                  "",
		"encrypted-inner-signed.eml": "encrypted",
	}
	for name, want := range cases {
		if got := analysis(t, name).Kind; got != want {
			t.Errorf("%s: kind %q, want %q", name, got, want)
		}
	}
}

func TestSignedMessageVerifies(t *testing.T) {
	a := analysis(t, "signed.eml")
	v := verification(t, VerifyDetached(a.SignedData, a.Signature, keys(t, "alice.pub.asc")))
	if v.State != "good" || v.Fingerprint != fingerprintOf(t, "alice.pub.asc") {
		t.Fatalf("got %+v", v)
	}
}

func TestTamperedMessageIsBad(t *testing.T) {
	a := analysis(t, "signed-tampered.eml")
	if v := verification(t, VerifyDetached(a.SignedData, a.Signature, keys(t, "alice.pub.asc"))); v.State != "bad" {
		t.Fatalf("got %+v", v)
	}
}

func TestUnknownSigner(t *testing.T) {
	a := analysis(t, "signed-unknown.eml")
	if v := verification(t, VerifyDetached(a.SignedData, a.Signature, keys(t, "alice.pub.asc"))); v.State != "unknownKey" {
		t.Fatalf("with another key: %+v", v)
	}
	v := verification(t, VerifyDetached(a.SignedData, a.Signature, nil))
	if v.State != "unknownKey" || v.KeyID == "" {
		t.Fatalf("with no key: %+v", v)
	}
}

func TestInlineSigned(t *testing.T) {
	a := analysis(t, "inline-signed.eml")
	if v := verification(t, VerifyCleartext(a.Cleartext, keys(t, "alice.pub.asc"))); v.State != "good" {
		t.Fatalf("got %+v", v)
	}
	tampered := strings.Replace(a.Cleartext, "Deuxième", "Troisième", 1)
	if v := verification(t, VerifyCleartext(tampered, keys(t, "alice.pub.asc"))); v.State != "bad" {
		t.Fatalf("tampered: %+v", v)
	}
}

func unlock(t *testing.T, name, passphrase string) *UnlockedKey {
	t.Helper()
	key, err := Unlock(string(fixture(t, name)), []byte(passphrase))
	if err != nil {
		t.Fatal(err)
	}
	return key
}

func decrypt(t *testing.T, armored string, key *UnlockedKey, keysJSON []byte) Opened {
	t.Helper()
	data, err := Decrypt(armored, key, keysJSON)
	if err != nil {
		t.Fatal(err)
	}
	var o Opened
	if err := json.Unmarshal(data, &o); err != nil {
		t.Fatal(err)
	}
	return o
}

func TestUnlockRefusesAWrongPassphrase(t *testing.T) {
	_, err := Unlock(string(fixture(t, "bob.sec.asc")), []byte("not it"))
	if err == nil || err.Error() != ErrWrongPass {
		t.Fatalf("got %v", err)
	}
	if _, err := Unlock(string(fixture(t, "bob.pub.asc")), []byte("x")); err == nil || err.Error() != ErrInvalidKey {
		t.Fatalf("public key: %v", err)
	}
}

func TestDecryptSignedWithAttachmentAndProtectedSubject(t *testing.T) {
	a := analysis(t, "encrypted-signed.eml")
	key := unlock(t, "bob.sec.asc", "bob passphrase")
	o := decrypt(t, a.Armored, key, keys(t, "alice.pub.asc"))
	if !strings.Contains(o.Text, "Le rendez-vous est confirmé à 14 h.") {
		t.Errorf("text %q", o.Text)
	}
	if o.Subject != "Réunion secrète" {
		t.Errorf("subject %q", o.Subject)
	}
	if len(o.Attachments) != 1 || o.Attachments[0].Filename != "plan.pdf" || o.Attachments[0].MimeType != "application/pdf" ||
		!strings.HasPrefix(string(o.Attachments[0].Data), "%PDF-1.4") {
		t.Errorf("attachments %+v", o.Attachments)
	}
	if o.Signature.State != "good" || o.Signature.Fingerprint != fingerprintOf(t, "alice.pub.asc") {
		t.Errorf("signature %+v", o.Signature)
	}
	// Without the sender's key the signature is unknown, not absent.
	o = decrypt(t, a.Armored, key, nil)
	if o.Signature.State != "unknownKey" {
		t.Errorf("without the sender's key: %+v", o.Signature)
	}
}

func TestDecryptSignedThenEncrypted(t *testing.T) {
	a := analysis(t, "encrypted-inner-signed.eml")
	key := unlock(t, "bob.sec.asc", "bob passphrase")
	o := decrypt(t, a.Armored, key, keys(t, "alice.pub.asc"))
	if o.Signature.State != "good" {
		t.Errorf("signature %+v", o.Signature)
	}
	if !strings.Contains(o.Text, "confirmé") || len(o.Attachments) != 0 {
		t.Errorf("text %q, attachments %+v", o.Text, o.Attachments)
	}
}

func TestDecryptHiddenRecipientHTMLLatin1(t *testing.T) {
	a := analysis(t, "encrypted-hidden-html.eml")
	ids, err := EncryptionKeyIDs(a.Armored)
	if err != nil {
		t.Fatal(err)
	}
	if string(ids) != `["`+WildcardKeyID+`"]` {
		t.Fatalf("ids %s", ids)
	}
	if KeyMatches(string(fixture(t, "bob.pub.asc")), ids) {
		t.Fatal("a hidden recipient names no key")
	}
	key := unlock(t, "bob.sec.asc", "bob passphrase")
	o := decrypt(t, a.Armored, key, nil)
	if o.Text != "Café à 10 h\nSecond & dernier\nparagraphe" {
		t.Errorf("text %q", o.Text)
	}
	if strings.Contains(o.Text, "alert") || strings.Contains(o.Text, "color") {
		t.Errorf("script or style kept: %q", o.Text)
	}
	if o.Signature.State != "none" {
		t.Errorf("signature %+v", o.Signature)
	}
}

func TestKeyIDsNameTheRecipient(t *testing.T) {
	a := analysis(t, "encrypted-signed.eml")
	ids, err := EncryptionKeyIDs(a.Armored)
	if err != nil {
		t.Fatal(err)
	}
	if !KeyMatches(string(fixture(t, "bob.pub.asc")), ids) || KeyMatches(string(fixture(t, "mallory.pub.asc")), ids) {
		t.Fatalf("ids %s", ids)
	}
	other := analysis(t, "encrypted-other.eml")
	key := unlock(t, "bob.sec.asc", "bob passphrase")
	if _, err := Decrypt(other.Armored, key, nil); err == nil || err.Error() != ErrDecryptFailed {
		t.Fatalf("decrypting another's message: %v", err)
	}
}

func TestInlineEncrypted(t *testing.T) {
	a := analysis(t, "inline-encrypted.eml")
	key := unlock(t, "bob.sec.asc", "bob passphrase")
	o := decrypt(t, a.Armored, key, keys(t, "alice.pub.asc"))
	if o.Text != "Message en ligne chiffré.\n" || o.Signature.State != "good" {
		t.Errorf("got %+v", o)
	}
}

func TestClearForgetsTheKey(t *testing.T) {
	a := analysis(t, "encrypted-signed.eml")
	key := unlock(t, "bob.sec.asc", "bob passphrase")
	key.Clear()
	if key.Fingerprint() != "" {
		t.Fatal("fingerprint after Clear")
	}
	if _, err := Decrypt(a.Armored, key, nil); err == nil {
		t.Fatal("a cleared key still decrypts")
	}
}

func TestLoginPassphraseMatchesTheWeb(t *testing.T) {
	var login struct{ Password, Salt, Passphrase string }
	if err := json.Unmarshal(fixture(t, "login.json"), &login); err != nil {
		t.Fatal(err)
	}
	got, err := LoginPassphrase(login.Password, login.Salt)
	if err != nil || got != login.Passphrase {
		t.Fatalf("got %q, %v; want %q", got, err, login.Passphrase)
	}
	if _, err := Unlock(string(fixture(t, "bob-login.sec.asc")), []byte(got)); err != nil {
		t.Fatalf("the derived passphrase does not open the login key: %v", err)
	}
}

func TestInspectKeys(t *testing.T) {
	text := string(fixture(t, "alice.pub.asc")) + "\n" + string(fixture(t, "mallory.pub.asc"))
	data, err := InspectKeys(text)
	if err != nil {
		t.Fatal(err)
	}
	var infos []KeyInfo
	_ = json.Unmarshal(data, &infos)
	if len(infos) != 2 || infos[0].Emails[0] != "alice@example.test" || infos[0].IsPrivate || !infos[0].CanEncrypt ||
		len(infos[0].Fingerprint) != 40 {
		t.Fatalf("got %+v", infos)
	}
	if _, err := InspectKeys("not a key"); err == nil {
		t.Fatal("garbage reads as a key")
	}
}

func TestDeliveryAddresses(t *testing.T) {
	if got := string(DeliveryAddresses(fixture(t, "encrypted-signed.eml"))); got != `["bob@example.test"]` {
		t.Fatalf("got %s", got)
	}
}
