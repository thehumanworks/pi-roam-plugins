# Persistent reasoning

## [0.3.0]

- Added a per-session Persistent switch to Pi Roam for OpenAI GPT-6.3 Astra with ChatGPT sign-in.
- Added the same Codex-style request, local clock and interruptible waits to the CLI's existing `/persistent` and `--persistent` controls. This route never calls a separate classifier.
- Separated the host integrations and the three strategies. The CLI now shows the login or approximation in status, and reading status never pins a route.
- Roam reads the active deadline directly from the live run. Upgrading preserves the existing selection and cutoff, even if a worker closed before reporting the previous turn's end.
- Kept the CLI's API-key and portable routes separate. Once the signed-in route is active, disable it before switching providers.
