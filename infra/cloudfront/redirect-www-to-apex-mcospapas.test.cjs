const assert = require("node:assert/strict");
const { readFileSync, readdirSync, existsSync } = require("node:fs");
const { join, relative, sep } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");

const code = readFileSync(join(__dirname, "redirect-www-to-apex-mcospapas.js"), "utf8");
const runtime = { console: undefined };
runInNewContext(code, runtime, { codeGeneration: { strings: false, wasm: false } });
const { handler, PUBLIC_ROUTES } = runtime;
const apex = "mcospapas.com.br";
const www = "www." + apex;

function event(uri, host = apex, querystring = {}, method = "GET") {
  return {
    version: "1.0",
    context: { eventType: "viewer-request" },
    viewer: { ip: "192.0.2.1" },
    request: {
      method, uri, querystring,
      headers: { host: { value: host }, range: { value: "bytes=0-1023" } },
      cookies: { exemplo: { value: "sintetico" } },
    },
  };
}

// Compara os bytes textuais sem decodificar escapes nem converter "+" em espaço.
function locationParts(location) {
  const index = location.indexOf("?");
  if (index === -1) return { base: location, groups: new Map() };
  const groups = new Map();
  for (const pair of location.slice(index + 1).split("&")) {
    const separator = pair.indexOf("=");
    assert.ok(separator >= 0, "Par sem sinal de igualdade");
    const key = pair.slice(0, separator);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pair.slice(separator + 1));
  }
  return { base: location.slice(0, index), groups };
}

function assertLocation(actual, expected) {
  assert.deepStrictEqual(locationParts(actual), locationParts(expected));
}

function redirect(input, location) {
  const original = structuredClone(input);
  const response = handler(input);
  assert.equal(response.statusCode, 301);
  assert.equal(response.statusDescription, "Moved Permanently");
  assertLocation(response.headers.location.value, "https://" + apex + location);
  assert.deepEqual(input, original);
}

function forwarded(input, uri = input.request.uri) {
  const expected = { ...structuredClone(input.request), uri };
  const request = handler(input);
  assert.equal(request, input.request);
  assert.deepEqual(request, expected);
}

test("candidato autônomo, sem APIs de Node e abaixo de 10 KB", () => {
  assert.ok(Buffer.byteLength(code, "utf8") < 10_000);
  assert.equal(runInNewContext("typeof require", runtime), "undefined");
  assert.equal(runInNewContext("typeof process", runtime), "undefined");
  assert.equal(runInNewContext("typeof fetch", runtime), "undefined");
  assert.equal(runInNewContext("typeof setTimeout", runtime), "undefined");
});

for (const [name, uri, query, output, method] of [
  ["sem query", "/filantropia", {}, "/filantropia", "GET"],
  ["HEAD com barra", "/sedes/brasilia/", {}, "/sedes/brasilia/", "HEAD"],
  ["raiz", "/", {}, "/", "GET"],
  ["parâmetro simples", "/filantropia", { origem: { value: "instagram" } }, "/filantropia?origem=instagram", "GET"],
  ["UTM e parâmetros vazios", "/agenda", { utm_source: { value: "ig" }, utm_medium: { value: "social" }, vazio: { value: "" } }, "/agenda?utm_source=ig&utm_medium=social&vazio=", "GET"],
  ["repetidos com primeiro valor em multiValue", "/eventos", { tag: { value: "um", multiValue: [{ value: "um" }, { value: "" }, { value: "dois" }] } }, "/eventos?tag=um&tag=&tag=dois", "GET"],
  ["Unicode e espaço", "/filantropia", { "dia útil": { value: "ação em Brasília 🏍" } }, "/filantropia?dia%20%C3%BAtil=a%C3%A7%C3%A3o%20em%20Bras%C3%ADlia%20%F0%9F%8F%8D", "GET"],
  ["adição e separadores codificados", "/agenda", { busca: { value: "a+b%2Bc%26d%3De%2520" } }, "/agenda?busca=a+b%2Bc%26d%3De%2520", "GET"],
  ["separadores crus, escape inválido e controles", "/agenda", { "a=b": { value: "x&y#z? 100%\r\n" } }, "/agenda?a%3Db=x%26y%23z%3F%20100%25%0D%0A", "GET"],
  ["mídia e caminho codificado", "/media-publica/teste%20de%20m%C3%ADdia.mp4", {}, "/media-publica/teste%20de%20m%C3%ADdia.mp4", "GET"],
  ["nomes especiais e chave vazia", "/agenda", JSON.parse('{"__proto__":{"value":"a"},"constructor":{"value":"b"},"toString":{"value":"c"},"":{"value":""}}'), "/agenda?__proto__=a&constructor=b&toString=c&=", "GET"],
]) {
  test("301 em www: " + name, () => redirect(event(uri, www, query, method), output));
}

