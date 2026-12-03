/**
 * The rules for a new password, shared by My Profile (change your own), the
 * Users page (add a login, reset a password) and the browser forms. Same rule
 * as azure/set-password.mjs. No server imports, so client components can use it.
 */
export const MIN_PASSWORD_LENGTH = 12;
// bcrypt only uses the first 72 bytes; a longer password would silently match its first 72.
export const MAX_PASSWORD_BYTES = 72;

/** What is wrong with a new password, or null when it is fine. */
export function newPasswordProblem(password: unknown): string | null {
  if (typeof password !== "string" || password.length < MIN_PASSWORD_LENGTH) {
    return `The password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (new TextEncoder().encode(password).length > MAX_PASSWORD_BYTES) {
    return "The password is too long (at most 72 characters).";
  }
  return null;
}
