/* Đọc biểu mẫu chỉ xem cực hay
 * Dán URL hoặc lệnh "Copy as cURL (bash)" -> tự gọi API, tự lấy file dữ liệu (fileDuLieu),
 * giải nén, hiển thị JSON mượt (chỉ vẽ phần đang xem), tìm kiếm, ghim object cha, tải .json.
 * JS thuần, không cần thư viện. Gắn vào <div id="root"></div>.
 */
const MAX_LINE = 2000;                 // dòng dài hơn chỉ hiển thị phần đầu (file tải về vẫn đủ)
const GUTTER = 56;                     // bề rộng cột số dòng (px)
const FILES_PATH = '/api/his/v1/files/';
const BLOCKED_ORIGINS = ['https://api-sdsfdsfdbvtudu.tudu.com.vn'];

/* ---------- tiện ích ---------- */
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const norm = s => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/\s+/g, ' ').trim();

/* Đọc URL thường hoặc lệnh cURL (bash) của DevTools -> { url, token } */
function parseRequest(text) {
  text = (text || '').trim();
  let url = '', token = '';
  if (/^curl\b/i.test(text)) {
    const src = text.replace(/\\\r?\n/g, ' ');
    const tokens = [];
    let cur = '', has = false, i = 0;
    while (i < src.length) {
      const c = src[i];
      if (/\s/.test(c)) { if (has) { tokens.push(cur); cur = ''; has = false; } i++; continue; }
      has = true;
      if (c === '$' && src[i + 1] === "'") {            // $'...' của bash
        i += 2;
        while (i < src.length && src[i] !== "'") {
          if (src[i] === '\\' && i + 1 < src.length) { const n = src[i + 1]; cur += n === 'n' ? '\n' : n === 't' ? '\t' : n; i += 2; }
          else cur += src[i++];
        }
        i++; continue;
      }
      if (c === "'") { i++; while (i < src.length && src[i] !== "'") cur += src[i++]; i++; continue; }
      if (c === '"') {
        i++;
        while (i < src.length && src[i] !== '"') {
          if (src[i] === '\\' && i + 1 < src.length) { cur += src[i + 1]; i += 2; } else cur += src[i++];
        }
        i++; continue;
      }
      if (c === '\\' && i + 1 < src.length) { cur += src[i + 1]; i += 2; continue; }
      cur += c; i++;
    }
    if (has) tokens.push(cur);
    for (let k = 1; k < tokens.length; k++) {
      const t = tokens[k];
      if (/^https?:\/\//i.test(t)) url = url || t;
      else if ((t === '-H' || t === '--header') && tokens[k + 1]) {
        const m = tokens[++k].match(/^\s*authorization\s*:\s*(.*)$/i);
        if (m) token = m[1].replace(/^Bearer\s+/i, '');
      }
    }
  } else {
    const u = text.match(/https?:\/\/\S+/);
    const j = text.match(/eyJ[\w-]+\.[\w-]+\.[\w-]*/) || text.match(/Bearer\s+([^\s'"]+)/i);
    if (u) url = u[0];
    if (j) token = j[1] || j[0];
  }
  return { url, token: token.replace(/\s/g, '') };
}

/* ---------- giải nén + parse + format JSON trong Web Worker (không làm đơ trang) ---------- */
const WORKER_SRC = `onmessage = async e => {
  try {
    const u8 = new Uint8Array(e.data.buf);
    const gz = u8[0] === 0x1f && u8[1] === 0x8b;
    const text = gz
      ? await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
      : new TextDecoder().decode(u8);
    const data = JSON.parse(text);
    const file = (data && data.data && data.data.fileDuLieu) || (data && data.fileDuLieu) || '';
    const items = [];
    const walk = (v, d) => {
      if (!v || typeof v !== 'object' || d > 6) return;
      if (Array.isArray(v)) { for (const x of v) walk(x, d + 1); return; }
      if (typeof v.fileDuLieu === 'string' && v.fileDuLieu) { items.push(v); return; }
      for (const k in v) walk(v[k], d + 1);
    };
    if (e.data.scan) walk(data, 0);
    const files = items.filter(x => x && typeof x.fileDuLieu === 'string' && x.fileDuLieu).map((x, i) => {
      const f = x.file || {};
      const base = String(f.doc || f.pdf || '').split('/').pop().replace(/\\.[^.]+$/, '');
      return { file: x.fileDuLieu, pdf: f.pdf || '', doc: f.doc || '', label: x.ten || x.tenBaoCao || x.tenMau || x.tenPhieu || base || ('Phiếu ' + (x.id != null ? x.id : i + 1)) };
    });
    postMessage({ text: JSON.stringify(data, null, 2), file: typeof file === 'string' ? file : '', files });
  } catch (err) { postMessage({ error: err.message }); }
};`;

function decode(buffer, scan) {
  const url = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));
  return new Promise((resolve, reject) => {
    const w = new Worker(url);
    const done = () => { w.terminate(); URL.revokeObjectURL(url); };
    w.onmessage = e => { done(); e.data.error ? reject(Error('Không đọc được JSON: ' + e.data.error)) : resolve(e.data); };
    w.onerror = e => { done(); reject(Error(e.message || 'Không giải mã được dữ liệu')); };
    w.postMessage({ buf: buffer, scan: !!scan }, [buffer]);
  });
}

async function httpGet(url, token) {
  const target = location.protocol === 'https:' && url.startsWith('http://') ? '/api/proxy?url=' + encodeURIComponent(url) : url;
  const r = await fetch(target, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    if ((r.headers.get('content-type') || '').includes('application/json')) {
      const j = await r.json().catch(() => ({}));
      msg += ' - ' + (j.message || 'Lỗi không xác định');
      if (j.trace) msg += '\nTrace: ' + j.trace;
    } else {
      const t = await r.text().catch(() => '');
      if (t) msg += ' - ' + t.slice(0, 300);
    }
    throw Error(msg);
  }
  return r.arrayBuffer();
}

/* ---------- cây cha-con của các dòng JSON đã format ---------- */
function buildTree(lines) {
  const n = lines.length;
  const parent = new Int32Array(n).fill(-1), idx = new Int32Array(n).fill(-1), opener = new Int32Array(n).fill(-1);
  const stack = [];
  for (let i = 0; i < n; i++) {
    const t = lines[i].trim(), c = t[0];
    if (c === '}' || c === ']') {
      const o = stack.pop();
      if (o) { opener[i] = o.line; parent[i] = parent[o.line]; }
      continue;
    }
    const top = stack[stack.length - 1];
    if (top) { parent[i] = top.line; if (top.arr) idx[i] = top.count++; }
    const last = t[t.length - 1];
    if (last === '{' || last === '[') stack.push({ line: i, arr: last === '[', count: 0 });
  }
  return { parent, idx, opener };
}

const KEY = /^\s*"((?:[^"\\]|\\.)*)":/;
function chainOf(tree, i) {
  const out = [];
  for (let p = tree.parent[i]; p >= 0; p = tree.parent[p]) out.push(p);
  return out.reverse();
}
function pathOf(lines, tree, i) {
  if (tree.opener[i] >= 0) i = tree.opener[i];
  let out = '';
  for (const k of [...chainOf(tree, i), i]) {
    const m = lines[k].match(KEY);
    if (m) out += (out ? '.' : '') + m[1];
    else if (tree.idx[k] >= 0) out += '[' + tree.idx[k] + ']';
  }
  return out || '(gốc)';
}

