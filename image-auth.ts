// Per-session HMAC-SHA256 capability tokens for Scratchpad note-image HTTP routes.
// Pi Roam uses bearer auth (no cookies), so <img> elements cannot carry Authorization headers;
// each admitted SessionScratchpad holder receives its session's unforgeable token.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SECRET_FILE = ".image-secret";
const SECRET_BYTES = 32;
const TOKEN_BYTES = 16;

export function loadOrCreateImageSecret(dataDir: string): Buffer {
	const filePath = path.join(dataDir, SECRET_FILE);
	try {
		const existing = fs.readFileSync(filePath);
		if (existing.byteLength >= SECRET_BYTES) {
			return existing.subarray(0, SECRET_BYTES);
		}
	} catch {
		// Create on first run.
	}
	fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
	const fresh = randomBytes(SECRET_BYTES);
	fs.writeFileSync(filePath, fresh, { mode: 0o600 });
	return fresh;
}

export function signSessionImageToken(secret: Buffer, session: string): string {
	return createHmac("sha256", secret).update(session).digest().subarray(0, TOKEN_BYTES).toString("base64url");
}

export function verifySessionImageToken(secret: Buffer, session: string, token: string | null | undefined): boolean {
	if (!token || !session) return false;
	const expected = Buffer.from(signSessionImageToken(secret, session), "utf8");
	const actual = Buffer.from(token, "utf8");
	if (expected.byteLength !== actual.byteLength) return false;
	return timingSafeEqual(expected, actual);
}
