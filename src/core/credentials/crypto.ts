/**
 * At-rest encryption for stored provider API keys: AES-256-GCM with a random 12-byte IV per
 * write and AAD bound to the owning session and provider. The master key is 32 bytes stored in a
 * 0600 file by the runtime store; ciphertext, IV and tag are the only key-derived bytes written.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import type { EncryptedProviderKey } from "./types.ts"

export const PROVIDER_KEY_ALGORITHM = "aes-256-gcm"
export const MASTER_KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16

export interface EncryptProviderKeyInput {
  readonly plaintext: string
  readonly masterKey: Buffer
  readonly sessionID: string
  readonly providerID: string
}

export interface DecryptProviderKeyInput extends EncryptedProviderKey {
  readonly masterKey: Buffer
  readonly sessionID: string
  readonly providerID: string
}

/** AAD prevents a ciphertext from being replayed under another session or provider name. */
export function providerKeyAad(sessionID: string, providerID: string): Buffer {
  return Buffer.from(`goal-loop/provider-key/v1\u0000${sessionID}\u0000${providerID}`, "utf8")
}

function assertMasterKey(masterKey: Buffer): void {
  if (!Buffer.isBuffer(masterKey) || masterKey.length !== MASTER_KEY_BYTES) {
    throw new Error(`provider key master key must be ${MASTER_KEY_BYTES} bytes`)
  }
}

export function generateMasterKey(): Buffer {
  return randomBytes(MASTER_KEY_BYTES)
}

export function encryptProviderKey(input: EncryptProviderKeyInput): EncryptedProviderKey {
  assertMasterKey(input.masterKey)
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv(PROVIDER_KEY_ALGORITHM, input.masterKey, iv, { authTagLength: TAG_BYTES })
  cipher.setAAD(providerKeyAad(input.sessionID, input.providerID))
  const ciphertext = Buffer.concat([cipher.update(input.plaintext, "utf8"), cipher.final()])
  return {
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  }
}

export function decryptProviderKey(input: DecryptProviderKeyInput): string {
  assertMasterKey(input.masterKey)
  const iv = Buffer.from(input.iv, "base64")
  const tag = Buffer.from(input.tag, "base64")
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("stored provider key is malformed")
  try {
    const decipher = createDecipheriv(PROVIDER_KEY_ALGORITHM, input.masterKey, iv, { authTagLength: TAG_BYTES })
    decipher.setAAD(providerKeyAad(input.sessionID, input.providerID))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(Buffer.from(input.ciphertext, "base64")), decipher.final()]).toString("utf8")
  } catch {
    // Never surface the underlying crypto message: decryption failure must not distinguish why.
    throw new Error("stored provider key could not be decrypted with the current master key")
  }
}
