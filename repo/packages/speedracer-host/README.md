# speedracer-host

The smallest host for the [speedracer app protocol](../../../docs/speedracer-app-protocol.md). It runs one app on
your machine: a dashboard on `http://localhost:8730/`, the app's exact bytes on its own origin
(`http://127.0.0.1:8731/`) with the policy its descriptor allows, and in-memory `store` and `files`. Nothing is
deployed.

```sh
node serve.mjs ../../rapier.html          # open the printed address
node check.mjs ../../rapier.html <chrome> # prove the app conforms in a real browser
```

`host.js` is the whole host side of the protocol: `descriptorOf`, `frameCsp`, `frameAllow`, `memoryStore`,
`memoryFiles` and `mount`. A host on Cloudflare keeps the same four store verbs in a Durable Object and the files in
R2 or Artifacts; the wire does not change.

`check.mjs` needs `playwright-core` (set `PLAYWRIGHT_CORE` to its path when it is not installed beside this
package) and a Chrome executable.

MIT licensed.
