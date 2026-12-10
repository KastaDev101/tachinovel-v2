# Third-party notices

TachiNovel v2 is proprietary software (see [LICENSE](LICENSE)). It includes, or is derived from, the
third-party components below. Each keeps its own license; the notices and license texts follow.

This list covers what ships inside the app: the npm packages bundled into `www/` (UI, core and the lazy
core libraries), the Capacitor iOS runtime and plugins, and code vendored into this repository.
Development-only tools (TypeScript, esbuild, Vitest, Playwright) are not distributed and are not listed.
The app shows these notices under More › About › Open Source Licenses.

**Keep it current:** add a section when a dependency starts shipping in the app. Format, so the app can
parse it: `## <Name>`, then a `- License: <SPDX expression>` line, then the notice in a ```text block.

| Component | License | Used for |
|---|---|---|
| LNReader | MIT | Screens and flow are modeled on LNReader. The LNReader plugin type definitions are vendored (vendor/v1/src/shared/lnreader), and the personal flavor runs LNReader-format source plugins. |
| Capacitor (@capacitor/core, @capacitor/ios, capacitor-swift-pm) | MIT | Native app shell: the web view bridge (@capacitor/core) and the iOS runtime (@capacitor/ios, capacitor-swift-pm). |
| Capacitor plugins (@capacitor/app, @capacitor/haptics, @capacitor/keyboard, @capacitor/splash-screen, @capacitor/status-bar) | MIT | App lifecycle and deep links, haptics, keyboard, splash screen and status bar. |
| Apache Cordova | Apache-2.0 | Parts of Capacitor's iOS runtime (CapacitorCordova) and of the Capacitor Keyboard plugin are derived from Apache Cordova. |
| Preact | MIT | UI rendering. |
| Preact Signals (@preact/signals, @preact/signals-core) | MIT | UI state. |
| DOMPurify | Apache-2.0 OR MPL-2.0 | Sanitizes chapter HTML before it is shown. Used under the Apache License 2.0. |
| cheerio | MIT | HTML parsing for sources (core). |
| htmlparser2 | MIT | HTML parsing for sources (core). |
| dom-serializer | MIT | HTML serialization for sources (core). |
| fb55 DOM and CSS libraries (entities, domhandler, domutils, domelementtype, css-select, css-what, nth-check, cheerio-select) | BSD-2-Clause | HTML entities, DOM handling and CSS selectors for sources (core). |
| boolbase | ISC | Dependency of the CSS selector engine (core). |
| Day.js (dayjs) | MIT | Date parsing for LNReader-format plugins (personal flavor). |
| aidoku-rs | MIT | The Aidoku source ABI (imports, exports, result layout, data types) that the Manhwa section's Aidoku host implements; written from this MIT crate only (personal flavor). |
| Kokoro-82M | Apache-2.0 | The on-device voice: model weights and the six bundled voice packs. |
| Kokoro Core ML conversion | Apache-2.0 | Core ML build of Kokoro (FluidInference, derived from laishere/kokoro-coreml) and the English G2P model. |
| misaki | Apache-2.0 | English pronunciation lexicon data for Kokoro. |
| FluidAudio | Apache-2.0 | Runs Kokoro on the Neural Engine/CPU. |
| NeMo text processing | Apache-2.0 | Reading numbers, dates and currency before speech (inside FluidAudio). |
| rustfst | MIT OR Apache-2.0 | Text-normalization grammar runtime (inside FluidAudio). |
| fastcluster | BSD-2-Clause | Linked into FluidAudio (not used by the voices). |
| Pocket TTS | CC-BY-4.0 | The Narrator voice that reads chapters (Kyutai's model, downloaded on demand). |
| Chromium Web Audio (Blink) | BSD-3-Clause | Nephis's "closeness" compressor and the 4x oversampling of her "breath air" are ported from Chromium's DynamicsCompressor, UpSampler and DownSampler. |
| DeepFilterNet | MIT OR Apache-2.0 | Nephis's de-wind cleaner: a fine-tuned DeepFilterNet3 (its model ships in her voice pack) and its signal processing ported from libdf. |
| Apple frameworks and SF Symbols | Apple SDK terms | System APIs used by the app; no notice required |

## LNReader

- License: MIT
- Source: https://github.com/LNReader/lnreader and https://github.com/LNReader/lnreader-plugins
- Used for: Screens and flow are modeled on LNReader. The LNReader plugin type definitions are vendored (vendor/v1/src/shared/lnreader), and the personal flavor runs LNReader-format source plugins.

```text
MIT License

