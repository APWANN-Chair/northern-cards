// Cloudflare Turnstile spam check on the public forms (join, sponsor, feedback pages). The site key comes from
// officers.yml turnstile_sitekey; empty turns it off (no Cloudflare script on the pages). The secret key is only in
// the APWA Check-In project's TURNSTILE_SECRET script property, where checkin.gs (tsOk_) checks each token.
export const TS_API = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

export function tsSitekey(v) {
  const k = v == null ? '' : String(v).trim();
  if (k && !/^[0-9A-Za-z_-]{10,100}$/.test(k)) throw new Error('officers.yml: turnstile_sitekey should be the Turnstile site key (letters, digits, - and _), or "" to turn the spam check off');
  return k;
}

// Fills /*TS*/"" with the site key, and <!--TURNSTILE--> with the Cloudflare script only when there is a key.
export function withTurnstile(html, key) {
  return html
    .replace('/*TS*/""', () => JSON.stringify(key))
    .replace(/<!--TURNSTILE-->\r?\n?/, () => (key ? '<script src="' + TS_API + '" async defer></script>\n' : ''));
}
