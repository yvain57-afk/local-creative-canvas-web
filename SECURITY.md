# Source publication and credentials

This is a local application: loopback HTTP only, no public account/authentication service. Do not expose the development server to the internet.

Bring your own API key through the local settings UI. On macOS it is stored in Keychain by a native helper, not returned by status endpoints. Environment-variable input is supported for deliberate development use. No real credential is shipped. Clearly named fake keys in tests are synthetic fixtures.

Keep artwork outside the source checkout. Do not commit `.env`, keys, Keychain exports, personal canvas files, logs, generated binaries or delivery archives. The initial public commit is an allowlisted snapshot with no imported private Git history. `npm run audit:source` checks probable credential patterns and tracked runtime paths, printing locations only; `node scripts/audit-source.mjs --history` additionally scans reachable commit trees. These are targeted safeguards, not a complete security audit or a secret-free guarantee.

If a real credential is ever exposed, revoke it at the provider first. Do not include its value in an issue. Use GitHub's private vulnerability reporting channel when available, or report only a redacted description through the maintainer's available contact method. Do not assume project budget alerts alone enforce a hard spend limit.

This release does not claim public-hosting, multi-user, penetration-testing or dependency-vulnerability certification. SDK and API service terms remain applicable.
