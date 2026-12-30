import type { Context } from 'hono'
import { randomBytes } from 'node:crypto'

/** The link secret travels in a fragment, then in a same-origin request body.
 * It never reaches request paths, referers or the application router. */
export function observationView(c: Context): Response {
  const nonce = randomBytes(18).toString('base64')
  c.header('Content-Security-Policy', `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; img-src data:; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`)
  c.header('X-Frame-Options', 'DENY')
  c.header('X-Robots-Tag', 'noindex, noarchive')
  return c.html(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Shared observation · Companion Scan</title>
<style nonce="${nonce}">
  html{color-scheme:dark;background:#041620;color:#f3fafe;font:17px/1.5 system-ui}
  body{max-width:54rem;margin:0 auto;padding:clamp(1rem,5vw,3rem);overflow-wrap:anywhere}
  header{display:flex;align-items:center;gap:.7rem;color:#74e6cd;border-bottom:1px solid #26414b;padding-bottom:1.3rem}
  h1{font-size:clamp(1.7rem,5vw,2.6rem);line-height:1.15;letter-spacing:-.035em}
  img{max-width:100%;max-height:75vh;object-fit:contain;border-radius:.5rem}
  p{white-space:pre-wrap}footer{color:#aac6cd;margin-top:2rem;font-size:.88rem}
</style>
</head>
<body>
<header><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none"><path d="M2 8V2H8M16 2H22V8M22 16V22H16M8 22H2V16M7 9L12 6L17 9V15L12 18L7 15Z"/></svg>Companion Scan</header>
<main aria-live="polite">Opening shared observation…</main>
<footer>View only · One shared observation</footer>
<script nonce="${nonce}">
const main = document.querySelector('main');
let secret = location.hash.slice(1);
history.replaceState(null, '', location.pathname);
let revision = 0;
async function show(){
  const version = ++revision;
  try {
    if (!secret) throw Error();
    const result = await fetch(location.pathname, {
      method:'POST', credentials:'omit', mode:'same-origin', redirect:'error', cache:'no-store',
      headers:{'Content-Type':'application/json'}, body:JSON.stringify({secret})
    });
    if (!result.ok) throw Error();
    const data = await result.json();
    if (revision !== version) return;
    const title = document.createElement('h1');
    title.textContent = data.photos ? 'Photo comparison' : data.title;
    main.replaceChildren(title);
    if (data.photos) {
      document.querySelector('footer').textContent = 'View only · Two shared photos';
      data.photos.forEach((src, index) => {
        const label = document.createElement('h2');
        label.textContent = index === 0 ? 'Photo A' : 'Photo B';
        const image = document.createElement('img');
        image.src = src;
        image.alt = label.textContent;
        main.append(label, image);
      });
    }
    if (data.photo) {
      const photo = document.createElement('img');
      photo.alt = 'Shared field photo';
      photo.src = data.photo;
      main.append(photo);
    }
    if (data.note) {
      const note = document.createElement('p');
      note.textContent = data.note;
      main.append(note);
    }
  } catch {
    if (revision === version) main.textContent = 'This link is unavailable. Check your connection or ask the sender for a fresh link.';
  }
}
addEventListener('pagehide', () => {revision++; main.replaceChildren()});
addEventListener('pageshow', show);
addEventListener('hashchange', () => {
  secret = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  main.replaceChildren();
  show();
});
</script>
</body></html>`)
}
