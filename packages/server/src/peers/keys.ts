// A server's key pair, Ed25519, and what is made from it: the fingerprint
// people compare when a server joins, and the signatures on the requests a
// server sends before it holds a link token (join, and asking for a token).

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify, type KeyObject } from "node:crypto";
import { canonicalJson } from "../directory/merge.js";

export interface KeyPair {
  /** PKCS #8, PEM: kept in the server database's secrets, never sent anywhere. */
  readonly privateKey: string;
  /** SPKI, base64url of the DER: in the server's record in the directory. */
  readonly publicKey: string;
}

/** A new Ed25519 key pair. */
export function newKeyPair(): KeyPair {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  return {
    privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
    publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
  };
}

/** The public key of a private key, as newKeyPair gives it. */
export function publicKeyOf(privateKey: string): string {
  return createPublicKey(createPrivateKey(privateKey)).export({ format: "der", type: "spki" }).toString("base64url");
}

/** An Ed25519 public key as stored, or undefined if it isn't one. */
export function readPublicKey(publicKey: string): KeyObject | undefined {
  try {
    const key = createPublicKey({ key: Buffer.from(publicKey, "base64url"), format: "der", type: "spki" });
    return key.asymmetricKeyType === "ed25519" ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The fingerprint people compare: the first 128 bits of the SHA-256 of the
 * public key's DER, as 8 groups of 4 hex digits, upper case.
 */
export function fingerprint(publicKey: string): string {
  const hex = createHash("sha256").update(Buffer.from(publicKey, "base64url")).digest("hex").slice(0, 32).toUpperCase();
  return hex.match(/.{4}/g)?.join(" ") ?? hex;
}

/** The signature of a payload: Ed25519 over its canonical JSON, base64url. */
export function signPayload(privateKey: string, payload: unknown): string {
  return sign(null, Buffer.from(canonicalJson(payload), "utf8"), createPrivateKey(privateKey)).toString("base64url");
}

/** Whether signature is the signature of payload by publicKey. */
export function verifyPayload(publicKey: string, payload: unknown, signature: string): boolean {
  const key = readPublicKey(publicKey);
  if (key === undefined) return false;
  try {
    return verify(null, Buffer.from(canonicalJson(payload), "utf8"), key, Buffer.from(signature, "base64url"));
  } catch {
    return false;
  }
}
