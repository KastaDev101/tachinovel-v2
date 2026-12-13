/** Styles of the ero-taste chunk (For You row extras, Your Taste rows and strength bars), added once. */
const STYLE = `
.tn-ty-pick .why{color:var(--label-2)}
.tn-ty-hint{display:flex;align-items:center;gap:14px;margin:0 var(--eh-g,20px);padding:16px;border-radius:16px;background:var(--eh-card,var(--bg-2,#1c1c1e));color:var(--label);text-align:left}
.tn-ty-hint .ic{flex:none;width:44px;height:44px;border-radius:22px;display:grid;place-items:center;background:rgba(255,55,95,.16);color:#ff375f}
.tn-ty-hint b{display:block;font-size:15px;line-height:20px;font-weight:600}
.tn-ty-hint>span>span{display:block;margin-top:2px;font-size:13px;line-height:18px;color:var(--label-2)}
.tn-ty-hint>span>span svg,.tn-ty-hint>span>span .sf{vertical-align:-1px}
.tn-ty .row{gap:12px}
.tn-ty .row .main{flex:1;min-width:0}
.tn-ty .row .main>span{display:block}
.tn-ty .row .sub{font-size:var(--fs-footnote,13px);color:var(--label-2)}
.tn-ty .bar{display:block;height:4px;margin-top:6px;border-radius:2px;background:var(--fill,rgba(120,120,128,.24));overflow:hidden}
.tn-ty .bar i{display:block;height:100%;border-radius:2px;background:#ff375f}
.tn-ty .rm{flex:none;width:36px;height:36px;margin-right:-8px;display:grid;place-items:center;color:#ff3b30}
.tn-ty .tn-m-gen .bar{position:absolute;left:11px;right:11px;bottom:6px;height:3px;margin:0;background:rgba(255,255,255,.3)}
.tn-ty .tn-m-gen b{bottom:14px}
.tn-ty .tn-m-gen .bar i{background:#fff}
.tn-ty-gx{position:absolute;top:2px;right:2px;width:36px;height:36px;display:grid;place-items:center;color:#fff;filter:drop-shadow(0 1px 2px rgba(0,0,0,.5))}
.tn-ty .likes{display:flex;align-items:center;gap:12px;width:100%;text-align:left;color:var(--label)}
.tn-ty .likes .ic{flex:none;width:30px;height:30px;border-radius:8px;display:grid;place-items:center;background:#ff375f;color:#fff}
.tn-ty .reset{width:100%;justify-content:center;color:var(--red,#ff453a);font-weight:400}
.tn-ty .note{padding:6px 4px 0;font-size:var(--fs-footnote,13px);line-height:18px;color:var(--label-2)}
`;

let done = false;
export function ensureTasteStyle(): void {
  if (done) return;
  done = true;
  const s = document.createElement('style');
  s.textContent = STYLE;
  document.head.append(s);
}
