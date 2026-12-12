# Rust and WebAssembly

ERP owns the Rust coverage mask for handwritten signatures. The API validates the mask before stamping a PDF. Framework runs the same code on the canvas and keeps the original image in the browser.

To regenerate the module, run these commands from ERP using a sibling Framework checkout. Substitute its actual path as needed.

~~~sh
rustup target add wasm32-unknown-unknown --toolchain stable
node scripts/build-ink.mjs ../OpenViet-Framework
~~~

Commit the generated module in Framework after running its web tests and ERP build. Pin the tested frontend commit in the ERP package.json field named frameworkWeb. Run the following from ERP to verify the pinned source digest.

~~~sh
corepack pnpm build
node scripts/build-ink.mjs --check
~~~

The browser must allow WebAssembly compilation. Test the deployed content security policy before rollout.