/* ---------- tô màu 1 dòng ---------- */
const TOK = /("(?:[^"\\]|\\.)*")(\s*:)?|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false)\b|\b(null)\b|([{}\[\],])/g;
function highlight(text) {
  if (!text) return ' ';
  if (text.length > MAX_LINE) text = text.slice(0, MAX_LINE) + ` … (+${text.length - MAX_LINE} ký tự, tải .json để xem đủ)`;
  let out = '', last = 0, m, head = '';
  const ind = text.match(/^ */)[0].length;
  if (ind) { head = `<span class="ig" style="width:${ind}ch"></span>`; text = text.slice(ind); }
  TOK.lastIndex = 0;
  while ((m = TOK.exec(text))) {
    out += esc(text.slice(last, m.index));
    if (m[1] !== undefined) out += m[2] ? `<i class="k">${esc(m[1])}</i>${esc(m[2])}` : `<i class="s">${esc(m[1])}</i>`;
    else if (m[3] !== undefined) out += `<i class="n">${m[3]}</i>`;
    else if (m[4] !== undefined) out += `<i class="b">${m[4]}</i>`;
    else if (m[5] !== undefined) out += `<i class="z">${m[5]}</i>`;
    else out += `<i class="pn">${m[6]}</i>`;
    last = TOK.lastIndex;
  }
  return head + out + esc(text.slice(last));
}

/* ---------- giao diện ---------- */
const MONO = `"Cascadia Mono","Cascadia Code",Consolas,"SF Mono",Menlo,"Courier New",monospace`;
const UI = `"Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,Roboto,"Helvetica Neue",Arial,sans-serif`;

const DARK_VARS = `--bg:#0d1216;--panel:#131a20;--raised:#1a232b;--hover:#212c36;--line:#222d37;--line2:#2e3b48;--text:#e6ecf1;--muted:#8997a4;--acc:#4cc2b0;--acc-ink:#04201b;--hit:rgba(230,180,80,.13);--act:rgba(230,180,80,.30);--sel:rgba(76,194,176,.13);--guide:rgba(255,255,255,.07);--k:#7fd1c3;--s:#dcbd8c;--n:#8fb2ff;--b:#ee93b5;--z:#9aa4af;--pn:#7d8a96;--err:#ff8a80;--err-bg:rgba(255,138,128,.09);--ok:#6fdc9a;--warn:#e6b450;color-scheme:dark;`;
const LIGHT_VARS = `--bg:#f1f4f3;--panel:#ffffff;--raised:#f6f8f7;--hover:#e9efed;--line:#e1e7e5;--line2:#cdd7d4;--text:#1a2327;--muted:#5f6f77;--acc:#0e7a6b;--acc-ink:#ffffff;--hit:rgba(214,158,30,.17);--act:rgba(214,158,30,.38);--sel:rgba(14,122,107,.10);--guide:rgba(0,0,0,.08);--k:#0b6b5e;--s:#8a5a12;--n:#2450c8;--b:#b02a64;--z:#66717b;--pn:#7a868f;--err:#b42318;--err-bg:#fdeceb;--ok:#1a7f4b;--warn:#9a6700;color-scheme:light;`;

