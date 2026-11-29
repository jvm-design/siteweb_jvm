// Signed magickeys — shared by /api/request-key and /api/verify-key.
// (The leading underscore keeps Vercel from exposing this file as a route.)
//
// A key carries its own expiry date and a signature only this server can
// produce, so nothing has to be stored: no database, nothing that can be
// archived or go down.
//
//   key     = <payload>.<signature>            (37 URL-safe characters)
//   payload = base64url( expiry in seconds, 4 bytes | 6 random bytes )
//   signature = first 16 bytes of HMAC-SHA256(LOCK_SIGNING_SECRET, payload)
//
// Required env var :
//   LOCK_SIGNING_SECRET   Random string, at least 32 characters. Changing it
//                         invalidates every key issued so far (that is the
//                         only way to revoke signed keys before they expire).

const crypto = require("crypto");

const MIN_SECRET_LENGTH = 32;
const KEY_RE = /^([A-Za-z0-9_-]{14})\.([A-Za-z0-9_-]{22})$/;

function signingSecret() {
  const s = (process.env.LOCK_SIGNING_SECRET || "").trim();
  return s.length >= MIN_SECRET_LENGTH ? s : null;
}

function sign(payload, secret) {
  return crypto
    .createHmac("sha256", secret)
    .update(`magickey.v1.${payload}`)
    .digest()
    .subarray(0, 16)
    .toString("base64url");
}

// Returns a fresh key valid for ttlSeconds. Throws if the secret is missing.
function issueKey(ttlSeconds, now = Date.now()) {
  const secret = signingSecret();
  if (!secret) throw new Error("LOCK_SIGNING_SECRET is not set (or shorter than 32 characters)");
  const buf = Buffer.alloc(10);
  buf.writeUInt32BE(Math.floor(now / 1000) + ttlSeconds, 0);
  crypto.randomBytes(6).copy(buf, 4);
  const payload = buf.toString("base64url");
  return `${payload}.${sign(payload, secret)}`;
}

// True only for a key signed with the current secret and not yet expired.
function verifyKey(key, now = Date.now()) {
  const secret = signingSecret();
  if (!secret) return false;
  const m = KEY_RE.exec(String(key));
  if (!m) return false;
  const expected = Buffer.from(sign(m[1], secret));
  const given = Buffer.from(m[2]);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return false;
  const expiry = Buffer.from(m[1], "base64url").readUInt32BE(0);
  return expiry * 1000 > now;
}

module.exports = { issueKey, verifyKey, signingSecret };
