# Tailscale certificate fixtures

Fixed certificates for `tests/unit/node/wp-tailscale-cert.test.ts`, which tests how `scripts/lib/tailscale-cert.mjs`
picks the HTTPS certificate Vite serves, and how `npm run device:preflight` reports on it.

Run `node --test tests/unit/node/wp-tailscale-cert.test.ts` at the repository root to check [local certificate selection](../../unit/node/wp-tailscale-cert.test.ts). For sign-in issues, check [QR invitation handling](../../mock-qr-sign-in.spec.ts) separately. The example certificates belong only to the test harness.

Every key here was made for these tests and protects nothing. The host names are example names, never a real
machine's. The files end in `.pem` because the repo ignores `*.crt` and `*.key` (`.gitignore`); the test writes them
out as `<host>.crt` and `<host>.key`, the names `tailscale cert` gives them.

| Files | Names | Valid | Serial |
| --- | --- | --- | --- |
| `valid-cert.pem`, `valid-key.pem` | `box.example.ts.net`, `127.0.0.1` | 2026-01-01 to 2099-12-31 | 5CA1 |
| `newer-cert.pem`, `newer-key.pem` | the same | 2026-06-01 to 2096-06-01: issued later, ends sooner | 5CA2 |
| `expired-cert.pem`, `expired-key.pem` | the same | 2026-08-08 to 2026-11-06 | 5CA3 |
| `wrong-host-cert.pem`, `wrong-host-key.pem` | `other-box.example.ts.net` | 2026-01-01 to 2099-12-31 | 5CA4 |
| `other-key.pem` | a key that belongs to none of them | | |

The `127.0.0.1` name lets the test run the preflight and Vite against this machine with no network. Each certificate
file holds the certificate and then the test CA that signed it, a chain like the one `tailscale cert` writes. The CA's
key was not kept: nothing here needs signing again.

Made once, with OpenSSL 4.1, whose `req` and `x509` take `-not_before` and `-not_after`:

```sh
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out ca-key.pem
openssl req -x509 -new -key ca-key.pem -subj "/CN=Companion Scan test fixtures CA (not a real CA)" \
  -not_before 20260101000000Z -not_after 21000101000000Z \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign -out ca-cert.pem
leaf() { # name, common name, subjectAltName, not before, not after, serial
  openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$1-key.pem"
  openssl req -new -key "$1-key.pem" -subj "/CN=$2" -out "$1.csr"
  printf 'subjectAltName=%s\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n' "$3" > "$1.ext"
  openssl x509 -req -in "$1.csr" -CA ca-cert.pem -CAkey ca-key.pem -set_serial "$6" -not_before "$4" -not_after "$5" \
    -extfile "$1.ext" -out "$1-leaf.pem"
  cat "$1-leaf.pem" ca-cert.pem > "$1-cert.pem"
}
leaf valid box.example.ts.net 'DNS:box.example.ts.net,IP:127.0.0.1' 20260101000000Z 20991231000000Z 0x5ca1
leaf newer box.example.ts.net 'DNS:box.example.ts.net,IP:127.0.0.1' 20260601000000Z 20960601000000Z 0x5ca2
leaf expired box.example.ts.net 'DNS:box.example.ts.net,IP:127.0.0.1' 20260808000000Z 20261106000000Z 0x5ca3
leaf wrong-host other-box.example.ts.net 'DNS:other-box.example.ts.net' 20260101000000Z 20991231000000Z 0x5ca4
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out other-key.pem
```
