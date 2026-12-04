// The standalone pages (sign-in, consent, connect, join, upload) on the Dayline identity: a frame (black in light,
// warm off-white in dark) around one floating card, Hanken Grotesk, pill buttons, 10 px fields, vermilion for the one action.
export const FONT_URL = '/fonts/hanken-grotesk.woff2';

export const BRAND_CSS = `@font-face{font-family:"Hanken Grotesk Variable";font-style:normal;font-display:swap;font-weight:100 900;src:url(${FONT_URL}) format("woff2-variations")}
:root{--shell:#101012;--shell-ink:#ecece8;--shell-muted:#9a9b95;--panel:#fefefd;--sunk:#f6f6f4;--line:#e7e7e2;--field:#8f8f89;--ink:#181818;--muted:#52525b;
--cta:#ff5039;--cta-hover:#ff6a55;--cta-ink:#181818;--ok-wash:#dcf9e5;--ok-ink:#1b683e;--danger-wash:#ffeaec;--danger-ink:#a21f42;color-scheme:light}
@media (prefers-color-scheme:dark){:root{--shell:#f1f1ee;--shell-ink:#181818;--shell-muted:#5d5d57;--panel:#17181a;--sunk:#232427;--line:#2c2d31;--field:#76767a;--ink:#ececea;--muted:#a9a9a3;
--cta:#c9331e;--cta-hover:#b02c19;--cta-ink:#fff;--ok-wash:#173523;--ok-ink:#71c895;--danger-wash:#421f24;--danger-ink:#f78d9b;color-scheme:dark}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;align-content:center;gap:18px;background:var(--shell);color:var(--ink);font:15px/1.5 "Hanken Grotesk Variable","Segoe UI",system-ui,sans-serif;-webkit-font-smoothing:antialiased;padding:16px}
.brand{display:inline-flex;align-items:center;gap:8px;color:var(--shell-ink);font-weight:700;letter-spacing:-.02em;font-size:16px}
.brand::before{content:"";width:9px;height:9px;border-radius:50%;background:var(--cta)}
main{width:100%;max-width:440px;background:var(--panel);border-radius:18px;padding:28px}
h1{font-size:22px;line-height:1.2;letter-spacing:-.02em;margin:0 0 12px;font-weight:700}
p{margin:0 0 16px;color:var(--muted)}strong{color:var(--ink)}
label{display:block;font-weight:600;font-size:13px;color:var(--muted);margin:14px 0 6px}
input{width:100%;padding:11px 12px;border-radius:10px;border:1px solid var(--field);background:var(--panel);color:var(--ink);font:inherit}
input:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
:focus-visible{outline:2px solid var(--cta);outline-offset:2px}
.row{display:flex;gap:8px;margin-top:22px}
button{flex:1;padding:12px 18px;border-radius:999px;border:0;font:inherit;font-weight:700;cursor:pointer;transition:transform 160ms cubic-bezier(.23,1,.32,1),background-color 150ms ease}
button:active{transform:scale(.97)}
.primary{background:var(--cta);color:var(--cta-ink)}.secondary{background:var(--sunk);color:var(--ink)}
@media (hover:hover) and (pointer:fine){.primary:hover{background:var(--cta-hover)}.secondary:hover{background:var(--line)}}
.err{color:var(--danger-ink);background:var(--danger-wash);padding:10px 14px;border-radius:12px;font-weight:600}
.err::before{content:"✕  "}
@media (prefers-reduced-motion:reduce){button:active{transform:none}}`;

