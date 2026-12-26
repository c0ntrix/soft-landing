# Working with Soft Landing

For installation requests, follow INSTALL.md. Use INSTALLATION.md for
desktop downloads and troubleshooting. The entire
`skills/soft-landing` directory works with Node.js 22+. Platform ZIPs include
their own runtime. Keep `app/` with the skill in both cases.

For code changes, run `node --test test/*.test.js`. For installer or packaging
changes, build the native release and run `scripts/verify-package.py` on that
platform. Keep real account/model tests separate from offline CI.

Keep public docs and user-facing messages in English. Do not commit live runs,
credentials, downloaded binaries or development research. Do not claim an agent
or platform integration works solely because its manifest validates.
