#!/usr/bin/env bash
# Prints who issued a Developer ID certificate, and until when it is valid, and warns when Apple's old Developer ID
# authority issued it: certificates from it stop signing on 2027-02-01. New ones come from the G2 authority.
#
#   scripts/native/developer-id-issuer.sh <certificate.pem>
set -euo pipefail

pem="${1:?usage: developer-id-issuer.sh <certificate.pem>}"
issuer="$(openssl x509 -in "$pem" -noout -issuer -nameopt RFC2253)"
issuer="${issuer#issuer=}"
issuer="${issuer# }"
end="$(openssl x509 -in "$pem" -noout -enddate)"

echo "Developer ID certificate issued by: $issuer (valid until ${end#notAfter=})"
case ",$issuer," in
  *",OU=G2,"*) ;;
  *) echo "::warning::This certificate is not from Apple's Developer ID G2 authority (issuer: $issuer). Certificates from the old authority stop signing on 2027-02-01: create a new Developer ID Application certificate and update APPLE_CERTIFICATE." ;;
esac
