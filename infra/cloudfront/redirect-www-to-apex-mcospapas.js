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

function hexDigit(code) {
  if (code >= 48 && code <= 57) return code - 48;
  if (code >= 65 && code <= 70) return code - 55;
  if (code >= 97 && code <= 102) return code - 87;
  return -1;
}

function escapeByte(text, start) {
  var high = hexDigit(text.charCodeAt(start));
  var low = hexDigit(text.charCodeAt(start + 1));
  return high < 0 || low < 0 ? -1 : high * 16 + low;
}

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
      if (error.name !== "URIError") throw error;
      // O contrato aceita bytes %HH mesmo fora de UTF-8. Valida-os individualmente.
      for (var i = uri.indexOf("%"); i !== -1; i = uri.indexOf("%", i + 3)) {
        var byte = escapeByte(uri, i + 1);
        if (byte < 32 || byte === 47 || byte === 92 || byte === 127) return false;
      }
      path = uri.split("%2e").join(".").split("%2E").join(".");
    }
  }

  if (path.indexOf("\\") !== -1 || path.indexOf("\x7f") !== -1) return false;
  // Número fixo de buscas nativas, independentemente do tamanho do caminho.
  for (var code = 0; code < 32; code++) {
    if (path.indexOf(String.fromCharCode(code)) !== -1) return false;
  }
  // A barra sentinela inclui o último segmento na verificação.
  path += "/";
  return path.indexOf("/./") === -1 && path.indexOf("/../") === -1;
}

function encodeQueryPart(part) {
  var encoded = encodeURIComponent(part);
  var i = encoded.indexOf("%");
  if (i === -1) return encoded;
  var chunks = [];
  var start = 0;
  // Restaura apenas o "+" e o "%" de escapes já válidos na entrada.
  for (; i !== -1; i = encoded.indexOf("%", i + 3)) {
    var token = encoded.slice(i + 1, i + 3);
    if (token === "2B" || (token === "25" && escapeByte(encoded, i + 3) >= 0)) {
      chunks.push(encoded.slice(start, i), token === "2B" ? "+" : "%");
      start = i + 3;
    }
  }
  if (!start) return encoded;
  chunks.push(encoded.slice(start));
  return chunks.join("");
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
