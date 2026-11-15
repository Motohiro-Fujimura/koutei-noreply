# Third-party notices (apps/web)

This file lists third-party material that is copied or adapted into the source of `apps/web` (not packages installed through the package manager; those are covered by the lockfile and the release's dependency license report).

## QR Code generator library (Project Nayuki)

- Used in: `apps/web/src/lib/qr.ts` (derived work: rewritten in TypeScript, limited to byte mode, error correction L/M and versions 1-20, with a simplified mask selection)
- Original: https://www.nayuki.io/page/qr-code-generator-library
- License: MIT License

```
Copyright (c) Project Nayuki. (MIT License)
https://www.nayuki.io/page/qr-code-generator-library

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:
- The above copyright notice and this permission notice shall be included in
  all copies or substantial portions of the Software.
- The Software is provided "as is", without warranty of any kind, express or
  implied, including but not limited to the warranties of merchantability,
  fitness for a particular purpose and noninfringement. In no event shall the
  authors or copyright holders be liable for any claim, damages or other
  liability, whether in an action of contract, tort or otherwise, arising from,
  out of or in connection with the Software or the use or other dealings in the
  Software.
```

Note: whether to keep this code or replace it with a library whose license is clear is the client's decision (code review RV1-002). Until that decision, this notice and the header in `qr.ts` must ship with the product (include this file in the release's third-party license list).

## Test-only dependency (not shipped)

- `jsqr` (devDependency, used by `src/lib/qr.roundtrip.test.ts` to decode generated QR codes): Apache-2.0 License. It is not part of the production bundle.