const CSS = `
html,body{margin:0;background:#0d1216}
.hh{${DARK_VARS}--mono:${MONO};box-sizing:border-box;display:flex;flex-direction:column;gap:12px;height:100vh;height:100dvh;padding:14px 20px 16px;color:var(--text);background:var(--bg);font:14px/1.5 ${UI}}
@media (prefers-color-scheme:light){.hh:not([data-theme=dark]){${LIGHT_VARS}}}
.hh[data-theme=light]{${LIGHT_VARS}}
.hh *{box-sizing:border-box}
.hh [hidden]{display:none!important}
.hh svg{width:16px;height:16px;flex:none;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.hh :focus-visible{outline:2px solid var(--acc);outline-offset:2px}

/* tiêu đề */
.hh .top{display:flex;align-items:center;justify-content:space-between;gap:16px}
.hh .brand{display:flex;align-items:center;gap:12px;min-width:0}
.hh .mark{display:grid;place-items:center;width:34px;height:34px;border-radius:9px;background:var(--acc);color:var(--acc-ink);font:700 14px var(--mono)}
.hh h1{margin:0;font-size:19px;line-height:1.2;font-weight:650;letter-spacing:-.005em}
.hh .sub{margin:2px 0 0;color:var(--muted);font-size:12.5px}

/* nút */
.hh .btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;height:32px;padding:0 12px;color:var(--text);background:var(--raised);border:1px solid var(--line2);border-radius:8px;font:600 13px ${UI};cursor:pointer;white-space:nowrap;transition:background-color .12s,border-color .12s}
.hh .btn:hover:not(:disabled){background:var(--hover)}
.hh .btn:disabled{opacity:.45;cursor:not-allowed}
.hh .btn.primary{color:var(--acc-ink);background:var(--acc);border-color:transparent}
.hh .btn.primary:hover:not(:disabled){filter:brightness(1.08);background:var(--acc)}
.hh .btn.ico{width:32px;padding:0}
.hh .btn.sm{height:26px;padding:0 9px;font-size:12px;border-radius:7px}

/* nguồn dữ liệu */
.hh .src{border:1px solid var(--line);border-radius:12px;background:var(--panel);padding:12px 14px}
.hh .lab{display:flex;align-items:baseline;justify-content:space-between;gap:12px;margin-bottom:6px;flex-wrap:wrap}
.hh .lab label{font-weight:650}.hh .lab span{color:var(--muted);font-size:12.5px}
.hh textarea{display:block;width:100%;min-height:78px;max-height:34vh;resize:vertical;padding:9px 11px;color:var(--text);background:var(--bg);border:1px solid var(--line2);border-radius:9px;font:12.5px/1.55 var(--mono)}
.hh textarea::placeholder,.hh .find input::placeholder{color:var(--muted)}
.hh textarea:focus,.hh .find input:focus{outline:none;border-color:var(--acc);box-shadow:0 0 0 3px color-mix(in srgb,var(--acc) 22%,transparent)}
.hh .act{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:10px}
.hh .kbd{margin-left:auto;color:var(--muted);font-size:12px}
.hh kbd{padding:1px 6px;border:1px solid var(--line2);border-bottom-width:2px;border-radius:5px;background:var(--raised);font:11.5px var(--mono)}
.hh .stat{display:inline-flex;align-items:center;gap:7px;color:var(--muted)}
.hh .stat.ok{color:var(--ok)}
.hh .spin{width:15px;height:15px;border:2px solid var(--line2);border-top-color:var(--acc);border-radius:50%;animation:hhspin .8s linear infinite}
@keyframes hhspin{to{transform:rotate(360deg)}}
.hh .alert{display:flex;gap:10px;margin-top:10px;padding:10px 12px;color:var(--err);background:var(--err-bg);border:1px solid color-mix(in srgb,var(--err) 35%,transparent);border-radius:9px}
.hh .alert svg{margin-top:2px}.hh .alert b{display:block;color:var(--text)}
.hh .alert pre{margin:2px 0 0;white-space:pre-wrap;word-break:break-word;font:12.5px/1.5 var(--mono)}
.hh .alert p{margin:4px 0 0;color:var(--text)}
.hh .sum{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.hh .chips{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:1;min-width:0}
.hh .chip{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;color:var(--muted);background:var(--raised);border:1px solid var(--line);border-radius:6px;font-size:12px;max-width:100%}
.hh .chip.h{color:var(--text);font-family:var(--mono)}.hh .chip.warn{color:var(--warn);border-color:color-mix(in srgb,var(--warn) 40%,transparent)}

/* khu xem JSON + tìm kiếm */
.hh .main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 340px;gap:12px}
.hh .view{position:relative;display:flex;flex-direction:column;min-height:0;min-width:0;border:1px solid var(--line);border-radius:12px;background:var(--panel);overflow:hidden}
.hh .vbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-bottom:1px solid var(--line)}
.hh .tabs{display:flex;gap:2px;padding:2px;background:var(--bg);border:1px solid var(--line);border-radius:9px}
.hh .tabs:empty{display:none}
.hh .sel{height:32px;max-width:280px;padding:0 28px 0 10px;color:var(--text);background:var(--raised);border:1px solid var(--line2);border-radius:8px;font:600 13px ${UI};cursor:pointer}
.hh .tabs button{height:26px;padding:0 11px;color:var(--muted);background:none;border:0;border-radius:7px;font:600 12.5px ${UI};cursor:pointer}
.hh .tabs button:hover{color:var(--text)}.hh .tabs button.on{color:var(--text);background:var(--raised);box-shadow:inset 0 0 0 1px var(--line2)}
.hh .sp{flex:1}.hh .fs{min-width:34px;text-align:center;color:var(--muted);font:12px var(--mono)}
.hh .view.busy .vbar::after{content:"";position:absolute;left:0;top:0;height:2px;width:35%;background:var(--acc);animation:hhbar 1.1s ease-in-out infinite}
@keyframes hhbar{0%{left:-35%}100%{left:100%}}
.hh .crumb{display:flex;align-items:center;gap:4px;min-height:36px;padding:5px 10px;border-bottom:1px solid var(--line);background:var(--raised);overflow:hidden}
.hh .crumb .segs{display:flex;align-items:center;gap:2px;flex:1;min-width:0;overflow-x:auto;white-space:nowrap;scrollbar-width:none}
.hh .crumb .ln{flex:none;margin-right:6px;padding:1px 8px;color:var(--acc);background:color-mix(in srgb,var(--acc) 14%,transparent);border-radius:6px;font:600 12px var(--mono)}
.hh .seg{padding:2px 7px;color:var(--text);background:none;border:0;border-radius:6px;font:600 12.5px var(--mono);cursor:pointer}
.hh .seg:hover{background:var(--hover)}.hh .segs svg{color:var(--muted);width:12px;height:12px}
.hh .crumb .none{color:var(--muted);font-size:12.5px}
.hh .wrap{position:relative;flex:1;min-height:0}
.hh .vp{position:absolute;inset:0;overflow:auto;font:var(--fs,13px)/var(--rh,21px) var(--mono);scrollbar-color:var(--line2) transparent}
.hh .space{position:relative}.hh .layer{position:absolute;left:0;top:0;right:0}
.hh .r{position:absolute;left:0;display:flex;height:var(--rh);white-space:pre}
.hh .r:hover{background:color-mix(in srgb,var(--text) 5%,transparent)}
.hh .r.m{background:var(--hit)}.hh .r.s{background:var(--sel)}.hh .r.a{background:var(--act)}
.hh .g{position:sticky;left:0;z-index:1;flex:none;width:var(--g,56px);padding-right:10px;text-align:right;color:var(--muted);background:var(--panel);border-right:1px solid var(--line);user-select:none;font-size:.92em}
.hh .r.s .g,.hh .r.a .g{color:var(--text);box-shadow:inset 3px 0 0 var(--acc)}
.hh .r.m:not(.a) .g{box-shadow:inset 3px 0 0 var(--warn)}
.hh .c{flex:none;padding:0 12px;color:var(--text)}
.hh .ig{display:inline-block;height:var(--rh);vertical-align:top;background-image:repeating-linear-gradient(90deg,var(--guide) 0 1px,transparent 1px 2ch)}
.hh .stk{position:absolute;left:0;top:0;overflow:hidden;pointer-events:none;z-index:3}
.hh .stk>div{background:var(--raised);border-bottom:1px solid var(--line2);box-shadow:0 8px 14px -8px rgba(0,0,0,.45);font:var(--fs,13px)/var(--rh,21px) var(--mono);pointer-events:auto}
.hh .stk .g{background:var(--raised)}
.hh .p{display:flex;height:var(--rh);white-space:pre;cursor:pointer}.hh .p:hover{background:var(--hover)}
.hh i{font-style:normal}.hh .k{color:var(--k)}.hh .s{color:var(--s)}.hh .n{color:var(--n)}.hh .b{color:var(--b)}.hh .z{color:var(--z);font-style:italic}.hh .pn{color:var(--pn)}
.hh .empty{position:absolute;inset:0;z-index:4;display:grid;place-items:center;padding:24px;background:var(--panel)}
.hh .empty div{max-width:440px}.hh .empty h2{margin:0 0 8px;font-size:16px}
.hh .empty ol{margin:0;padding-left:20px;color:var(--muted)}.hh .empty li{margin:5px 0}.hh .empty li b{color:var(--text)}

.hh aside{display:flex;flex-direction:column;min-height:0;border:1px solid var(--line);border-radius:12px;background:var(--panel);padding:12px}
.hh aside h3{margin:0 0 8px;font-size:14px;font-weight:650;display:flex;justify-content:space-between;align-items:center}
.hh aside h3 span{color:var(--muted);font-weight:400;font-size:12px}
.hh .find{position:relative}.hh .find>svg{position:absolute;left:10px;top:9px;color:var(--muted)}
.hh .find input{width:100%;height:34px;padding:0 32px 0 32px;color:var(--text);background:var(--bg);border:1px solid var(--line2);border-radius:9px;font:14px ${UI}}
.hh .find .x{position:absolute;right:4px;top:4px;width:26px;height:26px;display:grid;place-items:center;color:var(--muted);background:none;border:0;border-radius:6px;cursor:pointer}
.hh .find .x:hover{background:var(--hover);color:var(--text)}
.hh .srow{display:flex;align-items:center;gap:6px;margin:10px 0 8px}.hh .srow span{flex:1;color:var(--muted);font-size:12.5px}
.hh .list{flex:1;min-height:60px;overflow:auto;display:grid;align-content:start;gap:5px;padding-top:8px;border-top:1px solid var(--line);scrollbar-color:var(--line2) transparent}
.hh .it{display:block;width:100%;text-align:left;padding:7px 9px;color:var(--text);background:var(--raised);border:1px solid transparent;border-radius:8px;cursor:pointer}
.hh .it:hover{background:var(--hover)}.hh .it.on{border-color:var(--acc);background:var(--sel)}
.hh .it small{display:block;margin-bottom:2px;color:var(--muted);font:11.5px var(--mono);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hh .it code{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12.5px var(--mono)}
.hh .note{color:var(--muted);font-size:12.5px;padding:2px 2px 6px}
.hh .pdfm{position:fixed;inset:0;z-index:30;display:grid;place-items:center;padding:3vh 3vw;background:rgba(0,0,0,.6)}
.hh .pdfbox{display:flex;flex-direction:column;width:min(1100px,100%);height:100%;overflow:hidden;background:var(--panel);border:1px solid var(--line2);border-radius:12px;box-shadow:0 20px 60px rgba(0,0,0,.5)}
.hh .pdfbar{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--line)}
.hh .pdfbar b{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.hh .pdfbody{position:relative;flex:1;min-height:0;background:var(--raised)}
.hh .pdfbody iframe{position:absolute;inset:0;width:100%;height:100%;border:0}
.hh .pdfmsg{position:absolute;inset:0;display:grid;place-items:center;padding:24px;text-align:center;color:var(--muted);background:var(--raised)}
.hh .pdfmsg.err{color:var(--err)}
.hh .toast{position:fixed;left:50%;bottom:22px;z-index:20;transform:translateX(-50%);padding:8px 14px;color:var(--text);background:var(--raised);border:1px solid var(--line2);border-radius:999px;box-shadow:0 10px 30px rgba(0,0,0,.35);font-size:13px}

@media (max-width:1000px){
  .hh{height:auto;min-height:100vh}.hh .main{display:block}
  .hh .view{height:68vh;margin-bottom:12px}.hh aside{max-height:60vh}.hh .kbd{display:none}
}
@media (prefers-reduced-motion:reduce){.hh .spin,.hh .view.busy .vbar::after{animation:none}}
`;