Copyright (c) 2021 Rajarshee Chatterjee

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Capacitor

- License: MIT
- Source: https://github.com/ionic-team/capacitor
- Packages: @capacitor/core, @capacitor/ios, capacitor-swift-pm
- Used for: Native app shell: the web view bridge (@capacitor/core) and the iOS runtime (@capacitor/ios, capacitor-swift-pm).

```text
MIT License

Copyright (c) 2017-present Drifty Co.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Capacitor plugins

- License: MIT
- Source: https://github.com/ionic-team/capacitor-plugins
- Packages: @capacitor/app, @capacitor/haptics, @capacitor/keyboard, @capacitor/splash-screen, @capacitor/status-bar
- Used for: App lifecycle and deep links, haptics, keyboard, splash screen and status bar.

```text
Copyright 2020-present Ionic
https://ionic.io

MIT License

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## Apache Cordova

- License: Apache-2.0
- Source: https://cordova.apache.org
- Used for: Parts of Capacitor's iOS runtime (CapacitorCordova) and of the Capacitor Keyboard plugin are derived from Apache Cordova.

```text
Apache Cordova
Copyright 2012 The Apache Software Foundation

This product includes software developed at The Apache Software Foundation (http://www.apache.org/).

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## Preact

- License: MIT
- Source: https://github.com/preactjs/preact
- Packages: preact
- Used for: UI rendering.

```text
The MIT License (MIT)

Copyright (c) 2015-present Jason Miller

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Preact Signals

- License: MIT
- Source: https://github.com/preactjs/signals
- Packages: @preact/signals, @preact/signals-core
- Used for: UI state.

```text
The MIT License (MIT)

Copyright (c) 2022-present Preact Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## DOMPurify

- License: Apache-2.0 OR MPL-2.0
- Source: https://github.com/cure53/DOMPurify
- Packages: dompurify
- Used for: Sanitizes chapter HTML before it is shown. Used under the Apache License 2.0.

```text
DOMPurify
Copyright (c) Cure53 and other contributors

DOMPurify is free software; you can redistribute it and/or modify it under the terms of either:

a) the Apache License Version 2.0, or
b) the Mozilla Public License Version 2.0

TachiNovel uses it under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## cheerio

- License: MIT
- Source: https://github.com/cheeriojs/cheerio
- Packages: cheerio
- Used for: HTML parsing for sources (core).

```text
MIT License

Copyright (c) 2022 The Cheerio contributors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## htmlparser2

- License: MIT
- Source: https://github.com/fb55/htmlparser2
- Packages: htmlparser2
- Used for: HTML parsing for sources (core).

```text
Copyright 2010, 2011, Chris Winberry <chris@winberry.net>. All rights reserved.
Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to
deal in the Software without restriction, including without limitation the
rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
IN THE SOFTWARE.
```

## dom-serializer

- License: MIT
- Source: https://github.com/cheeriojs/dom-serializer
- Packages: dom-serializer
- Used for: HTML serialization for sources (core).

```text
License

(The MIT License)

Copyright (c) 2014 The cheeriojs contributors

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the 'Software'), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED 'AS IS', WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

## fb55 DOM and CSS libraries

- License: BSD-2-Clause
- Source: https://github.com/fb55
- Packages: entities, domhandler, domutils, domelementtype, css-select, css-what, nth-check, cheerio-select
- Used for: HTML entities, DOM handling and CSS selectors for sources (core).

```text
Copyright (c) Felix Böhm
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS,
EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## boolbase

- License: ISC
- Source: https://github.com/fb55/boolbase
- Packages: boolbase
- Used for: Dependency of the CSS selector engine (core).

```text
ISC License

