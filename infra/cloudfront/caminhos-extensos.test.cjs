const assert = require("node:assert/strict");
const { isUtf8 } = require("node:buffer");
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
        if (prefix !== "/" || byte < 32 || byte >= 127 || [46, 47, 92].includes(byte)) {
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

test("URIError impede a serialização da consulta e mantém a mesma requisição", () => {
  const context = {};
  runInNewContext(readFileSync(join(__dirname, file), "utf8"), context);
  context.serializeQuery = () => assert.fail("consulta processada após URIError");
  const event = structuredClone(cases[0].event);
  event.request.uri = "/%FF";
  const before = structuredClone(event);
  assert.equal(context.handler(event), event.request);
  assert.deepEqual(event, before);
});

// Verificação independente do decodeURIComponent, restrita a testes em Node.
// Os candidatos anteriores já bloqueiam escapes malformados e caminhos inseguros.
function checkAgainst(reference, event) {
  const old = reference(structuredClone(event));
  const runs = event.request.uri.match(/(?:%[a-f0-9]{2})+/gi) || [];
  const invalid = runs.some(run => !isUtf8(Buffer.from(run.replaceAll("%", ""), "hex")));
  const changed = old.statusCode === 301 && invalid;
  check(event, changed ? event.request : old);
  return changed;
}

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

  differential("PR #42", reference);
}

function differential(label, reference) {
  test("diferencial " + label + ": casos de caminho e 4096 combinações determinísticas", t => {
    const changed = cases.filter(({ event }) => checkAgainst(reference, event));
    t.diagnostic("Mudanças por UTF-8 nos casos de caminho: " + changed.map(c => c.name).join(", "));
    let changes = 0;
    const parts = ["/", ".", "%2e", "%2E", "%25", "%", "%2", "a", "?", "#", "\\", "%FF", "🏍", "%2F", " ", "..."];
    const input = structuredClone(cases[0].event);
    input.request.querystring = { tag: { value: "x+", multiValue: [{ value: "x+" }, { value: "" }] } };
    for (const a of parts) for (const b of parts) for (const c of parts) {
      input.request.uri = "/" + a + b + c;
      if (checkAgainst(reference, input)) changes++;
    }
    t.diagnostic("Mudanças por UTF-8 nas combinações geradas: " + changes);
  });
}

// O pacote v3 é imutável. Só estes dois eventos históricos mudam de contrato.
const pr43 = process.env.CLOUDFRONT_PR43;
if (pr43) {
  const source = readFileSync(join(pr43, file), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"),
    "1d42924b832fde426a975a49672744998168aa30dd0e8b5f2474e34230603eb3");
  const reference = load(source);
  const historical = readFileSync(join(pr43, "resultados", "esperados.json"));
  assert.equal(createHash("sha256").update(historical).digest("hex"),
    "b56a73533ea2c93bc7664f1ee199806ea83edcca59e5c954a893cb40c7cd6875");
  const changes = new Set(["bytes-fora-utf8", "escapes-literais"]);
  const supplied = JSON.parse(historical);
  assert.equal(supplied.length, 133);
  for (const { name, expected } of supplied) {
    const event = JSON.parse(readFileSync(join(pr43, "events", name + ".json")));
    test("pacote v3: " + name, () => {
      assert.deepEqual(structuredClone(reference(structuredClone(event))), expected);
      if (changes.has(name)) assert.equal(expected.statusCode, 301);
      check(event, changes.has(name) ? event.request : expected);
    });
  }
  differential("PR #43", reference);
}

// Contrato v4. A comparação é estrita até na representação textual do Location.
const pr44 = process.env.CLOUDFRONT_PR44;
if (pr44) {
  const source = readFileSync(join(pr44, file), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"),
    "bf204e4304eff46a35547569ef7735626a317334f93a188914d65bdfea57f79c");
  const reference = load(source);
  const historical = readFileSync(join(pr44, "resultados", "esperados.json"));
  assert.equal(createHash("sha256").update(historical).digest("hex"),
    "1b4480cd7a7148e68fb71c0ab53e4d2ce70a2ec7e3f6a418b20acae110a683f1");
  const supplied = JSON.parse(historical);
  assert.equal(supplied.length, 160);
  for (const { name, expected } of supplied) {
    test("pacote v4: " + name, () => {
      const event = JSON.parse(readFileSync(join(pr44, "events", name + ".json")));
      assert.deepEqual(structuredClone(reference(structuredClone(event))), expected);
      check(event, expected);
    });
  }

  test("PR #44: 4096 combinações de nomes, valores e escapes em grupos diferentes", () => {
    const parts = ["", "A", "f", "%", "%2", "%2B", "%aa", "%FF", "%25", "+", "&=", " ", "🏍", '"', "\\", "\r\n"];
    const event = structuredClone(cases[0].event);
    event.request.uri = "/a/%C3%A1";
    for (const a of parts) for (const b of parts) for (const c of parts) {
      event.request.querystring = {
        [a + b]: { value: c, multiValue: [{ value: c }, { value: "" }, { value: a + b + c }] },
        extra: { value: b + a },
      };
      check(event, reference(structuredClone(event)));
    }
  });
}