const I = {
  sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  up: '<svg viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg>',
  down: '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>',
  chev: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11m-5-4 5 5 5-5M5 20h14"/></svg>',
  paste: '<svg viewBox="0 0 24 24"><rect x="6" y="5" width="12" height="16" rx="2"/><path d="M9 5a3 3 0 0 1 6 0M9.5 12h5M9.5 16h5"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>',
  file: '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5"/></svg>',
  eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  play: '<svg viewBox="0 0 24 24"><path d="M7 5v14l11-7z"/></svg>',
};

const fmtBytes = n => n < 1048576 ? (n / 1024).toFixed(0) + ' KB' : (n / 1048576).toFixed(1).replace('.', ',') + ' MB';
function tokenExpiry(token) {
  try {
    const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return p.exp ? p.exp * 1000 : 0;
  } catch { return 0; }
}
function hintFor(msg) {
  if (/HTTP (401|403)/.test(msg)) return 'Token đã hết hạn hoặc không đủ quyền. Copy lại lệnh cURL mới từ DevTools rồi dán lại.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) return 'Không kết nối được tới máy chủ. Kiểm tra mạng/VPN, hoặc máy chủ chưa cho phép trang này gọi (CORS).';
  if (/Không đọc được JSON/.test(msg)) return 'Máy chủ trả về nội dung không phải JSON. Kiểm tra lại URL.';
  return '';
}