Copyright (c) Felix Boehm

Permission to use, copy, modify, and/or distribute this software for any purpose with or without fee is hereby granted, provided that the above copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.
```

## Day.js

- License: MIT
- Source: https://github.com/iamkun/dayjs
- Packages: dayjs
- Used for: Date parsing for LNReader-format plugins (personal flavor).

```text
MIT License

Copyright (c) 2018-present, iamkun

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## noble-ciphers

- License: MIT
- Source: https://github.com/paulmillr/noble-ciphers
- Packages: @noble/ciphers
- Used for: AES-CBC for Browse › Galleries media sources (personal flavor).

```text
The MIT License (MIT)

Copyright (c) 2022 Paul Miller (https://paulmillr.com)
Copyright (c) 2016 Thomas Pornin <pornin@bolet.org>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the “Software”), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED “AS IS”, WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
```

## aidoku-rs

- License: MIT
- Source: https://github.com/Aidoku/aidoku-rs
- Used for: The Aidoku source ABI the Manhwa section's Aidoku host implements (src/core/manga/aidoku): import and export names, the result layout, error codes and the postcard field order of its types. Written from this MIT crate only; no code from the Aidoku app (GPL-3.0) or AidokuRunner is used (personal flavor).

```text
The MIT License (MIT)

Copyright (c) 2022-2025 Skittyblock

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Kokoro-82M

- License: Apache-2.0
- Source: https://huggingface.co/hexgrad/Kokoro-82M
- Used for: The on-device voice: model weights and all 28 English voice packs (20 American, 8 British; ids in ios/kokoro-models.lock.json), with the model card's per-voice grades shown in the voice picker. Downloaded at build time by tools/fetch-voices.ts (pinned revision + SHA-256, ios/kokoro-models.lock.json), never committed; the bundle keeps the model's LICENSE file.

```text
Kokoro-82M v1.0
Copyright hexgrad

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## Kokoro Core ML conversion

- License: Apache-2.0
- Source: https://huggingface.co/FluidInference/kokoro-82m-coreml (derived from https://github.com/laishere/kokoro-coreml)
- Used for: The 7-stage Core ML build of Kokoro-82M (fp16 + int8-palettized) and the English G2P (BART) model, bundled in the app.

```text
kokoro-82m-coreml
Copyright FluidInference; derived from laishere/kokoro-coreml, Copyright 2026 laishere,
used with the author's permission.

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## misaki

- License: Apache-2.0
- Source: https://github.com/hexgrad/misaki
- Used for: English pronunciation lexicon data (us_lexicon_cache.json, from misaki's gold/silver dictionaries) used by Kokoro's text-to-phoneme step, bundled in the app.

```text
misaki
Copyright hexgrad

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## FluidAudio

- License: Apache-2.0
- Source: https://github.com/FluidInference/FluidAudio (version 0.17.5, Swift Package Manager)
- Used for: Runs the Kokoro Core ML chain on the Neural Engine/CPU (text normalization, phonemes, synthesis).

```text
FluidAudio
Copyright FluidInference and contributors

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## NeMo text processing

- License: Apache-2.0
- Source: https://github.com/NVIDIA/NeMo-text-processing, Rust port https://github.com/FluidInference/text-processing-rs
- Used for: Reading numbers, dates and currency before speech (FluidAudio's NemoTextProcessing.xcframework).

```text
NeMo text processing grammars: Copyright (c) NVIDIA CORPORATION & AFFILIATES.
text-processing-rs: Copyright FluidInference.

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## rustfst

- License: MIT OR Apache-2.0
- Source: https://github.com/Garvys/rustfst
- Used for: Runs the compiled text-normalization grammars (inside NemoTextProcessing.xcframework). Used under the Apache License 2.0.

```text
rustfst
Copyright (c) Alexandre Caulier and the rustfst contributors.

Licensed under the Apache License, Version 2.0 (full text in "Apache License 2.0" below).
```

## fastcluster

