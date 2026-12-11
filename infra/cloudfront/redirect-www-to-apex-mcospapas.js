var APEX = "mcospapas.com.br";

// Apenas páginas HTML presentes nas duas exportações estáticas.
var PUBLIC_ROUTES = [
  "/agenda",
  "/diretoria",
  "/eventos",
  "/eventos/encontro-nacional",
  "/faca-parte",
  "/filantropia",
  "/quem-somos",
  "/sedes",
  "/sedes/brasilia",
  "/sedes/para",
  "/sedes/rio-de-janeiro",
  "/sedes/sao-luis",
  "/sedes/sao-miguel-do-oeste",
  "/sedes/tome-acu",
  "/sobre"
];

function isSafeRedirectPath(uri) {
  return uri.charAt(0) === "/" && uri.indexOf("//") === -1 &&
    !/[\x00-\x20\x7f\\?#]/.test(uri) &&
    !/%(?![0-9a-f]{2})|%(?:0[0-9a-f]|1[0-9a-f]|2f|5c|7f)/i.test(uri) &&
    !/(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(uri);
}

function encodeQueryPart(part) {
  // Mantém escapes válidos e o sinal de adição tal como aparecem no evento.
  return encodeURIComponent(part).replace(/%25([0-9a-f]{2})|%2b/gi, function (_, hex) {
    return hex ? "%" + hex : "+";
  });
}

function serializeQuery(querystring) {
  var parts = [];
  Object.keys(querystring).forEach(function (key) {
    var field = querystring[key];
    var name = encodeQueryPart(key);
    // O primeiro valor já está presente em multiValue.
    var values = field.multiValue || [field];
    values.forEach(function (item) {
      parts.push(name + "=" + encodeQueryPart(item.value));
    });
  });
  return parts.length ? "?" + parts.join("&") : "";
}

function handler(event) {
  var request = event.request;
  var host = request.headers.host;
  if (!host || host.multiValue || typeof host.value !== "string") {
    return request;
  }

  var hostname = host.value.toLowerCase();
  var uri = request.uri;
  if (hostname === "www." + APEX && isSafeRedirectPath(uri)) {
    var query;
    try {
      query = serializeQuery(request.querystring);
    } catch (error) {
      // Um evento malformado não deve gerar um cabeçalho Location parcial.
      return request;
    }
    return {
      statusCode: 301,
      statusDescription: "Moved Permanently",
      headers: { location: { value: "https://" + APEX + uri + query } }
    };
  }

  if (hostname === APEX) {
    var route = uri.charAt(uri.length - 1) === "/" ? uri.slice(0, -1) : uri;
    if (PUBLIC_ROUTES.indexOf(route) !== -1) {
      request.uri = route + ".html";
    }
  }
  return request;
}
