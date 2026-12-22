/**
 * Generates the first-paint main-world loopback credential shim script injected into Basil renderers.
 * Authenticates loopback fetch and WebSocket requests strictly with webview_token (never host_token).
 */
export function buildLoopbackCredentialShimScript(): string {
  return `(function(){
  if (window.__basilCredentialShimInstalled) return;
  window.__basilCredentialShimInstalled = true;
  var boot = window.__basilInitialBootstrap || {};
  var cachedToken = boot.initialToken || null;
  var cachedPort = String(boot.initialPort || '8000');

  function isLoopbackUrl(rawUrl) {
    try {
      var u = new URL(String(rawUrl), window.location.href);
      return (u.hostname === '127.0.0.1' || u.hostname === 'localhost') && String(u.port || '80') === cachedPort;
    } catch (_) {
      return false;
    }
  }

  function refreshCredentials() {
    var handler = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.basilBackendCredentials;
    if (!handler || typeof handler.postMessage !== 'function') {
      return Promise.resolve({ token: cachedToken, port: cachedPort });
    }
    return Promise.resolve(handler.postMessage(null)).then(function(res) {
      if (res && typeof res.token === 'string' && res.token) cachedToken = res.token;
      if (res && res.port) cachedPort = String(res.port);
      return { token: cachedToken, port: cachedPort };
    }).catch(function() {
      return { token: cachedToken, port: cachedPort };
    });
  }

  var origFetch = window.fetch.bind(window);
  function doFetchWithToken(input, init, token) {
    var headers = new Headers((init && init.headers) || (input instanceof Request ? input.headers : undefined));
    if (token && !headers.has('X-Basil-Token')) {
      headers.set('X-Basil-Token', token);
    }
    return origFetch(input, Object.assign({}, init || {}, { headers: headers }));
  }

  window.fetch = function(input, init) {
    var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    if (!isLoopbackUrl(url)) return origFetch(input, init);
    var ensureToken = cachedToken ? Promise.resolve(cachedToken) : refreshCredentials().then(function(r) { return r.token; });
    return ensureToken.then(function(token) {
      return doFetchWithToken(input, init, token).then(function(resp) {
        if (resp.status === 401) {
          return refreshCredentials().then(function(r) {
            return r.token && r.token !== token ? doFetchWithToken(input, init, r.token) : resp;
          });
        }
        return resp;
      });
    });
  };

  var OrigWS = window.WebSocket;
  window.WebSocket = function(url, protocols) {
    if (!isLoopbackUrl(url) || !cachedToken) {
      return protocols === undefined ? new OrigWS(url) : new OrigWS(url, protocols);
    }
    var list = Array.isArray(protocols) ? protocols.slice() : (protocols ? [protocols] : []);
    if (!list.some(function(p) { return String(p).indexOf('basil.token.') === 0; })) {
      list.push('basil.v1', 'basil.token.' + cachedToken);
    }
    return new OrigWS(url, list);
  };
  window.WebSocket.prototype = OrigWS.prototype;
  window.WebSocket.CONNECTING = OrigWS.CONNECTING;
  window.WebSocket.OPEN = OrigWS.OPEN;
  window.WebSocket.CLOSING = OrigWS.CLOSING;
  window.WebSocket.CLOSED = OrigWS.CLOSED;

  refreshCredentials();
})();`;
}
