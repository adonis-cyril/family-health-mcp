// The few web pages this server shows. No scripts and no outside files.
export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const STYLE = 'body{font:17px/1.5 system-ui;background:#f4f5f2;color:#173b2b;margin:0}main{overflow-wrap:anywhere;max-width:540px;margin:8vh auto;padding:32px;background:white;border-radius:16px}'
  + 'h1{font-size:28px;line-height:1.2;margin:0 0 20px}a{color:#175442}p{margin:16px 0}'
  + 'input:not([type=hidden]){box-sizing:border-box;display:block;width:100%;padding:12px;font:inherit;margin:8px 0}'
  + 'button,.button{display:inline-block;padding:12px 20px;font:inherit;margin:8px 8px 0 0;background:#173b2b;color:white;border:0;border-radius:8px;text-decoration:none}'
  + '.late{visibility:hidden;animation:show 0s 10s forwards}@keyframes show{to{visibility:visible}}@media(max-width:600px){main{margin:16px;padding:22px}}';

// `body` is trusted HTML: callers escape every value they put in it.
export function page(title, body, {status = 200, headers = new Headers(), formAction = "'none'", head = ''} = {}) {
  headers.set('content-type', 'text/html;charset=utf-8');
  headers.set('cache-control', 'no-store');
  headers.set('referrer-policy', 'same-origin');
  headers.set('x-content-type-options', 'nosniff');
  headers.set('content-security-policy', `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`);
  return new Response(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${head}<title>${escape(title)}</title><style>${STYLE}</style><main><h1>${escape(title)}</h1>${body}</main></html>`, {status, headers});
}

export const message = (title, text, status) => page(title, `<p>${escape(text)}</p>`, {status});

// Sends the browser back to the AI app. Several apps redirect again after their callback, and
// Chrome applies this form's form-action rule to every hop of a redirect, so a plain 303 can be
// blocked silently. A page that navigates by itself is not covered by that rule. The link stays
// hidden for ten seconds because pressing it mid-navigation would send the one-use code twice.
export function returnToApp(redirectTo, headers) {
  const destination = new URL(redirectTo);
  if (!['https:', 'http:'].includes(destination.protocol)) {
    headers.set('location', redirectTo);
    return new Response(null, {status: 303, headers});
  }
  headers.delete('location');
  const link = escape(destination.href);
  return page('Returning to your app', `<p>This takes a few seconds.</p><div class="late"><p>Still here?</p><a class="button" href="${link}" rel="noreferrer">Continue to app</a></div>`,
    {headers, head: `<meta http-equiv="refresh" content="0;url=${link}">`});
}
