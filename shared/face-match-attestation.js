/* The teller's face-match words. One source for the server and the desk.
   The server requires this file. The shell loads it too. */
(function (root, factory) {
  var api = factory();
  if (typeof module === "object" && module && module.exports) module.exports = api;
  if (root) {
    var cdos = root.CDOS || (root.CDOS = {});
    cdos.faceMatchAttestation = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  return {
    version: "face-match-v2",
    statement: "I inspected the original ID. It looked authentic, valid, and not expired. The customer is in front of me, and their face matches the photo on this ID.",
  };
});
