# @chayo55/dsh-notify-electron

Optional Electron runtime for the Windows and Linux panel shell used by
[`@chayo55/dsh-notify`](https://www.npmjs.com/package/@chayo55/dsh-notify).

This package declares `"os": ["win32", "linux"]`, so it is skipped on macOS
where dsh-notify uses a native Swift helper instead. It exists as a separate
package so macOS users never download a ~100 MB Chromium runtime.

The main package resolves it through an optional dependency. You do not need to
install it by hand unless your package manager skips optional dependencies.
