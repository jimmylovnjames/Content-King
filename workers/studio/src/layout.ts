import { BRAND } from '../../../shared/brand';

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

const CSS = `
@import url('https://fonts.googleapis.com/css2?family=Syne:wght@600;700;800&family=Figtree:wght@400;500;600;700&display=swap');
:root{
  --ink:#0B0D10; --panel:#14181F; --line:#243041; --fog:#9AA6B2;
  --paper:#F3F1EA; --lime:#D6FF4A; --coral:#FF6B4A; --sky:#7EC8FF;
  --ok:#3DDC97; --warn:#FFC857;
}
*{box-sizing:border-box} html{scroll-behavior:smooth}
body{
  margin:0; min-height:100vh; color:var(--paper);
  font-family:Figtree,system-ui,sans-serif;
  background:
    radial-gradient(1200px 600px at 10% -10%, #1b2a18 0%, transparent 55%),
    radial-gradient(900px 500px at 100% 0%, #1a2438 0%, transparent 50%),
    var(--ink);
}
a{color:var(--lime); text-decoration:none}
nav{
  display:flex; flex-wrap:wrap; gap:8px 18px; align-items:center;
  padding:18px 22px; border-bottom:1px solid var(--line);
  position:sticky; top:0; backdrop-filter:blur(10px); background:rgba(11,13,16,.82); z-index:20;
}
nav .brand{font-family:Syne,sans-serif; font-weight:800; font-size:1.25rem; color:var(--paper); letter-spacing:-.02em}
nav .brand span{color:var(--lime)}
nav a{color:var(--fog); font-weight:600; font-size:.92rem}
nav a.active, nav a:hover{color:var(--paper)}
main{padding:28px 22px 80px; max-width:1180px; margin:0 auto}
.hero{margin-bottom:28px}
.hero h1{font-family:Syne,sans-serif; font-size:clamp(2rem,5vw,3.4rem); line-height:1.05; margin:0 0 10px; letter-spacing:-.03em}
.hero p{color:var(--fog); max-width:52ch; margin:0; font-size:1.05rem}
.grid{display:grid; gap:14px; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); margin:22px 0}
.stat{background:linear-gradient(180deg,#18202b,var(--panel)); border:1px solid var(--line); border-radius:18px; padding:16px 18px}
.stat b{display:block; font-family:Syne,sans-serif; font-size:1.8rem; letter-spacing:-.03em}
.stat span{color:var(--fog); font-size:.82rem}
.section{margin-top:34px}
.section h2{font-family:Syne,sans-serif; font-size:1.35rem; margin:0 0 6px}
.section .sub{color:var(--fog); margin:0 0 16px}
.row{display:grid; gap:14px}
.item{
  background:var(--panel); border:1px solid var(--line); border-radius:20px; padding:18px;
  display:grid; gap:12px;
}
@media(min-width:820px){ .item.copy{grid-template-columns:1.2fr .8fr; align-items:start} }
.meta{color:var(--fog); font-size:.78rem; display:flex; flex-wrap:wrap; gap:8px}
.pill{border:1px solid var(--line); border-radius:999px; padding:3px 10px; background:#0f141c}
.hook{font-family:Syne,sans-serif; font-size:1.25rem; margin:0; letter-spacing:-.02em}
.body{white-space:pre-wrap; color:#d7dde5; line-height:1.45}
.cta{color:var(--sky)}
.actions{display:flex; flex-wrap:wrap; gap:8px}
button,.btn{
  appearance:none; border:0; cursor:pointer; font:inherit; font-weight:700;
  border-radius:12px; padding:11px 16px; background:var(--lime); color:#111;
}
button.secondary,.btn.secondary{background:transparent; color:var(--paper); border:1px solid var(--line)}
button.danger{background:var(--coral); color:#111}
textarea,input,select{
  width:100%; background:#0f141c; color:var(--paper); border:1px solid var(--line);
  border-radius:12px; padding:12px 14px; font:inherit;
}
label{display:block; font-size:.8rem; color:var(--fog); margin:0 0 6px}
.form-grid{display:grid; gap:12px}
@media(min-width:720px){ .form-grid.two{grid-template-columns:1fr 1fr} }
.bar{height:8px; background:#0f141c; border-radius:99px; overflow:hidden}
.bar i{display:block; height:100%; background:linear-gradient(90deg,var(--lime),var(--sky))}
table{width:100%; border-collapse:collapse; font-size:.92rem}
th,td{text-align:left; padding:10px 8px; border-bottom:1px solid var(--line); vertical-align:top}
th{color:var(--fog); font-weight:600; font-size:.78rem}
.insight{border-left:3px solid var(--lime); padding:4px 0 4px 14px; margin:10px 0; color:#d7dde5}
.toast{position:fixed; bottom:18px; right:18px; background:var(--ok); color:#072; padding:12px 16px; border-radius:12px; font-weight:700; display:none}
.toast.show{display:block}
.media{border-radius:14px; border:1px solid var(--line); background:#0f141c; min-height:120px; display:grid; place-items:center; color:var(--fog); font-size:.85rem; overflow:hidden}
.media img{max-width:100%; display:block}
.muted{color:var(--fog)}
`;

export function page(opts: { title: string; path: string; token: string; body: string }): Response {
  const links: [string, string][] = [
    ['/', 'Overview'],
    ['/queue', 'Copy queue'],
    ['/campaigns', 'Campaigns'],
    ['/products', 'Products'],
    ['/inbox', 'Replies'],
    ['/analytics', 'Analytics'],
  ];
  const nav = links
    .map(([href, label]) => {
      const url = opts.token ? `${href}?token=${encodeURIComponent(opts.token)}` : href;
      const active = opts.path === href ? 'active' : '';
      return `<a class="${active}" href="${url}">${label}</a>`;
    })
    .join('');
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(opts.title)} · ${esc(BRAND.name)}</title>
<style>${CSS}</style>
</head><body>
<nav>
  <a class="brand" href="${opts.token ? `/?token=${encodeURIComponent(opts.token)}` : '/'}">${esc(BRAND.name)} <span>Studio</span></a>
  ${nav}
</nav>
<main>${opts.body}</main>
<div class="toast" id="toast">Copied</div>
<script>
async function copyText(id){
  const el=document.getElementById(id); if(!el) return;
  await navigator.clipboard.writeText(el.innerText);
  const t=document.getElementById('toast'); t.classList.add('show'); setTimeout(()=>t.classList.remove('show'),1200);
}
async function postForm(url, data){
  const res=await fetch(url,{method:'POST',headers:{'content-type':'application/json','x-studio-token':new URLSearchParams(location.search).get('token')||''},body:JSON.stringify(data)});
  if(!res.ok){alert(await res.text()); return;}
  location.reload();
}
</script>
</body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
