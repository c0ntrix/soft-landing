# Release procedure

1. Match the root package version with `skills/soft-landing/app/package.json`,
   both `plugin.json` files under `skills/` and
   `packaging/soft-landing/.codex-plugin/plugin.json`. Update the changelog,
   release notes and [test report](TEST-REPORT.md). Link to the releases
   list while the new downloads are pending.
2. Run the [offline suite and native installer checks](../CONTRIBUTING.md).
   Test a manual upgrade with a disposable profile. Check the README and
   installation links in the checkout and extracted ZIP.
3. Push the release commit to `main`. Wait for Windows x64, Apple silicon
   and Intel Mac jobs to pass on that exact commit.
4. To publish a prerelease, push an annotated `v<version>` tag for the
   tested commit. The [release workflow](https://github.com/c0ntrix/soft-landing/actions/workflows/release.yml)
   repeats the platform checks and attests all five ZIPs. It publishes
   the three desktop packages, skill, source and checksums with the
   contents of `docs/RELEASE-NOTES.md`.
5. Check the published tag and notes. Download the assets, [verify their
   checksums and provenance](PACKAGE-CHECK.md), and try the installed commands.
   Link each verified ZIP and checksum directly from the
   [installation guide](../INSTALLATION.md#1-download-your-zip) on `main`.
   Check the rendered README and release links on GitHub.

Keep live run records and local research out of the release. The source
license is MIT. Each bundled runtime retains its own notices.
[Launch materials](LAUNCH.md) are separate from publishing a tag.
