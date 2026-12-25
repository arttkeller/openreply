// Counts who arrives on a site, for OpenReply. It sends no identifier and keeps
// nothing in the browser, unless the site calls openreplyVisits.allow() for who
// accepted it. The sites pin the hash of this file: see visit-script.test.ts.
(function () {
  var script = document.currentScript;
  var visitor, arrival, sentAt;

  function hostOf(address) {
    return address ? new URL(address).hostname : undefined;
  }

  function utmOf(url, name) {
    return url.searchParams.get("utm_" + name) || undefined;
  }

  // Reloading, going back and opening a link of the site itself are not arrivals.
  function isArrival(type, referrer) {
    return !/reload|back/.test(type) && referrer !== location.hostname;
  }

  // An old browser has none: its arrivals count, and are never tied to a person.
  function newCode() {
    return crypto.randomUUID ? crypto.randomUUID() : undefined;
  }

  function readCode() {
    return (/(?:^|; )openreply_visitor=([\w-]+)/.exec(document.cookie) || [])[1];
  }

  // For 12 months.
  function writeCode() {
    if (!crypto.randomUUID) return;
    document.cookie = "openreply_visitor=" + newCode() + "; max-age=31536000; path=/; samesite=lax; secure";
  }

  function post(body) {
    fetch(new URL("/api/revenue/visits/" + script.dataset.funnel, script.src), {
      method: "POST",
      mode: "no-cors",
      credentials: "omit",
      keepalive: true,
      // Some sites have a policy that hides from the server which site this is.
      referrerPolicy: "origin",
      body: JSON.stringify(body),
    }).catch(function () {});
  }

  // Counting never breaks the page.
  function safely(action) {
    return function () {
      try {
        return action();
      } catch {}
    };
  }

  var send = safely(function () {
    // The site can already have moved to another page by now.
    var opened = performance.getEntriesByType("navigation")[0] || { name: location.href };
    var referrer = hostOf(document.referrer);
    if (!isArrival(opened.type, referrer)) return;
    var url = new URL(opened.name);
    arrival = {
      id: newCode(),
      path: url.pathname,
      source: utmOf(url, "source"),
      medium: utmOf(url, "medium"),
      content: utmOf(url, "content"),
      referrer: referrer,
    };
    sentAt = Date.now();
    post(Object.assign({ visitor: visitor }, arrival));
  });

  // It was told without the code. The same id ties it, and counts once.
  function tieArrival() {
    if (!visitor || !arrival) return;
    post(Object.assign({ visitor: visitor, ago: Math.round((Date.now() - sentAt) / 1000) }, arrival));
  }

  window.openreplyVisits = {
    // For who accepted being recognized: on every page load, and when they accept.
    // Says if the code is new. Safari deletes early the cookies of a script, so the
    // server of the site has to write a new one again, with the same value.
    allow: safely(function () {
      if (visitor) return false;
      var isNew = !readCode();
      if (isNew) writeCode();
      visitor = readCode();
      tieArrival();
      return isNew;
    }),
    // For who refused. The server of the site tells OpenReply, with a notice of
    // type "refusal", and deletes the cookie when it is sure that it arrived.
    deny: function () {
      visitor = undefined;
    },
  };

  // Chrome opens some pages before the person decides to go there.
  if (document.prerendering) document.addEventListener("prerenderingchange", send, { once: true });
  else send();
})();
