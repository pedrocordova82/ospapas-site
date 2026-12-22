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
  if (uri.charAt(0) !== "/" || uri.indexOf("//") !== -1 ||
      uri.indexOf(" ") !== -1 || uri.indexOf("?") !== -1 ||
      uri.indexOf("#") !== -1) return false;

  var path = uri;
  if (uri.indexOf("%") !== -1) {
    if (uri.indexOf("%2F") !== -1 || uri.indexOf("%2f") !== -1) return false;
    try {
      // Uma única decodificação para inspeção. Location sempre usa a URI original.
      path = decodeURIComponent(uri);
    } catch (error) {
      // Sem UTF-8 válido, encaminha o pedido intacto e não constrói Location.
      if (error instanceof URIError) return false;
      throw error;
    }
  }

  // Uma única classe, sem repetição, captura ou busca global.
  if (/[\x00-\x1f\x7f\\]/.test(path)) return false;
  // A barra sentinela inclui o último segmento na verificação.
  path += "/";
  return path.indexOf("/./") === -1 && path.indexOf("/../") === -1;
}

function restoreQueryEscapes(encoded) {
  // O "+" literal vira %2B. Um %2B recebido ainda está protegido como %252B.
  if (encoded.indexOf("%2B") !== -1) encoded = encoded.split("%2B").join("+");
  if (encoded.indexOf("%25") === -1) return encoded;

  // Após encodeURIComponent não há aspas ou barras invertidas literais.
  // Valida cada %HH como escape JSON \u00HH, inclusive %FF, sem exigir UTF-8.
  var fields = encoded.split("%25");
  try {
    JSON.parse('"' + fields.join("\\u00") + '"');
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // Mantém %25 somente onde faltam dois dígitos hexadecimais.
    var hex = "0123456789abcdefABCDEF";
    for (var i = 1; i < fields.length; i++) {
      var value = fields[i];
      if (value.length < 2 || hex.indexOf(value.charAt(0)) === -1 ||
          hex.indexOf(value.charAt(1)) === -1) {
        fields[i] = "25" + value;
      }
    }
  }
  return fields.join("%");
}

function serializeQuery(querystring) {
  var keys = Object.keys(querystring);
  var parts = [];
  for (var i = 0; i < keys.length; i++) {
    var field = querystring[keys[i]];
    var prefix = encodeURIComponent(keys[i]) + "=";
    var values = field.multiValue;
    if (!values) {
      parts.push(prefix + encodeURIComponent(field.value));
    } else {
      // multiValue já contém o primeiro valor.
      for (var j = 0; j < values.length; j++) {
        parts.push(prefix + encodeURIComponent(values[j].value));
      }
    }
  }
  return parts.length ? "?" + restoreQueryEscapes(parts.join("&")) : "";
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
      if (error.name !== "URIError" && error.name !== "TypeError") throw error;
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
