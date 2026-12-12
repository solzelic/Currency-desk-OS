/* CD-160, CD-161. Names typed by people arrive in account emails as text,
   never as markup. */
import { describe, expect, it } from "vitest";
import { cdIdEmail, tempPasswordEmail, verificationEmail } from "../src/email.js";

const hostile = `Sam <img src=x onerror=alert(1)> & "Co"`;

describe("account emails escape what people type", () => {
  it("escapes the business name in the verification email", () => {
    const { html, text } = verificationEmail("123456", hostile);
    expect(html).not.toContain("<img");
    expect(html).toContain("Sam &lt;img src=x onerror=alert(1)&gt; &amp; &quot;Co&quot;");
    expect(text).toContain(hostile);
  });

  it("escapes the staff name and sign-in ID in the password reset email", () => {
    const { html } = tempPasswordEmail({ name: hostile, tempPassword: "a<b", signInId: "<script>x</script>" });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("a&lt;b");
  });

  it("escapes the staff name in the CurrencyDesk ID email", () => {
    const { html } = cdIdEmail({ name: hostile, cdId: "CD-1234", replaced: false });
    expect(html).not.toContain("<img");
    expect(html).toContain("CD-1234");
  });

  it("leaves a plain name as it was", () => {
    expect(cdIdEmail({ name: "Maya", cdId: "CD-1", replaced: true }).html).toContain("Maya, this is your CurrencyDesk ID.");
  });
});
