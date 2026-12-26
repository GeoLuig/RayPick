# SuperSplat Editor 3.10.1: provenance

- Repository: https://github.com/playcanvas/supersplat, tag `v3.10.1`, commit `5b654c6fd8d869354418ed339bc007a7b988ce38`
  (checked with `git rev-parse HEAD` after `git clone --depth 1 --branch v3.10.1`).
- Licence of the repository: MIT, Copyright (c) 2011-2026 PlayCanvas Ltd. (`LICENSE`, copied unchanged).
- `sorgenti\`: the source tree of the tag, unchanged (`git archive v3.10.1`).
- `dist\`: build of the tag with no change to its files:
  - Node.js 22.24.0 portable (`node-v22.24.0-win-x64.zip`, sha256
    `4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366`, equal to `SHASUMS256.txt` of nodejs.org);
  - `npm ci` with the `package-lock.json` of the tag (sha256 `4a7ac4829904369a905608562d1dace183c54fb1b3fa4b4961bb9b8c546d311c`),
    then `npm run build` (`rollup -c`);
  - check: the build folder without `node_modules\` and `dist\` is identical to the tree of the tag (`diff -rq`);
  - SHA-256 of every file of `dist\` in `dist_sha256.txt` (`index.js` = `0cd13381b583c04d68a13b4ce9a7de2a95622d99762073a698479f29555fa6de`).
- Inside the bundle (licences in `licenze_terze_parti\`): playcanvas 2.24.3 (MIT), @playcanvas/pcui 6.2.0 (MIT),
  @playcanvas/splat-transform 3.13.1 (MIT), i18next 27.2.9, i18next-browser-languagedetector 8.3.1, i18next-http-backend
  4.1.2 (MIT), mediabunny 1.66.5 (MPL-2.0: files of the bundle not modified, sources available in the npm package), tslib
  2.9.1 (0BSD).
- Use in RayPick: `..\..\np3e-editor.mjs` loads `dist\index.html?load=<PLY>` in an iframe of the same origin and, for every
  click of the SSE method, calls the code of the Editor (`scene.camera.fitClippingPlanes`, `setPoseOverride`,
  `startOffscreenMode`, `captureFrame`, `intersect`, `pickDepths`, `Picker.prepareDepth` / `readDepths`). No function of the
  Editor is rewritten or replaced.
