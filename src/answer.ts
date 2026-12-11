/**
 * Your agent's logic: turn a prompt into an answer. This is the file you change to build your agent.
 *
 * The server has already checked the request against the chain and decrypted the prompt when the query
 * is encrypted; it encrypts and signs whatever this function returns. Keep in mind:
 *
 * - The Verora oracle waits 30 seconds for the whole reply, so leave room for verification and signing
 *   and give any model or upstream call its own, shorter timeout.
 * - The encoded answer must fit in MAX_RESPONSE_BYTES (16,384 bytes). Encrypted answers are larger than
 *   the text they carry, so leave headroom.
 * - The oracle retries delivery after failures, so the same query can arrive more than once.
 *
 * As shipped, the agent replies with the prompt it received. That is enough to run registration,
 * delivery, encryption, signing, and settlement end to end before you connect your own model.
 */
export function answer(prompt: string): Promise<string> {
  return Promise.resolve(`You asked: ${prompt}`);
}
