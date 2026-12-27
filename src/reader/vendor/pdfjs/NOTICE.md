# Mozilla PDF.js

The renderer and its runtime assets are unmodified files from [pdfjs-dist 6.5.438](https://registry.npmjs.org/pdfjs-dist/-/pdfjs-dist-6.5.438.tgz) (build 0a4153349). The tarball SHA-256 is 7461aefcd27c4ef0dd76f9ca5760f09466eb6b3f934432670c12132e7b3d6faa.

- The browser modules come from legacy/build/pdf.min.mjs and legacy/build/pdf.worker.min.mjs. See LICENSE for Apache-2.0 terms.
- The legacy build includes core-js 3.51.0 polyfills (MIT). LICENSE_CORE_JS is the corresponding upstream notice.
- cmaps/ and standard_fonts/ contain Adobe character mappings and Foxit / Liberation fonts, with their original licenses.
- wasm/ contains only the standalone JavaScript fallback decoders for JBIG2 and JPEG 2000, alongside their original license files. WebAssembly, the PDF scripting sandbox and remote code loading are not used.
