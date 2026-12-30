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

// Contratos v4 e v5. Exige até a representação textual do Location.
function comparePackage(version, directory, script, codeHash, expectedHash, count) {
  if (!directory) return;
  const source = readFileSync(join(directory, script), "utf8");
  assert.equal(createHash("sha256").update(source).digest("hex"), codeHash);
  const reference = load(source);
  const historical = readFileSync(join(directory, "resultados", "esperados.json"));
  assert.equal(createHash("sha256").update(historical).digest("hex"), expectedHash);
  const supplied = JSON.parse(historical);
  assert.equal(supplied.length, count);
  for (const { name, expected } of supplied) {
    test("pacote v" + version + ": " + name, () => {
      const event = JSON.parse(readFileSync(join(directory, "events", name + ".json")));
      assert.deepEqual(structuredClone(reference(structuredClone(event))), expected);
      check(event, expected);
    });
  }
  return reference;
}

const pr44 = comparePackage(4, process.env.CLOUDFRONT_PR44, file,
  "bf204e4304eff46a35547569ef7735626a317334f93a188914d65bdfea57f79c",
  "1b4480cd7a7148e68fb71c0ab53e4d2ce70a2ec7e3f6a418b20acae110a683f1", 160);
const pr45 = comparePackage(5, process.env.CLOUDFRONT_PR45, "codigo/pr45.js",
  "8220b9c96ab00dca81a03b4bc4a46a4c01c4383447b9d14fdbf91f45be990414",
  "4e97d910798af57734eec7c1f36878b18c830aa59958451c8126a7b5635a64c3", 164);

for (const [pr, reference] of [[44, pr44], [45, pr45]]) {
  if (!reference) continue;
  test("PR #" + pr + ": 4096 combinações de nomes, valores e escapes em grupos diferentes", () => {
    const parts = ["", "A", "f", "%", "%2", "%2B", "%aa", "%FF", "%25", "+", "&=", " ", "🏍", '"', "\\", "\r\n"];
    const event = structuredClone(cases[0].event);
    event.request.uri = "/a/%C3%A1";
    for (const a of parts) for (const b of parts) for (const c of parts) {
      event.request.querystring = {
        [a + b]: { value: c, multiValue: [{ value: c }, { value: "" }, { value: a + b + c }] },
        extra: { value: b + a },
      };
      check(event, reference(structuredClone(event)));
      if (pr === 45) {
        delete event.request.querystring[a + b].multiValue;
        check(event, reference(structuredClone(event)));
      }
    }
  });
}

test("consulta em lote preserva delimitadores, controles e escapes nos limites dos blocos", () => {
  const event = structuredClone(cases[0].event);
  event.request.uri = "/";
  for (const length of [127, 128, 129, 257]) {
    const run = "%aF".repeat(length);
    for (const value of [run + "%Z", "%" + run, run + "%2" + run, "%".repeat(length) + run]) {
      event.request.querystring = { "%00%01": { value }, "&=": { value: "+%2B" } };
      const safe = value.replace(/%(?![a-f0-9]{2})/gi, "%25");
      const target = "https://mcospapas.com.br/?%00%01=" + safe + "&%26%3D=+%2B";
      assert.equal(candidate(structuredClone(event)).headers.location.value, target);
    }
  }
  event.request.querystring = {
    "\x00": { value: "\x01" },
    tag: { value: "%00", multiValue: [{ value: "%00" }, { value: "" }, { value: "%01" }] },
  };
  assert.equal(candidate(event).headers.location.value, "https://mcospapas.com.br/?%00=%01&tag=%00&tag=&tag=%01");
});
