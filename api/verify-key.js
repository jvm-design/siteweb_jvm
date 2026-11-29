// Vercel serverless function — POST /api/verify-key
//
// Validates a magickey submitted from the lock modal : first against
// PERMANENT_HASHES (in-memory, for legacy/override keys), then as a signed
// key issued by /api/request-key (signature + expiry, see _signed-key.js).
// Nothing is read from a database.
//
// Returns 200 { ok: true | false } in all valid-input cases. 4xx for malformed
// requests. Never reveals which check matched or why a key was rejected.
//
// Required env var for signed keys :
//   LOCK_SIGNING_SECRET  Same value as for /api/request-key. If absent, only
//                        PERMANENT_HASHES is consulted.

const crypto = require("crypto");
const { verifyKey } = require("./_signed-key");

// Permanent / override hashes — keys that never expire. Add a hash here only
// when you want a permanent backdoor (e.g. your own master key). Most keys
// should be issued dynamically via /api/request-key instead.
const PERMANENT_HASHES = new Set([
  "c6d13af9b9e2f23c32caa8970df3c7daf693c633dafc93440f17f8f36f54e9ec", // legacy
]);

const sha256Hex = (s) =>
  crypto.createHash("sha256").update(s, "utf8").digest("hex");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Méthode non autorisée." });
  }

  const body = req.body || {};
  const input = String(body.key || "").trim();
  if (!input || input.length > 200) {
    return res.status(200).json({ ok: false });
  }

  const hash = sha256Hex(input);

  if (PERMANENT_HASHES.has(hash)) {
    return res.status(200).json({ ok: true });
  }

  if (verifyKey(input)) {
    return res.status(200).json({ ok: true });
  }

  return res.status(200).json({ ok: false });
};