- License: BSD-2-Clause
- Source: https://github.com/fastcluster/fastcluster (vendored in FluidAudio)
- Used for: Linked into FluidAudio (speaker clustering; not used by the app's voices).

```text
Copyright:
  * Until package version 1.1.23: (c) 2011 Daniel Müllner <https://danifold.net>
  * All changes from version 1.1.24 on: (c) Google Inc. <https://www.google.com>
All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided
that the following conditions are met:

  * Redistributions of source code must retain the above copyright notice, this list of conditions and
    the following disclaimer.
  * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and
    the following disclaimer in the documentation and/or other materials provided with the distribution.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED
WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A
PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO,
PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION)
HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING
NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE
POSSIBILITY OF SUCH DAMAGE.
```

## Pocket TTS

- License: CC-BY-4.0
- Source: https://huggingface.co/kyutai/pocket-tts (Core ML build: https://huggingface.co/FluidInference/pocket-tts-coreml)
- Used for: The Narrator voice that reads chapters: Kyutai's Pocket TTS model, downloaded on demand from Settings › Voices › Expressive voices (pinned revision + SHA-256, ios/expressive-models.lock.json), run on the Neural Engine and CPU by FluidAudio. The Narrator voice prompt that ships in the app was made with the model's voice-cloning encoder. Changes: converted to Core ML by FluidInference.

```text
Pocket TTS
Copyright Kyutai (https://kyutai.org)

Licensed under the Creative Commons Attribution 4.0 International License (CC BY 4.0).
To view a copy of this license, visit https://creativecommons.org/licenses/by/4.0/
```

## Chromium Web Audio (Blink)

- License: BSD-3-Clause
- Source: https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/audio/ (dynamics_compressor.cc, up_sampler.cc, down_sampler.cc)
- Used for: Nephis's "closeness" (ios/App/ExpressiveVoice/Sources/ExpressiveCore/NephisCloseness.swift, a port of DynamicsCompressor) and the 4x oversampled shaper of her "breath air" (NephisBreathAir.swift, a port of UpSampler and DownSampler as the WaveShaper uses them). Changes: ported to Swift, mono, metering left out, a fresh compressor starts settled on silence.

```text
dynamics_compressor.cc:

Copyright (C) 2011 Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions
are met:

1.  Redistributions of source code must retain the above copyright
    notice, this list of conditions and the following disclaimer.
2.  Redistributions in binary form must reproduce the above copyright
    notice, this list of conditions and the following disclaimer in the
    documentation and/or other materials provided with the distribution.
3.  Neither the name of Apple Computer, Inc. ("Apple") nor the names of
    its contributors may be used to endorse or promote products derived
    from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY APPLE AND ITS CONTRIBUTORS "AS IS" AND ANY
EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED
WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
DISCLAIMED. IN NO EVENT SHALL APPLE OR ITS CONTRIBUTORS BE LIABLE FOR ANY
DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES
(INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES;
LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND
ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF
THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

up_sampler.cc, down_sampler.cc:

Copyright (C) 2013 Google Inc. All rights reserved.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

    * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
    * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
    * Neither the name of Google Inc. nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```

## DeepFilterNet

- License: MIT OR Apache-2.0
- Source: https://github.com/Rikorose/DeepFilterNet
- Used for: Nephis's de-wind cleaner (ios/App/ExpressiveVoice/Sources/ExpressiveCore/NephisDewind.swift, NephisDewindModel.swift): a DeepFilterNet3 model fine-tuned to remove a faint wind from her voice, converted to Core ML and shipped inside her voice pack (Models/nephis-dewind), and libdf's STFT, ERB and deep-filter processing ported to Swift. Used under the MIT License. Changes: fine-tuned weights, BatchNorm folded, streamed with explicit state, ported to Swift.

```text
The MIT License (MIT)
Copyright (c) 2021 Hendrik Schröter

Permission is hereby granted, free of charge, to any person obtaining a copy of
this software and associated documentation files (the "Software"), to deal in
the Software without restriction, including without limitation the rights to
use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
the Software, and to permit persons to whom the Software is furnished to do so,
subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS
FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER
IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN
CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

<!--
  Note for an App Store build: FluidAudio 0.17.5 also bundles a ~1 MB lexicon for its LuxTTS backend
  (luxtts_en_us_lexicon.tsv.zz) that was harvested from espeak-ng's output (espeak-ng is GPL-3.0). The app never
  uses LuxTTS, and Kokoro's path (misaki lexicon + BART G2P) contains no espeak data, but before a commercial
  release ask upstream to make that resource optional or build FluidAudio without it (docs/voices.md).
-->

## Apache License 2.0

- License: Apache-2.0
- Used for: full text, referenced by the Apache-2.0 components above.

```text
Apache License
                        Version 2.0, January 2004
                     http://www.apache.org/licenses/

TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

1. Definitions.

   "License" shall mean the terms and conditions for use, reproduction,
   and distribution as defined by Sections 1 through 9 of this document.

   "Licensor" shall mean the copyright owner or entity authorized by
   the copyright owner that is granting the License.

   "Legal Entity" shall mean the union of the acting entity and all
   other entities that control, are controlled by, or are under common
   control with that entity. For the purposes of this definition,
   "control" means (i) the power, direct or indirect, to cause the
   direction or management of such entity, whether by contract or
   otherwise, or (ii) ownership of fifty percent (50%) or more of the
   outstanding shares, or (iii) beneficial ownership of such entity.

   "You" (or "Your") shall mean an individual or Legal Entity
   exercising permissions granted by this License.

   "Source" form shall mean the preferred form for making modifications,
   including but not limited to software source code, documentation
   source, and configuration files.

   "Object" form shall mean any form resulting from mechanical
   transformation or translation of a Source form, including but
   not limited to compiled object code, generated documentation,
   and conversions to other media types.

   "Work" shall mean the work of authorship, whether in Source or
   Object form, made available under the License, as indicated by a
   copyright notice that is included in or attached to the work
   (an example is provided in the Appendix below).

   "Derivative Works" shall mean any work, whether in Source or Object
   form, that is based on (or derived from) the Work and for which the
   editorial revisions, annotations, elaborations, or other modifications
   represent, as a whole, an original work of authorship. For the purposes
   of this License, Derivative Works shall not include works that remain
   separable from, or merely link (or bind by name) to the interfaces of,
   the Work and Derivative Works thereof.

   "Contribution" shall mean any work of authorship, including
   the original version of the Work and any modifications or additions
   to that Work or Derivative Works thereof, that is intentionally
   submitted to Licensor for inclusion in the Work by the copyright owner
   or by an individual or Legal Entity authorized to submit on behalf of
   the copyright owner. For the purposes of this definition, "submitted"
   means any form of electronic, verbal, or written communication sent
   to the Licensor or its representatives, including but not limited to
   communication on electronic mailing lists, source code control systems,
   and issue tracking systems that are managed by, or on behalf of, the
   Licensor for the purpose of discussing and improving the Work, but
   excluding communication that is conspicuously marked or otherwise
   designated in writing by the copyright owner as "Not a Contribution."

   "Contributor" shall mean Licensor and any individual or Legal Entity
   on behalf of whom a Contribution has been received by Licensor and
   subsequently incorporated within the Work.

2. Grant of Copyright License. Subject to the terms and conditions of
   this License, each Contributor hereby grants to You a perpetual,
   worldwide, non-exclusive, no-charge, royalty-free, irrevocable
   copyright license to reproduce, prepare Derivative Works of,
   publicly display, publicly perform, sublicense, and distribute the
   Work and such Derivative Works in Source or Object form.

3. Grant of Patent License. Subject to the terms and conditions of
   this License, each Contributor hereby grants to You a perpetual,
   worldwide, non-exclusive, no-charge, royalty-free, irrevocable
   (except as stated in this section) patent license to make, have made,
   use, offer to sell, sell, import, and otherwise transfer the Work,
   where such license applies only to those patent claims licensable
   by such Contributor that are necessarily infringed by their
   Contribution(s) alone or by combination of their Contribution(s)
   with the Work to which such Contribution(s) was submitted. If You
   institute patent litigation against any entity (including a
   cross-claim or counterclaim in a lawsuit) alleging that the Work
   or a Contribution incorporated within the Work constitutes direct
   or contributory patent infringement, then any patent licenses
   granted to You under this License for that Work shall terminate
   as of the date such litigation is filed.

4. Redistribution. You may reproduce and distribute copies of the
   Work or Derivative Works thereof in any medium, with or without
   modifications, and in Source or Object form, provided that You
   meet the following conditions:

   (a) You must give any other recipients of the Work or
       Derivative Works a copy of this License; and

   (b) You must cause any modified files to carry prominent notices
       stating that You changed the files; and

   (c) You must retain, in the Source form of any Derivative Works
       that You distribute, all copyright, patent, trademark, and
       attribution notices from the Source form of the Work,
       excluding those notices that do not pertain to any part of
       the Derivative Works; and

   (d) If the Work includes a "NOTICE" text file as part of its
       distribution, then any Derivative Works that You distribute must
       include a readable copy of the attribution notices contained
       within such NOTICE file, excluding those notices that do not
       pertain to any part of the Derivative Works, in at least one
       of the following places: within a NOTICE text file distributed
       as part of the Derivative Works; within the Source form or
       documentation, if provided along with the Derivative Works; or,
       within a display generated by the Derivative Works, if and
       wherever such third-party notices normally appear. The contents
       of the NOTICE file are for informational purposes only and
       do not modify the License. You may add Your own attribution
       notices within Derivative Works that You distribute, alongside
       or as an addendum to the NOTICE text from the Work, provided
       that such additional attribution notices cannot be construed
       as modifying the License.

   You may add Your own copyright statement to Your modifications and
   may provide additional or different license terms and conditions
   for use, reproduction, or distribution of Your modifications, or
   for any such Derivative Works as a whole, provided Your use,
   reproduction, and distribution of the Work otherwise complies with
   the conditions stated in this License.

5. Submission of Contributions. Unless You explicitly state otherwise,
   any Contribution intentionally submitted for inclusion in the Work
   by You to the Licensor shall be under the terms and conditions of
   this License, without any additional terms or conditions.
   Notwithstanding the above, nothing herein shall supersede or modify
   the terms of any separate license agreement you may have executed
   with Licensor regarding such Contributions.

6. Trademarks. This License does not grant permission to use the trade
   names, trademarks, service marks, or product names of the Licensor,
   except as required for reasonable and customary use in describing the
   origin of the Work and reproducing the content of the NOTICE file.

7. Disclaimer of Warranty. Unless required by applicable law or
   agreed to in writing, Licensor provides the Work (and each
   Contributor provides its Contributions) on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
   implied, including, without limitation, any warranties or conditions
   of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
   PARTICULAR PURPOSE. You are solely responsible for determining the
   appropriateness of using or redistributing the Work and assume any
   risks associated with Your exercise of permissions under this License.

8. Limitation of Liability. In no event and under no legal theory,
   whether in tort (including negligence), contract, or otherwise,
   unless required by applicable law (such as deliberate and grossly
   negligent acts) or agreed to in writing, shall any Contributor be
   liable to You for damages, including any direct, indirect, special,
   incidental, or consequential damages of any character arising as a
   result of this License or out of the use or inability to use the
   Work (including but not limited to damages for loss of goodwill,
   work stoppage, computer failure or malfunction, or any and all
   other commercial damages or losses), even if such Contributor
   has been advised of the possibility of such damages.

9. Accepting Warranty or Additional Liability. While redistributing
   the Work or Derivative Works thereof, You may choose to offer,
   and charge a fee for, acceptance of support, warranty, indemnity,
   or other liability obligations and/or rights consistent with this
   License. However, in accepting such obligations, You may act only
   on Your own behalf and on Your sole responsibility, not on behalf
   of any other Contributor, and only if You agree to indemnify,
   defend, and hold each Contributor harmless for any liability
   incurred by, or claims asserted against, such Contributor by reason
   of your accepting any such warranty or additional liability.

END OF TERMS AND CONDITIONS
```
