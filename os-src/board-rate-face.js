/* The face shown in the board-rate field. Four decimal places is
   enough for a normal rate such as 0.7208. A smaller rate, such as
   IDR at 0.0000857, needs more places so four significant figures
   survive (0.00008570). What posts is still the full rate. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) {
    var cdos = root.CDOS || (root.CDOS = {});
    cdos.boardRateFace = api.boardRateFace;
    cdos.quoteDirectionLine = api.quoteDirectionLine;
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
  /* The line under the amounts. The board's rate is home currency per one
     unit of the foreign currency, so the line says that: 1 IDR = 0.00008570
     CAD, 1 USD = 1.3848 CAD. A cross, with no home side, stays in the
     deal's own direction. The face is display only. */
  function quoteDirectionLine(from, to, inputAmount, outputAmount, home) {
    var inn = Number(inputAmount);
    var out = Number(outputAmount);
    if (!(inn > 0) || !(out > 0) || !isFinite(inn) || !isFinite(out)) return "";
    var base = String(from || "").toUpperCase();
    var quote = String(to || "").toUpperCase();
    var homeC = String(home || "CAD").toUpperCase();
    if (base === homeC && quote !== homeC) return "1 " + quote + " = " + boardRateFace(String(inn / out)) + " " + homeC;
    if (quote === homeC && base !== homeC) return "1 " + base + " = " + boardRateFace(String(out / inn)) + " " + homeC;
    return "1 " + base + " = " + boardRateFace(String(out / inn)) + " " + quote;
  }
  return { boardRateFace: boardRateFace, quoteDirectionLine: quoteDirectionLine };
});