test("Host DNS é insensível à caixa e destino fixo não forma loop", () => {
  redirect(event("/filantropia", "WWW.MCOSPAPAS.COM.BR"), "/filantropia");
  forwarded(event("/filantropia", "MCOSPAPAS.COM.BR"), "/filantropia.html");
});

for (const host of ["outro.example", "www.mcospapas.com.br.example", "www.mcospapas.com.br:443",
  "www.mcospapas.com.br.", "www.mcospapas.com.br\r\n", " www.mcospapas.com.br", "www.mcospapas.com.br, outro.example"]) {
  test("Host fora da política: " + JSON.stringify(host), () => forwarded(event("/filantropia", host)));
}

test("Host ausente ou repetido é encaminhado sem intervenção", () => {
  const missing = event("/filantropia");
  delete missing.request.headers.host;
  forwarded(missing);
  const repeated = event("/filantropia", www);
  repeated.request.headers.host.multiValue = [{ value: www }, { value: apex }];
  forwarded(repeated);
});

for (const uri of ["//outro.example/filantropia", "/filantropia//", "/a/../filantropia", "/./filantropia",
  "/a/.%2E/filantropia", "/%2e/filantropia", "/%66ilantropia", "/%2f/filantropia",
  "/\\filantropia", "/%5cfilantropia", "/filantropia\r\n", "/filantropia%0D%0A",
  "/filantropia\u0000", "/filantropia%00", "/filantropia\u007f", "/filantropia%7f",
  "/filantropia?x=1", "/filantropia#x", "/filantropia %zz", "/filantropia%zz", "filantropia"]) {
  test("apex não normaliza " + JSON.stringify(uri), () => forwarded(event(uri)));
  if (uri !== "/%66ilantropia") {
    test("www evita Location para " + JSON.stringify(uri), () => forwarded(event(uri, www)));
  }
}

test("www conserva caminho percentualmente codificado sem normalizá-lo", () => {
  redirect(event("/%66ilantropia", www), "/%66ilantropia");
});

test("www não gera Location para query com Unicode inválido", () => {
  forwarded(event("/", www, { busca: { value: "\ud800" } }));
});

for (const route of PUBLIC_ROUTES) {
  for (const suffix of ["", "/", ".html"]) {
    test("rota no apex: " + route + suffix, () => {
      const query = { q: { value: "a+b%2B", multiValue: [{ value: "a+b%2B" }, { value: "" }] } };
      forwarded(event(route + suffix, apex, query, "HEAD"), route + ".html");
    });
  }
}

for (const uri of ["/", "/index.html", "/404.html", "/_not-found.html", "/rota-inexistente", "/rota-inexistente/",
  "/constructor", "/toString", "/__proto__", "/media-publica", "/media-publica/", "/media-publica/sem-extensao",
  "/media-publica/brasilia/video.mp4", "/images/video.mp4", "/images/foto.webp", "/images/foto.jpeg",
  "/images/foto.png", "/images/poster.webp", "/images/logo.svg", "/styles.css", "/script.js", "/fonts/site.woff2",
  "/favicon.ico", "/robots.txt", "/sitemap.xml", "/_next/static/chunks/app.js", "/_next/sem-extensao",
  "/sedes/brasilia.txt"]) {
  test("requisição preservada integralmente: " + uri, () => forwarded(event(uri)));
}

for (const [name, uri, status] of [
  ["www-parametros", "/filantropia?origem=instagram&tag=papas&tag=&tag=bras%C3%ADlia&utm_medium=social&busca=a+b%2Bc%26d%3De", 301],
  ["www-head", "/sedes/brasilia/", 301],
  ["apex-raiz", "/"],
  ["apex-filantropia-barra", "/filantropia.html"],
  ["apex-sede-brasilia", "/sedes/brasilia.html"],
  ["apex-html", "/sedes/brasilia.html"],
  ["apex-media-range", "/media-publica/brasilia/eventos/arquivo-sintetico.mp4"],
  ["apex-desconhecida", "/rota-nao-exportada/"],
]) {
  test("evento para DEVELOPMENT: " + name, () => {
    const input = JSON.parse(readFileSync(join(__dirname, "events", name + ".json")));
    if (status === 301) redirect(input, uri);
    else forwarded(input, uri);
  });
}

function fixture(name) {
  const bytes = readFileSync(join(__dirname, "events", name + ".json"));
  assert.ok(bytes.length < 10000);
  return JSON.parse(bytes);
}

