package pgpcore

import (
	"crypto/pbkdf2"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/ProtonMail/gopenpgp/v3/armor"
	"github.com/ProtonMail/gopenpgp/v3/constants"
	"github.com/ProtonMail/gopenpgp/v3/crypto"
)

// Error messages are codes the app maps to its own words.
const (
	ErrInvalidKey     = "invalidKey"
	ErrNotLocked      = "unprotectedKey"
	ErrWrongPass      = "wrongPassphrase"
	ErrInvalidMessage = "invalidMessage"
	ErrDecryptFailed  = "decryptFailed"
)

// A decrypted message larger than this is refused: a few kilobytes of compressed data could otherwise fill the
// phone's memory.
const maxDecompressed = 256 << 20

// WildcardKeyID marks a hidden recipient in a message's key IDs.
const WildcardKeyID = "0000000000000000"

func pgp() *crypto.PGPHandle { return crypto.PGP() }

// Verification is what a signature says: State is "none", "good", "bad" or "unknownKey" (no key the user has
// made it). Fingerprint is the signer's primary key, when the user has it.
type Verification struct {
	State       string `json:"state"`
	KeyID       string `json:"keyId,omitempty"`
	Fingerprint string `json:"fingerprint,omitempty"`
	// What the signature covers, when the block it is in shows more than that (VerifyCleartext): shown in its place.
	Text string `json:"text,omitempty"`
}

// keyRing reads the armored public keys (a JSON array of strings); a damaged key verifies nothing. Nil when none
// reads.
func keyRing(keysJSON []byte) *crypto.KeyRing {
	var list []string
	if len(keysJSON) > 0 {
		_ = json.Unmarshal(keysJSON, &list)
	}
	var ring *crypto.KeyRing
	for _, armored := range list {
		key, err := crypto.NewKeyFromArmored(armored)
		if err != nil {
			continue
		}
		if ring == nil {
			if ring, err = crypto.NewKeyRing(key); err != nil {
				ring = nil
			}
			continue
		}
		_ = ring.AddKey(key)
	}
	return ring
}

func verificationOf(vr *crypto.VerifyResult) Verification {
	if vr == nil || len(vr.Signatures) == 0 {
		return Verification{State: "none"}
	}
	v := Verification{KeyID: strings.ToLower(vr.SignedByKeyIdHex())}
	if signer := vr.SignedByKey(); signer != nil {
		v.Fingerprint = strings.ToLower(signer.GetFingerprint())
	}
	sigErr := vr.SignatureErrorExplicit()
	switch {
	case sigErr == nil:
		v.State = "good"
	case sigErr.Status == constants.SIGNATURE_NOT_SIGNED:
		return Verification{State: "none"}
	case sigErr.Status == constants.SIGNATURE_NO_VERIFIER:
		v.State = "unknownKey"
		v.Fingerprint = ""
	default:
		v.State = "bad"
	}
	return v
}

func marshal(v any) []byte {
	data, _ := json.Marshal(v)
	return data
}

func signatureKeyID(armoredSignature string) string {
	bin, err := armor.Unarmor(armoredSignature)
	if err != nil {
		return ""
	}
	ids, ok := crypto.SignatureHexKeyIDs(bin)
	if !ok || len(ids) == 0 {
		return ""
	}
	return strings.ToLower(ids[0])
}

// VerifyDetached checks an armored detached signature over data (the signed part of a multipart/signed) with the
// sender's public keys (keysJSON: a JSON array of armored keys). Answers a JSON Verification; it never fails, a
// signature that does not read is bad.
func VerifyDetached(data []byte, armoredSignature string, keysJSON []byte) []byte {
	return marshal(verifyDetached(data, armoredSignature, keysJSON))
}

func verifyDetached(data []byte, armoredSignature string, keysJSON []byte) Verification {
	if _, err := armor.Unarmor(armoredSignature); err != nil {
		return Verification{State: "bad"}
	}
	ring := keyRing(keysJSON)
	if ring == nil {
		return Verification{State: "unknownKey", KeyID: signatureKeyID(armoredSignature)}
	}
	verifier, err := pgp().Verify().VerificationKeys(ring).New()
	if err != nil {
		return Verification{State: "bad"}
	}
	result, err := verifier.VerifyDetached(data, []byte(armoredSignature), crypto.Armor)
	if err != nil {
		return Verification{State: "bad"}
	}
	return verificationOf(result)
}

