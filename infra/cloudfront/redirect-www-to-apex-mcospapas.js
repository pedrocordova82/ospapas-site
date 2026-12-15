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
  if (uri.charAt(0) !== "/") return false;
  // -1 indica um segmento que contém algo além de pontos.
  var dots = 0;
  for (var i = 1; i < uri.length; i++) {
    var ch = uri.charAt(i);
    if (ch === "/") {
      if (dots >= 0 && dots <= 2) return false;
      dots = 0;
      continue;
    }
    if (ch === "%") {
      var byte = escapeByte(uri, i + 1);
      if (byte < 32 || byte === 47 || byte === 92 || byte === 127) return false;
      ch = String.fromCharCode(byte);
      i += 2;
    } else if (ch <= " " || ch === "?" || ch === "#" || ch === "\\" || ch === "\x7f") {
      return false;
    }
    dots = ch === "." && dots >= 0 ? dots + 1 : -1;
  }
  return dots !== 1 && dots !== 2;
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
