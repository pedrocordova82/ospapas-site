const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const cases = require("./casos-caminhos.cjs");

const file = "redirect-www-to-apex-mcospapas.js";
function load(source) {
  const context = {};
  runInNewContext(source, context, { codeGeneration: { strings: false, wasm: false } });
  return context.handler;
}
const candidate = load(readFileSync(join(__dirname, file), "utf8"));

function check(event, expected) {
  const input = structuredClone(event);
  const output = candidate(input);
  if (expected.statusCode === 301) {
    assert.deepEqual(input, event);
  } else {
    assert.equal(output, input.request);
    assert.deepEqual(input, { ...event, request: expected });
  }
  // Copia os objetos criados no outro contexto antes de comparar protótipos.
  assert.deepEqual(structuredClone(output), structuredClone(expected));
}

for (const { name, event, expected, bytes } of cases) {
  test("caminho: " + name, () => {
    assert.ok(bytes < 8192);
    assert.ok(Buffer.byteLength(JSON.stringify(event)) < 10000);
    check(event, expected);
  });
}

test("caminhos com cada byte escapado, isolado e após byte fora de UTF-8", () => {
  for (let byte = 0; byte <= 255; byte++) {
    const hex = byte.toString(16).padStart(2, "0");
    for (const token of [hex, hex.toUpperCase()]) {
      for (const prefix of ["/", "/%ff/"]) {
        const event = structuredClone(cases[0].event);
        event.request.uri = prefix + "%" + token;
        const input = structuredClone(event);
        const output = candidate(input);
        if (byte < 32 || [46, 47, 92, 127].includes(byte)) {
          assert.equal(output, input.request);
        } else {
          assert.equal(output.statusCode, 301);
          assert.equal(output.headers.location.value, "https://mcospapas.com.br" + event.request.uri);
        }
        assert.deepEqual(input, event);
      }
    }
  }
});

test("uma falha de execução durante a inspeção deve ser propagada", () => {
  const context = { decodeURIComponent() { throw new RangeError("Instruction limit exceeded"); } };
  runInNewContext(readFileSync(join(__dirname, file), "utf8"), context);
  const input = structuredClone(cases[0].event);
  input.request.uri = "/%20";
  assert.throws(() => context.handler(input), RangeError);
});

// Matriz externa e referência imutável do PR #42, disponíveis no pacote de auditoria.
const previous = process.env.CLOUDFRONT_PR42;
if (previous) {
  const source = readFileSync(join(previous, "candidato", file), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"),
    "45769ada3ea0077d9e4c1182213bf87a1fd36d5e05ab27428c1626a77f66897a");
  const reference = load(source);
  const expectations = readFileSync(join(previous, "resultados", "esperados.json"));
  assert.equal(createHash("sha256").update(expectations).digest("hex"),
    "e9059cb5302376bfb5ff8373ac685708d24f6650d89a9d8845430e56fa017245");
  const supplied = JSON.parse(expectations);
  assert.equal(supplied.length, 87);
  for (const { name, expected } of supplied) {
    const event = JSON.parse(readFileSync(join(previous, "events", name + ".json")));
    test("pacote v2: " + name, () => check(event, expected));
  }

  test("diferencial PR #42: novos eventos e 4096 combinações determinísticas", () => {
    for (const { event } of cases) check(event, reference(structuredClone(event)));
    const parts = ["/", ".", "%2e", "%2E", "%25", "%", "%2", "a", "?", "#", "\\", "%FF", "🏍", "%2F", " ", "..."];
    const input = structuredClone(cases[0].event);
    input.request.querystring = { tag: { value: "x+", multiValue: [{ value: "x+" }, { value: "" }] } };
    for (const a of parts) for (const b of parts) for (const c of parts) {
      input.request.uri = "/" + a + b + c;
      check(input, reference(structuredClone(input)));
    }
  });
}
