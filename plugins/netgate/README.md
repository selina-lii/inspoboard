# Network gate

The one program that goes online for protocol 2 plugins (docs/PLUGIN-PROTOCOL-2.md section 7.3).

- A protocol 2 plugin has no network: its sandbox blocks it. It asks the app to `fetch`.
- The app checks each request (HTTPS, a host in the plugin's `network.hosts`, no IP addresses, no local names), writes
  it to the request log, and gives it to this gate. Redirects come back to the app, which checks the new address.
- The gate runs in its own sandbox: network, but no files (it cannot read your home folder or your vaults). It gets
  only the request: the address, the method, the headers, and the body.
- The core app has no network code (SPEC P6). Without this gate, plugins cannot go online.
