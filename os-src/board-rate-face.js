/* A read-only label for a published rate. Four decimal places is
   enough for a normal rate such as 0.7208. A smaller rate, such as
   IDR at 0.0000857, needs more places so four significant figures
   survive. The editable field keeps the full rate. The stored rate
   is not changed. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) {
    var cdos = root.CDOS || (root.CDOS = {});
    cdos.boardRateFace = api.boardRateFace;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function boardRateFace(text) {
    var raw = String(text == null ? "" : text).trim();
    if (!raw || raw === "Rate unavailable") return raw;
    var n = Number(raw);
    if (!isFinite(n)) return raw;
    if (n === 0) return (0).toFixed(4);
    var exp = Math.floor(Math.log10(Math.abs(n)));
    var decimals = Math.max(4, 3 - exp);
    return n.toFixed(decimals);
  }
  return { boardRateFace: boardRateFace };
});
