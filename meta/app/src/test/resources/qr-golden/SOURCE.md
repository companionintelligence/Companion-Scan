# Where golden.txt comes from

`golden.txt` is a byte-for-byte copy of companion-unity's
`Packages/com.companionintelligence.core/Tests/Fixtures~/qr-golden/golden.txt` at commit `2b99aa8`. Its `SOURCE.md`
there has the `generate.mjs` run that wrote it: Project Nayuki's QR Code generator (MIT), TypeScript version, as
Companion-Scan vendors it in `src/third-party/qrcodegen/qrcodegen.ts`, byte mode, 18 vectors.

`QrCodeTest` checks the Kotlin port (`app/src/main/java/.../qr/QrCode.kt`) against every module of every vector, and
checks the file's SHA-256 (`59d91771d6b1529ff28d13cd0dd1c0233601b723cc2a081c676899c78e92cdaa`, LF line ends) so a hand
edit fails. To change the vectors, regenerate them in companion-unity, copy the file here again and update the sum in
the test.
