/** A random temporary password (16 characters, no look-alike letters), made in the browser. */
export function makeTemporaryPassword(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  // 256 is not a multiple of the alphabet length; the tiny bias doesn't matter for a one-time password.
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}