// VerifyCleartext checks an inline cleartext-signed block (`-----BEGIN PGP SIGNED MESSAGE-----`) with the
// sender's keys. Answers a JSON Verification.
func VerifyCleartext(cleartext string, keysJSON []byte) []byte {
	ring := keyRing(keysJSON)
	if ring == nil {
		return marshal(Verification{State: "unknownKey"})
	}
	verifier, err := pgp().Verify().VerificationKeys(ring).New()
	if err != nil {
		return marshal(Verification{State: "bad"})
	}
	result, err := verifier.VerifyCleartext([]byte(cleartext))
	if err != nil {
		return marshal(Verification{State: "bad"})
	}
	v := verificationOf(&result.VerifyResult)
	if v.State == "good" && hasArmorHeaders(cleartext) {
		v.Text = string(result.Cleartext())
	}
	return marshal(v)
}

// EncryptionKeyIDs is the key IDs an armored message is encrypted to, lower-case hex, as a JSON array;
// WildcardKeyID marks a hidden recipient.
func EncryptionKeyIDs(armoredMessage string) ([]byte, error) {
	msg, err := crypto.NewPGPMessageFromArmored(armoredMessage)
	if err != nil {
		return nil, errors.New(ErrInvalidMessage)
	}
	ids, _ := msg.HexEncryptionKeyIDs()
	out := make([]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, strings.ToLower(id))
	}
	return marshal(out), nil
}

// KeyMatches says whether the message's key IDs (a JSON array, as EncryptionKeyIDs gives) name the armored key or
// one of its subkeys. A hidden recipient names no key.
func KeyMatches(armoredKey string, idsJSON []byte) bool {
	key, err := crypto.NewKeyFromArmored(armoredKey)
	if err != nil {
		return false
	}
	var ids []string
	if json.Unmarshal(idsJSON, &ids) != nil {
		return false
	}
	own := map[string]bool{}
	own[strings.ToLower(key.GetEntity().PrimaryKey.KeyIdString())] = true
	for _, sub := range key.GetEntity().Subkeys {
		own[strings.ToLower(sub.PublicKey.KeyIdString())] = true
	}
	for _, id := range ids {
		if id != WildcardKeyID && own[strings.ToLower(id)] {
			return true
		}
	}
	return false
}

// KeyInfo is what a key says about itself, for the key list and an import's preview.
type KeyInfo struct {
	Fingerprint string   `json:"fingerprint"`
	UserIDs     []string `json:"userIds"`
	Emails      []string `json:"emails"`
	Created     int64    `json:"created"`
	CanEncrypt  bool     `json:"canEncrypt"`
	Expired     bool     `json:"expired"`
	Revoked     bool     `json:"revoked"`
	IsPrivate   bool     `json:"isPrivate"`
}

// InspectKeys reads every key of an armored text (one or several, public or private) and answers a JSON array of
// KeyInfo. Fails with invalidKey when nothing reads.
func InspectKeys(armored string) ([]byte, error) {
	var infos []KeyInfo
	for _, block := range splitArmoredKeys(armored) {
		key, err := crypto.NewKeyFromArmored(block)
		if err != nil {
			continue
		}
		now := time.Now().Unix()
		info := KeyInfo{
			Fingerprint: strings.ToLower(key.GetFingerprint()),
			Created:     key.GetEntity().PrimaryKey.CreationTime.Unix(),
			CanEncrypt:  key.CanEncrypt(now),
			Expired:     key.IsExpired(now),
			Revoked:     key.IsRevoked(now),
			IsPrivate:   key.IsPrivate(),
			UserIDs:     []string{},
			Emails:      []string{},
		}
		seen := map[string]bool{}
		for _, ident := range key.GetEntity().Identities {
			info.UserIDs = append(info.UserIDs, ident.Name)
			if email := strings.ToLower(ident.UserId.Email); email != "" && !seen[email] {
				seen[email] = true
				info.Emails = append(info.Emails, email)
			}
		}
		infos = append(infos, info)
	}
	if len(infos) == 0 {
		return nil, errors.New(ErrInvalidKey)
	}
	return marshal(infos), nil
}

func splitArmoredKeys(text string) []string {
	var out []string
	rest := text
	for {
		start := strings.Index(rest, "-----BEGIN PGP ")
		if start < 0 {
			return out
		}
		endMarker := strings.Index(rest[start:], "-----END PGP ")
		if endMarker < 0 {
			return out
		}
		tail := rest[start+endMarker:]
		lineEnd := strings.Index(tail, "\n")
		if lineEnd < 0 {
			lineEnd = len(tail)
		}
		end := start + endMarker + lineEnd
		out = append(out, rest[start:end])
		rest = rest[end:]
	}
}

