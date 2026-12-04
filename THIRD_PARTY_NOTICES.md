# Third-party references

Paseo GitTree is independently implemented. Reference source versions and licenses are recorded in [the research notes](docs/research/source-control-reference.md) and [the host contract](docs/research/paseo-0.18.2.md).

- Paseo / `@getpaseo/plugin` 0.18.2: Apache-2.0, copyright its contributors. Used through the public plugin API; runtime modules are supplied by Paseo.
- highlight.js 11.12.0: BSD-3-Clause, copyright (c) 2006 Ivan Sagalaev. Core and selected language grammars are bundled for local code highlighting. Its full license is distributed in [assets/licenses/highlight-js-LICENSE.txt](assets/licenses/highlight-js-LICENSE.txt).
- @imagemagick/magick-wasm 0.0.46: Apache-2.0, copyright Dirk Lemstra. The bundled WebAssembly runtime decodes local Git image snapshots and renders SVG and animation frames as PNG. Its [license](assets/licenses/magick-wasm-LICENSE.txt) and the [ImageMagick and codec notices](assets/licenses/magick-wasm-NOTICE.txt) are distributed with the plugin.
- Roboto: OFL-1.1. The default SVG preview font is bundled from Google Fonts commit [7085eb89a950e85db5b166b7a58d414544b4140c](https://github.com/google/fonts/tree/7085eb89a950e85db5b166b7a58d414544b4140c/ofl/roboto). Its license is distributed in [assets/licenses/Roboto-OFL.txt](assets/licenses/Roboto-OFL.txt).
- VS Code Git extension at `8a14f0cc1b08d531eb83255ea3764ae22aa932b5`: MIT, copyright Microsoft Corporation. Studied for behavior; no source has been copied.
- paseo-gitlens at `9bc3b7cb5c7b4a3e6c6a57665ab1dc305b24fc39`: no declared license found; no code, icons or screenshots copied.
- Git v2.39.5: official command and byte-framing documentation was studied for status, workflows and history. The daemon invokes the user's existing Git executable; Git binaries and implementation source are not shipped or copied. Git's own license is recorded in its [fixed COPYING file](https://github.com/git/git/blob/v2.39.5/COPYING).
- OpenSSH portable `V_9_9_P2`: [readpass.c](https://github.com/openssh/openssh-portable/blob/V_9_9_P2/readpass.c) and [sshconnect.c](https://github.com/openssh/openssh-portable/blob/V_9_9_P2/sshconnect.c) were studied to verify askpass signaling and complete host-key prompt framing. The prompt parser and private IPC bridge are independently implemented; no OpenSSH implementation source or binary is copied or bundled. OpenSSH components retain the licenses documented in its [fixed LICENCE file](https://github.com/openssh/openssh-portable/blob/V_9_9_P2/LICENCE).

Development dependencies and exact versions are recorded in package-lock.json and retain their own licenses. This notice must be updated if third-party code is adapted in a later change.
