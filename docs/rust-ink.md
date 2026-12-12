# Rust and WebAssembly

The browser processes the local handwriting canvas with Rust. The PDF API independently validates the same fixed-size coverage mask. No original image leaves the browser.

The checked-in generated JavaScript embeds the small module so existing Vite, Docker and package consumers can build with Node alone. To regenerate after a Rust edit, run these commands at the repository root with the stable Rust toolchain and Node 24.

~~~sh
rustup target add wasm32-unknown-unknown --toolchain stable
node scripts/build-ink.mjs
node --test apps/web/tests/ink-mask.test.mjs
~~~

Commit the regenerated module with its Rust source. The source digest test detects stale input. The browser must allow WebAssembly compilation. Test the deployed content security policy before rollout.
