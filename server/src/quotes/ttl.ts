/* How long a quote can be posted (CD-56, #547; CD-211). The server is the
   only clock that counts: the desk's timer reads the quote's expiresAt.

   QUOTE_TTL_SECONDS sets it, in whole seconds from 1 to 300. Anything
   else (missing, blank, not a number, a fraction, 0, negative, or over
   300) falls back to 60. A quote that could be posted for an hour is a
   rate nobody is standing behind any more, so no setting goes past five
   minutes. */
export const QUOTE_TTL_DEFAULT_SECONDS = 60;
export const QUOTE_TTL_MAX_SECONDS = 300;

export function quoteTtlSeconds(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.QUOTE_TTL_SECONDS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return QUOTE_TTL_DEFAULT_SECONDS;
  const seconds = Number(raw);
  return seconds >= 1 && seconds <= QUOTE_TTL_MAX_SECONDS ? seconds : QUOTE_TTL_DEFAULT_SECONDS;
}