// UnlockedKey is one of the user's private keys opened with its passphrase. It lives in the app's memory and
// nowhere else: Swift holds a reference, never the key material, and Clear wipes it.
type UnlockedKey struct {
	key *crypto.Key
}

// Fingerprint of the primary key, lower-case hex.
func (u *UnlockedKey) Fingerprint() string {
	if u == nil || u.key == nil {
		return ""
	}
	return strings.ToLower(u.key.GetFingerprint())
}

// Clear wipes the private parameters; the key opens nothing after it.
func (u *UnlockedKey) Clear() {
	if u != nil && u.key != nil {
		u.key.ClearPrivateParams()
		u.key = nil
	}
}

// Unlock opens an armored private key (as the server stores it, encrypted) with its passphrase. Fails with
// invalidKey, unprotectedKey (the server never stores one; refused so a damaged row is not used blindly) or
// wrongPassphrase.
func Unlock(armoredPrivate string, passphrase []byte) (*UnlockedKey, error) {
	key, err := crypto.NewKeyFromArmored(armoredPrivate)
	if err != nil || !key.IsPrivate() {
		return nil, errors.New(ErrInvalidKey)
	}
	locked, err := key.IsLocked()
	if err != nil {
		return nil, errors.New(ErrInvalidKey)
	}
	if !locked {
		return nil, errors.New(ErrNotLocked)
	}
	opened, err := key.Unlock(passphrase)
	if err != nil {
		return nil, errors.New(ErrWrongPass)
	}
	return &UnlockedKey{key: opened}, nil
}

// LoginPassphrase is the passphrase of a key protected by the account password (`protection: "login"`), as
// apps/web/src/pgp/secret.ts derives it: PBKDF2-SHA-256 over the password, 1,000,000 iterations, the salt being
// a fixed label then the user's salt (base64, from pgp.kdf); `v1.` and the 32 bytes in base64url.
func LoginPassphrase(password string, saltBase64 string) (string, error) {
	salt, err := base64.StdEncoding.DecodeString(saltBase64)
	if err != nil || len(salt) < 16 {
		return "", errors.New("invalidSalt")
	}
	full := append([]byte("plimail/pgp-key-passphrase/v1:"), salt...)
	derived, err := pbkdf2.Key(sha256.New, password, full, 1_000_000, 32)
	if err != nil {
		return "", err
	}
	return "v1." + base64.RawURLEncoding.EncodeToString(derived), nil
}

// Decrypt opens an armored message with one of the user's unlocked keys, checks its signature with the sender's
// keys (keysJSON, a JSON array of armored public keys) and reads the plaintext. Answers a JSON Opened. A message
// signed then encrypted (the plaintext is a multipart/signed) has that inner signature checked instead. Fails
// with invalidMessage or decryptFailed.
func Decrypt(armoredMessage string, key *UnlockedKey, keysJSON []byte) ([]byte, error) {
	if key == nil || key.key == nil {
		return nil, errors.New(ErrDecryptFailed)
	}
	if _, err := crypto.NewPGPMessageFromArmored(armoredMessage); err != nil {
		return nil, errors.New(ErrInvalidMessage)
	}
	builder := pgp().Decryption().DecryptionKey(key.key).MaxDecompressedMessageSize(maxDecompressed)
	ring := keyRing(keysJSON)
	if ring != nil {
		builder = builder.VerificationKeys(ring)
	}
	decrypter, err := builder.New()
	if err != nil {
		return nil, errors.New(ErrDecryptFailed)
	}
	result, err := decrypter.Decrypt([]byte(armoredMessage), crypto.Armor)
	if err != nil {
		return nil, errors.New(ErrDecryptFailed)
	}
	opened, err := openPlaintext(result.Bytes())
	if err != nil {
		return nil, errors.New(ErrInvalidMessage)
	}
	opened.Signature = verificationOf(&result.VerifyResult)
	if ring == nil && opened.Signature.State != "none" {
		opened.Signature = Verification{State: "unknownKey", KeyID: opened.Signature.KeyID}
	}
	if opened.Signature.State == "none" && opened.signed != nil {
		opened.Signature = verifyDetached(opened.signed.SignedData, opened.signed.Signature, keysJSON)
	}
	return marshal(opened), nil
}
