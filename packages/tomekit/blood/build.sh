#!/bin/sh
# Builds src/markdown.wasm. CLANG and WASM_LD choose the LLVM 22 tools, and BLOOD the compiler.
set -eu

cd "$(dirname "$0")"
output=${1:-$(cd ../src && pwd)/markdown.wasm}
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT

# Blood picks its flags by the compiler's file name, so the name has to be `clang` for the same bytes everywhere.
mkdir "$build/bin"
for tool in "clang=${CLANG:-clang}" "wasm-ld=${WASM_LD:-wasm-ld}"; do
  printf '#!/bin/sh\nexec "%s" "$@"\n' "$(command -v "${tool#*=}")" >"$build/bin/${tool%%=*}"
done
chmod +x "$build/bin/clang" "$build/bin/wasm-ld"

cp markdown.blood package.blood package.lock "$build"
cd "$build"
"${BLOOD:=blood}" pkg fetch
BLOOD_CC=$build/bin/clang BLOOD_WASM_LD=$build/bin/wasm-ld "$BLOOD" build --frozen \
  --target wasm32-unknown-unknown --emit cdylib --opt z --lto full -o markdown.wasm
chmod 644 markdown.wasm
mv markdown.wasm "$output"
