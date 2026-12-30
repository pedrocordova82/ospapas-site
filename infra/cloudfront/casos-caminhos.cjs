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
scenario("escapes-literais", long + "/%20%3F%23%252e%FF/...", false);
scenario("bytes-fora-utf8", "/" + "%FF".repeat(2700), false);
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

// Regressões da política UTF-8. Os sufixos de consulta são explícitos para
// verificar inclusive a codificação, sem depender do serializador em produção.
const dense = "%41".repeat(1350);
for (const [name, token] of [["byte", "%FF"], ["escape", "%XZ"]]) {
  scenario("utf8-" + name + "-inicio", "/" + token + dense + dense, false);
  scenario("utf8-" + name + "-meio", "/" + dense + token + dense, false);
  scenario("utf8-" + name + "-fim", "/" + dense + dense + token, false);
}
for (const [name, token] of [
  ["truncado", "%E2%82"], ["sobre-longo", "%C0%AF"], ["substituto", "%ED%A0%80"],
  ["fora-unicode", "%F4%90%80%80"], ["continuacao", "%80"], ["escape-curto", "%A"],
]) scenario("utf8-" + name, "/sede/" + token, false);

scenario("utf8-limite", "/" + "%F0%9F%8F%8D".repeat(680) + "ab", true);
scenario("utf8-misto", "/Brasília/%C3%A7/%e2%82%ac/🏍/%25FF", true);
scenario("utf8-valido-controle", "/%C3%A1/%0D%0A", false);
scenario("utf8-valido-travessia", "/%C3%A1/%2E.", false);
scenario("utf8-valido-invertida", "/%C3%A1/%5c", false);
scenario("utf8-valido-dupla", "/%C3%A1//x", false);

function query(name, value, encoded, uri = "/agenda") {
  scenario("utf8-consulta-" + name, uri, true, { q: { value } }, "?q=" + encoded);
}
query("mais", "+".repeat(8100), "+".repeat(8100));
query("escapes", "%2B".repeat(2700), "%2B".repeat(2700));
query("reservados", "&=#".repeat(900), "%26%3D%23".repeat(900));
query("multibyte", "á".repeat(1350), "%C3%A1".repeat(1350));
query("caminho", "%20".repeat(1300), "%20".repeat(1300), "/" + "%C3%A1".repeat(700));
query("byte", "%FF", "%FF");
scenario("utf8-invalido-com-consulta", "/%FF", false, { q: { value: "+".repeat(8000) } },
  "?q=" + "+".repeat(8000));

const keys = Array.from({ length: 400 }, (_, i) => "k" + i);
scenario("utf8-muitos-nomes", "/", true, Object.fromEntries(keys.map(k => [k, { value: "+" }])),
  "?" + keys.map(k => k + "=+").join("&"));
const tags = Array.from({ length: 500 }, (_, i) => i % 2 ? "" : "%2B");
scenario("utf8-muitos-valores", "/", true,
  { tag: { value: tags[0], multiValue: tags.map(value => ({ value })) } },
  "?" + tags.map(v => "tag=" + v).join("&"));

// Exercitam a validação em lote e o tratamento de consultas malformadas.
query("ff-denso", "%FF".repeat(2700), "%FF".repeat(2700));
query("escape-final", "%2B".repeat(2690) + "%Z", "%2B".repeat(2690) + "%25Z");
query("percentuais", "%".repeat(2700), "%25".repeat(2700));
query("fronteiras", "%2B+%252B%ff%2&%00%0D%0A%22%5C", "%2B+%252B%ff%252%26%00%0D%0A%22%5C");

module.exports = cases;
