// Resultados esperados definidos pelo contrato, sem executar o handler.
const cases = [];
const www = "https://www.mcospapas.com.br";
const apex = "https://mcospapas.com.br";
const nearLimit = 8192 - Buffer.byteLength(www) - 1;

function scenario(name, uri, safe, querystring = {}, suffix = "") {
  const request = {
    method: "GET", uri, querystring,
    headers: { host: { value: "www.mcospapas.com.br" }, range: { value: "bytes=1024-2047" } },
    cookies: { teste: { value: "abc" } },
  };
  const event = {
    version: "1.0", context: { eventType: "viewer-request" },
    viewer: { ip: "192.0.2.1" }, request,
  };
  const expected = safe ? {
    statusCode: 301, statusDescription: "Moved Permanently",
    headers: { location: { value: apex + uri + suffix } },
  } : structuredClone(request);
  cases.push({ name, event, expected, bytes: Buffer.byteLength(www + uri + suffix) });
}

for (const size of [1000, 2000, 4000, 7000, nearLimit]) {
  scenario("valido-" + size, "/" + "a".repeat(size - 1), true);
  for (const [position, offset] of [["inicio", 0], ["meio", Math.floor(size / 2)], ["fim", size - 5]]) {
    const prefix = offset ? "/" + "a".repeat(offset - 1) : "";
    const suffix = size - offset - 5;
    scenario("travessia-" + position + "-" + size,
      prefix + "/%2e." + (suffix ? "/" + "b".repeat(suffix - 1) : ""), false);
  }
}

const long = "/" + "a".repeat(7000);
for (const [name, tail] of [
  ["dupla", "//x"], ["invertida", "/\\x"], ["controle", "/x\r\n"], ["del", "/x\x7f"],
  ["truncado", "/%A"], ["hex", "/%g0"], ["nulo", "/%00"], ["barra", "/%2f"],
  ["contrabarra", "/%5C"], ["literal", "/.."], ["codificado", "/%2E%2e/"],
]) scenario("longo-" + name, long + tail, false);

scenario("segmentos-densos", "/a".repeat(4000), true);
scenario("segmentos-com-travessia", "/a".repeat(4000) + "/.", false);
scenario("escapes-densos", "/" + "%41".repeat(2700), true);
scenario("escapes-pontos", "/" + "%2E%2e".repeat(1350), true);
scenario("escapes-densos-invalidos", "/" + "%41".repeat(2700) + "%zz", false);
scenario("escapes-literais", long + "/%20%3F%23%252e%FF/...", true);
scenario("bytes-fora-utf8", "/" + "%FF".repeat(2700), true);
scenario("bytes-com-travessia", long + "/%FF/%2e.", false);
scenario("bytes-com-controle", long + "/%FF%0a", false);
scenario("bytes-com-escape-invalido", long + "/%FF%Ax", false);
scenario("bytes-com-invertida", long + "/%FF%5c", false);
scenario("unicode-longo", "/" + "ação🏍".repeat(260), true);
scenario("unicode-codificado", "/" + "%C3%A1".repeat(1300), true);
scenario("consulta-com-caminho", "/" + "a".repeat(4000), true,
  { q: { value: "b".repeat(4000) } }, "?q=" + "b".repeat(4000));

const values = Array.from({ length: 128 }, (_, i) => "p" + i);
scenario("grupos-com-caminho", "/" + "a".repeat(3800), true, {
  ...Object.fromEntries(values.map(key => [key, { value: "abc" }])),
  tag: { value: "p0", multiValue: values.map(value => ({ value })) },
}, "?" + values.map(key => key + "=abc").join("&") + values.map(v => "&tag=" + v).join(""));

module.exports = cases;
