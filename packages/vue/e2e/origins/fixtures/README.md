# Test-only certificate

`test-only-cert.pem` and `test-only-key.pem` are for the browser tests in
`e2e/origins` alone: a self-signed certificate for app.cromdb.localhost,
db.cromdb.localhost, unlisted.cromdb.localhost, other.localhost and
127.0.0.1, which only resolve to this machine. The key is public on
purpose. Never use either anywhere else.
