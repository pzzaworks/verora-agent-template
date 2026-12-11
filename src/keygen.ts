/**
 * Generates a fresh X25519 key pair for end-to-end encrypted queries.
 *
 * Put `publicKey` in the agent's metadata when you register it, and `secretKey` in
 * AGENT_ENCRYPTION_SECRET_KEY on the agent server. The secret key is printed once and stored nowhere.
 */
import { generateEncryptionKeyPair, toBase64 } from 'verora-sdk';

const { publicKey, secretKey } = generateEncryptionKeyPair();
console.log(`publicKey=${publicKey}`);
console.log(`secretKey=${toBase64(secretKey)}`);