function mount(root) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  root.innerHTML = `
  <div class="hh" id="app">
    <header class="top">
      <div class="brand">
        <div class="mark" aria-hidden="true">{ }</div>
        <div><h1>Đọc biểu mẫu chỉ xem cực hay</h1><p class="sub">Phiếu xuất nhập kho hoặc dữ liệu hơn 10.000 dòng JSON có thể không xem được.</p></div>
      </div>
      <button class="btn ico" id="theme" title="Đổi giao diện sáng / tối" aria-label="Đổi giao diện sáng / tối"></button>
    </header>

    <section class="src">
      <div id="srcFull">
        <div class="lab"><label for="req">Nguồn dữ liệu</label><span>DevTools › Network › chuột phải request › Copy › Copy as cURL (bash)</span></div>
        <textarea id="req" spellcheck="false" placeholder="Dán lệnh cURL (đã có sẵn URL và token) hoặc chỉ dán URL."></textarea>
        <div class="act">
          <button class="btn primary" id="go">${I.play}Lấy dữ liệu</button>
          <button class="btn" id="paste">${I.paste}Dán từ clipboard</button>
          <button class="btn" id="local" title="Mở file .gz hoặc .json đã tải về máy (hoặc kéo thả vào khung xem)">${I.file}Tải file local</button>
          <input type="file" id="file" accept=".gz,.json,application/json,application/gzip" hidden>
          <span class="stat" id="status" role="status" aria-live="polite"></span>
          <span class="kbd"><kbd>Ctrl</kbd> + <kbd>Enter</kbd> để lấy dữ liệu</span>
        </div>
        <div class="alert" id="alert" role="alert" hidden>${I.alert}<div><b id="alertT"></b><pre id="alertD"></pre><p id="alertH"></p></div></div>
      </div>
      <div class="sum" id="srcSum" hidden>
        <div class="chips" id="chips"></div>
        <button class="btn" id="reload">${I.refresh}Tải lại</button>
        <button class="btn" id="edit">${I.edit}Sửa nguồn</button>
      </div>
    </section>

    <div class="main">
      <section class="view" id="view">
        <div class="vbar">
          <div class="tabs" id="tabs" role="tablist"></div>
          <button class="btn" id="viewBtn" title="Xem phiếu in (PDF) như trên phần mềm" hidden>${I.eye}Xem phiếu</button>
          <select class="sel" id="pick" aria-label="Chọn phiếu" hidden></select>
          <span class="chip" id="m1" hidden></span><span class="chip" id="m2" hidden></span>
          <span class="sp"></span>
          <button class="btn ico" id="fm" title="Giảm cỡ chữ" aria-label="Giảm cỡ chữ">A−</button>
          <span class="fs" id="fsv">13px</span>
          <button class="btn ico" id="fp" title="Tăng cỡ chữ" aria-label="Tăng cỡ chữ">A+</button>
          <button class="btn" id="dl" disabled>${I.download}Tải .json</button>
        </div>
        <div class="crumb" id="crumb"><span class="none">Bấm vào một dòng để xem đường dẫn của nó.</span></div>
        <div class="wrap">
          <div class="vp" id="vp" tabindex="0" aria-label="Nội dung JSON"><div class="space" id="space"><div class="layer" id="layer"></div></div></div>
          <div class="stk" id="stk"><div id="stkIn"></div></div>
          <div class="empty" id="empty"><div>
            <h2>Chưa có dữ liệu</h2>
            <ol><li>Mở trang HIS, nhấn <b>F12</b> rồi chọn tab <b>Network</b>.</li><li>Chuột phải vào request báo cáo, chọn <b>Copy › Copy as cURL (bash)</b>.</li><li>Dán vào ô nguồn dữ liệu ở trên và bấm <b>Lấy dữ liệu</b>.</li></ol>
          </div></div>
        </div>
      </section>

      <aside>
        <h3>Tìm kiếm <span><kbd>Ctrl</kbd> + <kbd>F</kbd></span></h3>
        <div class="find">${I.search}<input id="q" placeholder="Tìm trong JSON..." autocomplete="off" aria-label="Tìm trong JSON"><button class="x" id="clr" title="Xóa" aria-label="Xóa từ khóa" hidden>${I.x}</button></div>
        <div class="srow"><span id="cnt">Nhập từ khóa để tìm</span>
          <button class="btn ico sm" id="prev" title="Kết quả trước (Shift + Enter)" aria-label="Kết quả trước">${I.up}</button>
          <button class="btn ico sm" id="next" title="Kết quả sau (Enter)" aria-label="Kết quả sau">${I.down}</button></div>
        <div class="list" id="list"><div class="note">Tìm không phân biệt hoa thường và dấu. Nhiều từ: dòng phải chứa tất cả các từ.</div></div>
      </aside>
    </div>
    <div class="pdfm" id="pdfm" role="dialog" aria-modal="true" aria-label="Xem phiếu" hidden>
      <div class="pdfbox">
        <div class="pdfbar"><b id="pdfT">Phiếu</b><span class="sp"></span>
          <button class="btn sm" id="pdfTab">Mở tab mới</button><button class="btn sm" id="pdfDl">${I.download}Tải PDF</button>
          <button class="btn ico sm" id="pdfX" title="Đóng (Esc)" aria-label="Đóng">${I.x}</button></div>
        <div class="pdfbody"><iframe id="pdfF" title="Phiếu"></iframe><div class="pdfmsg" id="pdfMsg"></div></div>
      </div>
    </div>
    <div class="toast" id="toast" hidden></div>
  </div>`;
  const $ = id => root.querySelector('#' + id);
  const el = {};
  for (const id of ['app', 'theme', 'srcFull', 'req', 'go', 'paste', 'status', 'alert', 'alertT', 'alertD', 'alertH', 'srcSum', 'chips', 'reload', 'edit', 'local', 'file', 'pick', 'viewBtn', 'pdfm', 'pdfT', 'pdfTab', 'pdfDl', 'pdfX', 'pdfF', 'pdfMsg', 'view', 'tabs', 'm1', 'm2', 'fm', 'fp', 'fsv', 'dl', 'crumb', 'vp', 'space', 'layer', 'stk', 'stkIn', 'empty', 'q', 'clr', 'cnt', 'prev', 'next', 'list', 'toast']) el[id] = $(id);

  const S = { texts: {}, tab: 'data', lines: [], tree: null, nl: null, matches: [], matchSet: new Set(), cur: -1, selected: -1, fs: 13, rh: 21, cw: 8, name: 'data', renderKey: '', pathText: '', width: 400 };

  /* --- giao diện sáng / tối --- */
  const isDark = () => getComputedStyle(el.app).colorScheme.startsWith('dark');
  const themeIcon = () => { el.theme.innerHTML = isDark() ? I.sun : I.moon; };
  try { const t = localStorage.getItem('hh-theme'); if (t) el.app.dataset.theme = t; } catch { }
  themeIcon();
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', themeIcon);
  el.theme.addEventListener('click', () => {
    const t = isDark() ? 'light' : 'dark';
    el.app.dataset.theme = t; themeIcon();
    document.documentElement.style.background = t === 'dark' ? '#0d1216' : '#f1f4f3';
    try { localStorage.setItem('hh-theme', t); } catch { }
  });
  const syncPageBg = () => { document.documentElement.style.background = getComputedStyle(el.app).backgroundColor; };
  syncPageBg(); new MutationObserver(syncPageBg).observe(el.app, { attributes: true });
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => setTimeout(syncPageBg, 0));

  let toastTimer = 0;
  function toast(msg) {
    el.toast.textContent = msg; el.toast.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.toast.hidden = true; }, 1800);
  }

  /* --- kích thước chữ --- */
  function applyFont() {
    S.rh = Math.round(S.fs * 1.65);
    el.app.style.setProperty('--fs', S.fs + 'px');
    el.app.style.setProperty('--rh', S.rh + 'px');
    el.fsv.textContent = S.fs + 'px';
    const probe = document.createElement('span');
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font:${S.fs}px ${MONO}`;
    probe.textContent = 'x'.repeat(100);
    document.body.appendChild(probe);
    S.cw = probe.getBoundingClientRect().width / 100 || 8;
    probe.remove();
    sizeSpace(); render(true);
  }
  function sizeSpace() {
    let max = 0;
    for (const l of S.lines) { const len = l.length > MAX_LINE ? MAX_LINE + 60 : l.length; if (len > max) max = len; }
    const g = Math.max(GUTTER, Math.ceil(String(S.lines.length).length * S.cw + 24));
    el.app.style.setProperty('--g', g + 'px');
    S.width = Math.ceil(g + 24 + max * S.cw);
    el.space.style.height = S.lines.length * S.rh + 'px';
    el.space.style.width = S.width + 'px';
  }

  /* --- vẽ các dòng đang nhìn thấy --- */
  const rowHtml = i => {
    const cls = 'r' + (S.matchSet.has(i) ? ' m' : '') + (i === (S.matches[S.cur] ?? -1) ? ' a' : '') + (i === S.selected ? ' s' : '');
    return `<div class="${cls}" data-i="${i}" style="top:${i * S.rh}px;width:${S.width}px"><div class="g">${i + 1}</div><div class="c">${highlight(S.lines[i])}</div></div>`;
  };
  function render(force) {
    const n = S.lines.length, top = el.vp.scrollTop, h = el.vp.clientHeight;
    const s = Math.max(0, Math.floor(top / S.rh) - 15), e = Math.min(n, Math.ceil((top + h) / S.rh) + 15);
    const key = s + ':' + e;
    if (force || key !== S.renderKey) {
      S.renderKey = key;
      let html = '';
      for (let i = s; i < e; i++) html += rowHtml(i);
      el.layer.innerHTML = html;
    }
    updateSticky();
  }

  /* --- ghim object cha (giống sticky scroll của VS Code) --- */
  function updateSticky() {
    const n = S.lines.length, top = el.vp.scrollTop;
    let chain = [];
    if (n && top > 2) {
      const first = Math.min(n - 1, Math.floor(top / S.rh));
      const c1 = chainOf(S.tree, first);
      const under = Math.min(n - 1, Math.floor((top + Math.min(c1.length, 6) * S.rh) / S.rh));
      chain = chainOf(S.tree, under).slice(-6);
    }
    const key = chain.join(',');
    if (key !== S.stkKey) {
      S.stkKey = key;
      el.stkIn.innerHTML = chain.map(i => `<div class="p" data-i="${i}" title="Bấm để tới dòng này"><div class="g">${i + 1}</div><div class="c">${highlight(S.lines[i])}</div></div>`).join('');
      el.stkIn.style.width = S.width + 'px';
    }
    el.stk.style.width = el.vp.clientWidth + 'px';
    el.stkIn.style.transform = `translateX(${-el.vp.scrollLeft}px)`;
  }

  /* --- chọn dòng / đường dẫn --- */
  function setPath(i) {
    if (i < 0 || !S.tree) { S.pathText = ''; el.crumb.innerHTML = '<span class="none">Bấm vào một dòng để xem đường dẫn của nó.</span>'; return; }
    const o = S.tree.opener[i] >= 0 ? S.tree.opener[i] : i;
    const segs = [];
    for (const k of [...chainOf(S.tree, o), o]) {
      const m = S.lines[k].match(KEY);
      const label = m ? m[1] : S.tree.idx[k] >= 0 ? '[' + S.tree.idx[k] + ']' : null;
      if (label !== null) segs.push(`<button class="seg" data-k="${k}">${esc(label)}</button>`);
    }
    S.pathText = pathOf(S.lines, S.tree, i);
    el.crumb.innerHTML = `<span class="ln">Dòng ${i + 1}</span><div class="segs">${segs.join(I.chev) || '<span class="none">(gốc)</span>'}</div><button class="btn sm" id="cp" title="Sao chép đường dẫn">${I.copy}Sao chép</button>`;
  }
  function scrollToLine(i) {
    el.vp.scrollTop = Math.max(0, i * S.rh - (el.vp.clientHeight - S.rh) / 2);
    render(true);
  }
  function select(i, jump) {
    S.selected = i; setPath(i);
    if (jump) scrollToLine(i); else render(true);
  }

  /* --- tìm kiếm --- */
  function runSearch() {
    const term = norm(el.q.value);
    el.clr.hidden = !el.q.value;
    S.matches = []; S.cur = -1;
    if (term && S.lines.length) {
      S.nl ||= S.lines.map(norm);
      const words = term.split(' ');
      for (let i = 0; i < S.nl.length; i++) {
        const l = S.nl[i];
        if (l.includes(term) || (words.length > 1 && words.every(w => l.includes(w)))) S.matches.push(i);
      }
      if (S.matches.length) S.cur = 0;
    }
    S.matchSet = new Set(S.matches);
    renderList();
    if (S.cur >= 0) goMatch(0); else render(true);
  }
  function renderList() {
    const m = S.matches, hasQ = !!el.q.value.trim();
    el.prev.disabled = el.next.disabled = !m.length;
    if (!hasQ) { el.cnt.textContent = 'Nhập từ khóa để tìm'; el.list.innerHTML = '<div class="note">Tìm không phân biệt hoa thường và dấu. Nhiều từ: dòng phải chứa tất cả các từ.</div>'; return; }
    if (!S.lines.length) { el.cnt.textContent = 'Chưa có dữ liệu'; el.list.innerHTML = ''; return; }
    if (!m.length) { el.cnt.textContent = 'Không có kết quả'; el.list.innerHTML = '<div class="note">Không tìm thấy. Thử từ khóa ngắn hơn.</div>'; return; }
    el.cnt.textContent = `${(S.cur + 1).toLocaleString('vi-VN')} / ${m.length.toLocaleString('vi-VN')} kết quả`;
    const a = Math.max(0, S.cur - 50), b = Math.min(m.length, a + 100);
    let html = m.length > 100 ? `<div class="note">Hiển thị 100 trong ${m.length.toLocaleString('vi-VN')} kết quả quanh mục đang chọn. Dùng nút lên/xuống để đi tiếp.</div>` : '';
    for (let k = a; k < b; k++) {
      const i = m[k];
      html += `<button class="it${k === S.cur ? ' on' : ''}" data-k="${k}"><small>Dòng ${i + 1}: ${esc(pathOf(S.lines, S.tree, i))}</small><code>${esc(S.lines[i].trim().slice(0, 140))}</code></button>`;
    }
    el.list.innerHTML = html;
    const on = el.list.querySelector('.on'); if (on) on.scrollIntoView({ block: 'nearest' });
  }
  function goMatch(k) {
    const m = S.matches; if (!m.length) return;
    S.cur = (k + m.length) % m.length;
    S.selected = m[S.cur]; setPath(S.selected);
    renderList(); scrollToLine(S.selected);
  }

  /* --- nạp văn bản JSON --- */
  function setText(text) {
    S.lines = text ? text.split('\n') : [];
    S.tree = buildTree(S.lines); S.nl = null; S.selected = -1; S.stkKey = null;
    el.vp.scrollTop = 0; el.vp.scrollLeft = 0;
    sizeSpace(); setPath(-1);
    el.dl.disabled = !text;
    el.empty.hidden = S.lines.length > 0;
    el.m1.hidden = el.m2.hidden = !text;
    if (text) { el.m1.textContent = S.lines.length.toLocaleString('vi-VN') + ' dòng'; el.m2.textContent = fmtBytes(text.length); }
    if (el.q.value.trim()) runSearch(); else { S.matches = []; S.matchSet = new Set(); S.cur = -1; renderList(); render(true); }
  }
  function showTab(tab) {
    S.tab = tab; updateViewBtn(); setText(S.texts[tab] || '');
    el.tabs.querySelectorAll('button').forEach(b => { const on = b.dataset.t === tab; b.classList.toggle('on', on); b.setAttribute('aria-selected', on); });
  }

  /* --- trạng thái / lỗi / thu gọn nguồn --- */
  function setStatus(kind, msg) {
    el.status.className = 'stat' + (kind === 'ok' ? ' ok' : '');
    el.status.innerHTML = kind === 'busy' ? `<span class="spin"></span>${esc(msg)}` : kind === 'ok' ? I.check + esc(msg) : esc(msg || '');
    el.view.classList.toggle('busy', kind === 'busy');
    el.alert.hidden = true;
  }
  function setError(title, detail) {
    setStatus('idle', '');
    el.alertT.textContent = title; el.alertD.textContent = detail || '';
    const h = hintFor(detail || '');
    el.alertH.textContent = h; el.alertH.hidden = !h; el.alertD.hidden = !detail;
    el.alert.hidden = false;
  }
  function setCollapsed(on) { el.srcFull.hidden = on; el.srcSum.hidden = !on; }
  function showSummary(q, origin) {
    const exp = tokenExpiry(q.token);
    let tok = '';
    if (exp) {
      const d = new Date(exp), ok = exp > Date.now();
      tok = `<span class="chip${ok ? '' : ' warn'}">${ok ? 'Token còn hạn đến ' + d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }) : 'Token đã hết hạn, hãy dán cURL mới'}</span>`;
    }
    el.chips.innerHTML = `<span class="chip h">${esc(new URL(origin).host)}</span><span class="chip h">${esc(S.name)}</span>${tok}`;
  }

  /* --- tải dữ liệu của 1 phiếu trong danh sách (có nhớ để chuyển qua lại không phải tải lại) --- */
  async function loadForm(idx) {
    const f = S.forms[idx];
    let text = S.cache[idx];
    if (!text) {
      setStatus('busy', S.forms.length > 1 ? `Đang tải phiếu ${idx + 1}/${S.forms.length}...` : 'Đang tải file dữ liệu (fileDuLieu)...');
      const url = S.ctx.origin + FILES_PATH + f.file.replace(/^\/+/, '');
      text = S.cache[idx] = (await decode(await httpGet(url, S.ctx.q.token))).text;
    }
    S.texts.data = text; S.formIdx = idx; el.pick.value = String(idx);
    S.dlName = S.forms.length > 1 || f.label ? (f.label || '').replace(/[\\/:*?"<>|]+/g, '_').trim().slice(0, 80) : '';
    el.tabs.innerHTML = '<button role="tab" data-t="data">Dữ liệu</button><button role="tab" data-t="meta">Thông tin phiếu</button>';
    showTab('data');
  }

  /* --- xem phiếu in (PDF) của phiếu đang chọn --- */
  const curForm = () => (S.forms && S.forms[S.formIdx]) || null;
  function updateViewBtn() { const f = curForm(); el.viewBtn.hidden = !(f && (f.pdf || f.doc)); }
  function closePdf() { el.pdfm.hidden = true; el.pdfF.src = 'about:blank'; }
  function pdfMsg(text, err) { el.pdfMsg.textContent = text || ''; el.pdfMsg.hidden = !text; el.pdfMsg.classList.toggle('err', !!err); }
  const fetchFormFile = path => httpGet(S.ctx.origin + FILES_PATH + path.replace(/^\/+/, ''), S.ctx.q.token);
  async function viewForm() {
    const f = curForm(); if (!f) return;
    const idx = S.formIdx, title = f.label || S.name;
    if (!f.pdf) {                       // không có PDF: tải bản Word
      try {
        toast('Đang tải file Word...');
        const url = URL.createObjectURL(new Blob([await fetchFormFile(f.doc)]));
        const a = Object.assign(document.createElement('a'), { href: url, download: title.replace(/[\\/:*?"<>|]+/g, '_') + '.docx' });
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      } catch (e) { toast('Không tải được file: ' + e.message.split('\n')[0]); }
      return;
    }
    el.pdfT.textContent = title; el.pdfm.hidden = false;
    let url = S.pdfCache[idx];
    if (!url) {
      pdfMsg('Đang tải phiếu...'); el.pdfF.src = 'about:blank';
      try {
        const buf = await fetchFormFile(f.pdf);
        if (new TextDecoder().decode(new Uint8Array(buf, 0, 4)) !== '%PDF') throw Error('File trả về không phải PDF.');
        url = S.pdfCache[idx] = URL.createObjectURL(new Blob([buf], { type: 'application/pdf' }));
      } catch (e) { return pdfMsg('Không tải được phiếu: ' + e.message, true); }
    }
    if (S.formIdx !== idx || el.pdfm.hidden) return;
    pdfMsg(''); el.pdfF.src = url; S.pdfUrl = url; S.pdfName = title;
  }

  /* --- mở file .gz / .json có sẵn trong máy --- */
  async function loadLocal(file) {
    if (!file) return;
    setCollapsed(false); setStatus('busy', `Đang đọc ${file.name}...`);
    try {
      const r = await decode(await file.arrayBuffer());
      S.texts = { data: r.text }; S.forms = []; updateViewBtn(); S.name = file.name.replace(/\.(gz|json)$/i, ''); S.dlName = '';
      el.pick.hidden = true;
      el.tabs.innerHTML = '<button role="tab" data-t="data">Dữ liệu</button>';
      showTab('data');
      setStatus('ok', `Đã mở ${file.name}: ${S.lines.length.toLocaleString('vi-VN')} dòng`);
    } catch (e) { setError('Không đọc được file', e.message); }
    finally { el.view.classList.remove('busy'); }
  }

  /* --- lấy dữ liệu: gọi API, nếu có fileDuLieu thì tải tiếp file dữ liệu --- */
  async function run() {
    const q = parseRequest(el.req.value);
    if (!q.url) { setCollapsed(false); return setError('Chưa có URL', 'Hãy dán URL hoặc lệnh cURL (bash) từ DevTools > Network.'); }
    let origin; try { origin = new URL(q.url).origin; } catch { return setError('URL không hợp lệ', q.url.slice(0, 200)); }
    if (BLOCKED_ORIGINS.includes(origin)) return setError('Dự án này chưa được tra cứu rồi hihi', '');
    if (!q.token) return setError('Thiếu token', 'Hãy dán lệnh "Copy as cURL (bash)" (có sẵn token), hoặc URL kèm dòng Bearer <token>.');
    el.go.disabled = el.reload.disabled = true;
    try {
      S.name = (new URL(q.url).pathname.split('/').pop() || 'data').replace(/\.(gz|json)$/i, '');
      setStatus('busy', 'Đang gọi API...');
      const first = await decode(await httpGet(q.url, q.token), true);
      Object.values(S.pdfCache || {}).forEach(u => URL.revokeObjectURL(u));
      S.texts = {}; S.dlName = ''; S.forms = []; S.pdfCache = {}; el.tabs.innerHTML = '';
      const forms = first.files.length ? first.files : first.file ? [{ file: first.file, label: '' }] : [];
      if (forms.length) {
        S.texts.meta = first.text; S.forms = forms; S.cache = {}; S.ctx = { q, origin };
        el.pick.innerHTML = forms.map((f, i) => `<option value="${i}">${esc(forms.length > 1 ? `${i + 1}. ` : '')}${esc(f.label || S.name)}</option>`).join('');
        el.pick.hidden = forms.length < 2;
        try {
          await loadForm(0);
          setStatus('ok', `Đã tải ${S.lines.length.toLocaleString('vi-VN')} dòng` + (forms.length > 1 ? ` (phiếu 1/${forms.length})` : ''));
          showSummary(q, origin); setCollapsed(true);
        } catch (e) {
          el.tabs.innerHTML = '<button role="tab" data-t="meta">Thông tin phiếu</button>';
          showTab('meta');
          setError('Không tải được file dữ liệu', e.message + '\n(Đang hiển thị thông tin phiếu.)');
        }
      } else {
        S.texts.data = first.text; S.forms = []; el.pick.hidden = true;
        el.tabs.innerHTML = '<button role="tab" data-t="data">Dữ liệu</button>';
        showTab('data');
        setStatus('ok', `Đã tải ${S.lines.length.toLocaleString('vi-VN')} dòng`);
        showSummary(q, origin); setCollapsed(true);
      }
    } catch (e) {
      setError('Không lấy được dữ liệu', e.message);
    } finally { el.go.disabled = el.reload.disabled = false; el.view.classList.remove('busy'); }
  }

  async function copy(text, okMsg) {
    try { await navigator.clipboard.writeText(text); toast(okMsg); }
    catch { const t = Object.assign(document.createElement('textarea'), { value: text }); document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove(); toast(okMsg); }
  }

  /* --- sự kiện --- */
  let raf = 0, timer = 0;
  el.vp.addEventListener('scroll', () => { raf ||= requestAnimationFrame(() => { raf = 0; render(false); }); }, { passive: true });
  el.vp.addEventListener('click', e => { const r = e.target.closest('.r'); if (r) select(+r.dataset.i, false); });
  el.stk.addEventListener('click', e => { const r = e.target.closest('.p'); if (r) select(+r.dataset.i, true); });
  el.crumb.addEventListener('click', e => {
    const seg = e.target.closest('.seg'); if (seg) return select(+seg.dataset.k, true);
    if (e.target.closest('#cp') && S.pathText) copy(S.pathText, 'Đã sao chép đường dẫn');
  });
  el.go.addEventListener('click', run);
  el.local.addEventListener('click', () => el.file.click());
  el.file.addEventListener('change', () => { loadLocal(el.file.files[0]); el.file.value = ''; });
  el.view.addEventListener('dragover', e => e.preventDefault());
  el.view.addEventListener('drop', e => { e.preventDefault(); loadLocal(e.dataTransfer.files[0]); });
  el.pick.addEventListener('change', async () => {
    el.go.disabled = el.reload.disabled = el.pick.disabled = true;
    try { await loadForm(+el.pick.value); setStatus('ok', `Đã tải ${S.lines.length.toLocaleString('vi-VN')} dòng (phiếu ${S.formIdx + 1}/${S.forms.length})`); }
    catch (e) { el.pick.value = String(S.formIdx); setError('Không tải được phiếu này', e.message); }
    finally { el.go.disabled = el.reload.disabled = el.pick.disabled = false; el.view.classList.remove('busy'); }
  });
  el.reload.addEventListener('click', run);
  el.edit.addEventListener('click', () => { setCollapsed(false); el.req.focus(); });
  el.paste.addEventListener('click', async () => {
    try { el.req.value = await navigator.clipboard.readText(); el.req.focus(); }
    catch { toast('Trình duyệt chưa cho phép đọc clipboard, hãy dán bằng Ctrl + V'); el.req.focus(); }
  });
  el.req.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });
  el.q.addEventListener('input', () => { clearTimeout(timer); S.pending = true; el.clr.hidden = !el.q.value; timer = setTimeout(() => { S.pending = false; runSearch(); }, 150); });
  el.q.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); if (S.pending) { clearTimeout(timer); S.pending = false; runSearch(); } else goMatch(S.cur + (e.shiftKey ? -1 : 1)); }
    else if (e.key === 'Escape') { el.q.value = ''; runSearch(); el.q.blur(); }
  });
  el.clr.addEventListener('click', () => { el.q.value = ''; runSearch(); el.q.focus(); });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !el.pdfm.hidden) { closePdf(); return; }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f' && S.lines.length) { e.preventDefault(); el.q.focus(); el.q.select(); }
  });
  el.next.addEventListener('click', () => goMatch(S.cur + 1));
  el.prev.addEventListener('click', () => goMatch(S.cur - 1));
  el.list.addEventListener('click', e => { const b = e.target.closest('.it'); if (b) goMatch(+b.dataset.k); });
  el.viewBtn.addEventListener('click', viewForm);
  el.pdfX.addEventListener('click', closePdf);
  el.pdfm.addEventListener('click', e => { if (e.target === el.pdfm) closePdf(); });
  el.pdfTab.addEventListener('click', () => { if (S.pdfUrl) window.open(S.pdfUrl, '_blank'); });
  el.pdfDl.addEventListener('click', () => {
    if (!S.pdfUrl) return;
    const a = Object.assign(document.createElement('a'), { href: S.pdfUrl, download: (S.pdfName || 'phieu').replace(/[\\/:*?"<>|]+/g, '_') + '.pdf' });
    document.body.appendChild(a); a.click(); a.remove();
  });
  el.tabs.addEventListener('click', e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.t); });
  el.fm.addEventListener('click', () => { S.fs = Math.max(9, S.fs - 1); applyFont(); });
  el.fp.addEventListener('click', () => { S.fs = Math.min(24, S.fs + 1); applyFont(); });
  el.dl.addEventListener('click', () => {
    const text = S.texts[S.tab]; if (!text) return;
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `${S.dlName || S.name}${S.tab === 'meta' ? '-thongtin' : ''}.json` });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  new ResizeObserver(() => render(true)).observe(el.vp);
  renderList();
  applyFont();
}

mount(document.getElementById('root'));
