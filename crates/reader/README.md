# Plotema offline reader

The HTML file contains the Rust story player compiled to WebAssembly, a browser interface and the compiled runtime package. It needs no running editor, web server, network connection or account. Use a current browser that supports WebAssembly. Choose Settings → Source code to extract the program sources, license and dependency notices. The story text and route belong to the project and are separate from these sources.

## Build the reader

Install Node.js 24.7 or newer and stable Rust with rustup. Use the repository root or extract the source archive to an empty directory. In the extracted archive, run `cargo metadata --format-version 1 --filter-platform wasm32-unknown-unknown` first to trim unrelated editor packages from the shared lockfile.

```sh
rustup target add wasm32-unknown-unknown
npm ci
cargo test --locked -p plotema-reader
node scripts/build-reader.mjs
```

The last command writes `node_modules/.plotema/reader.json`. The editor calls `makeReader` from `src/reader/offline.ts` with that bundle, the UTF-8 story string, its SHA-256 digest, the interface language and labels. To rebuild an existing reading, extract the JSON text of the HTML element with ID `story` as `payload.json` and run this from the extracted source directory.

```sh
node --input-type=module -e "import fs from 'node:fs';import {makeReader} from './src/reader/offline.ts';const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));fs.writeFileSync('reading.html',makeReader(read('node_modules/.plotema/reader.json'),read('payload.json')),{flag:'wx'})"
```

Each document owns one instance and one immutable story. The host calls `plotema_input` to reserve an input buffer, writes UTF-8 bytes there, calls `plotema_run` for the response length and copies the result from `plotema_output` before the next request. Read the current memory buffer after each call because WebAssembly memory can grow. The first request is the compiled package. Later requests select a choice, change language, rewind, save or load a route.

The route format `plotema-playtest-1` has four fields. The `format` string identifies this version, `sha256` binds it to the exact package, `locale` selects an included language or the empty string, and `path` holds up to 100,000 ordered choice IDs. Import replays them from the entry scene with fresh defaults. Invalid paths do not change the current position.