test("www-parametros aceita a ordem observada na AWS e outras ordens de propriedades", () => {
  const input = fixture("www-parametros");
  const observed = "/filantropia?tag=papas&tag=&tag=bras%C3%ADlia&utm_medium=social&busca=a+b%2Bc%26d%3De&origem=instagram";
  redirect(input, observed);
  input.request.querystring = Object.fromEntries(Object.entries(input.request.querystring).reverse());
  redirect(input, observed);
});

test("comparador rejeita perda, duplicação, troca de ordem, codificação ou destino", () => {
  const base = "https://" + apex + "/agenda";
  const query = "?a=1&a=&a=2&b=%2B+";
  const expected = base + query;
  assertLocation(base + "?b=%2B+&a=1&a=&a=2", expected);
  for (const altered of [
    "?a=1&a=2&b=%2B+", query + "&a=2", "?a=2&a=&a=1&b=%2B+",
    "?a=1&a=&a=2&b=%2b+", "?a=1&a=&a=2&b=%2B%20", "?a=1&a=&a=2&c=%2B+",
    "?a=1&a=&a=2", "?a=1&a=&a=2&b=++", "?a=1&a&a=2&b=%2B+",
  ]) assert.throws(() => assertLocation(base + altered, expected), assert.AssertionError);
  for (const changed of ["http://" + apex + "/agenda", base + "/", "https://outro.example/agenda"]) {
    assert.throws(() => assertLocation(changed + query, expected), assert.AssertionError);
  }
});

for (const count of [64, 128]) {
  const names = Array.from({ length: count }, (_, i) => "p" + i);
  test(count + " parâmetros distintos", () => {
    redirect(fixture(count + "-parametros"), "/agenda?" + names.map(k => k + "=abc").join("&"));
  });
  test(count + " valores repetidos em ordem", () => {
    redirect(fixture(count + "-repetidos"), "/agenda?" + names.map(k => "tag=" + k).join("&"));
  });
}

test("consulta extensa sem truncamento", () => {
  redirect(fixture("consulta-extensa"), "/agenda?q=" + "a".repeat(7000));
  const dense = "%2B+%20".repeat(1000);
  redirect(event("/", www, { q: { value: dense } }), "/?q=" + dense);
});

test("escapes mistos nos nomes e valores, Unicode, separadores e espaços", () => {
  redirect(fixture("escapes"), "/agenda?%2B%20+%25zz%26%3D=a%C3%A7%C3%A3o%20%F0%9F%8F%8D+%20%2b%26%3D%26%3D%25%250%25");
});

test("caminho longo válido e bloqueios no fim do caminho", () => {
  forwarded(fixture("caminho-extenso"));
  const prefix = "/" + "a".repeat(7000) + "/";
  const safe = prefix + ".../%20%23%3F/%2eabc/";
  redirect(event(safe, www), safe);
  for (const tail of ["/", ".", "%2e.", "%2F", "%5C", "%0a", "%", "%A", "%gg", "x#"]) {
    forwarded(event(prefix + tail, www));
  }
});

const { CLOUDFRONT_EXPORT_MAIN, CLOUDFRONT_EXPORT_DEV } = process.env;
const exportsProvided = CLOUDFRONT_EXPORT_MAIN || CLOUDFRONT_EXPORT_DEV;
test("exportações reais: páginas comuns e todos os arquivos estáticos", { skip: !exportsProvided }, () => {
  assert.ok(CLOUDFRONT_EXPORT_MAIN && CLOUDFRONT_EXPORT_DEV, "Informe os dois diretórios de exportação");
  const errorsAndRoot = ["/index.html", "/404.html", "/_not-found.html"];
  const listings = [CLOUDFRONT_EXPORT_MAIN, CLOUDFRONT_EXPORT_DEV].map((root) => {
    assert.ok(existsSync(join(root, "index.html")));
    const files = readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => "/" + relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"));
    assert.ok(files.length > 100);
    const pages = new Set(files.filter((path) => path.endsWith(".html") && !errorsAndRoot.includes(path))
      .map((path) => path.slice(0, -5)));
    for (const path of files) forwarded(event(path));
    return pages;
  });
  const common = [...listings[0]].filter((path) => listings[1].has(path)).sort();
  assert.deepEqual(Array.from(PUBLIC_ROUTES).sort(), common);
  for (const route of new Set([...listings[0], ...listings[1]])) {
    const target = common.includes(route) ? route + ".html" : route;
    forwarded(event(route), target);
    forwarded(event(route + "/"), common.includes(route) ? target : route + "/");
  }
});
