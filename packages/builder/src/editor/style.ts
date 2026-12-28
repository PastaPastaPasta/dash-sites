import { cssRules, cssText } from '../page/render.js';

/**
 * Moves a published page's rules under `scope`, so the editor can draw the page inside the
 * builder without its rules reaching the builder or the builder's reaching it.
 */
export function scopeCss(css: string, scope: string): string {
  return cssText(
    cssRules(css).map((rule) => ({
      ...rule,
      selector: rule.selector
        .split(',')
        .map((selector) => {
          const trimmed = selector.trim();
          if (trimmed === ':root' || trimmed === 'html' || trimmed === 'body') return scope;
          return `${scope} ${trimmed}`;
        })
        .join(','),
    })),
  );
}

export const EDITOR_CSS = `
html.editing,html.editing body{overflow:hidden}
.ed [class*="_PuckCanvas_"]{clip-path:inset(0)}
.ed{position:fixed;inset:0;z-index:50;background:var(--bg);color:var(--ink);
  --puck-font-family:var(--display);
  --puck-color-surface:var(--surface);--puck-color-surface-muted:var(--bg);--puck-color-surface-subtle:color-mix(in srgb,var(--surface) 55%,var(--bg));--puck-color-surface-inverse:var(--ink);
  --puck-color-border:var(--line);--puck-color-border-hover:var(--muted);--puck-color-border-muted:var(--line);--puck-color-border-inverse:var(--muted);
  --puck-color-text:var(--ink);--puck-color-text-secondary:var(--muted);--puck-color-text-muted:var(--muted);--puck-color-text-subtle:var(--muted);--puck-color-text-inverse:var(--surface);--puck-color-text-disabled:var(--muted);
  --puck-color-interactive:var(--blue);--puck-color-interactive-hover:var(--blue);--puck-color-interactive-active:var(--blue);
  --puck-color-interactive-subtle:color-mix(in srgb,var(--blue) 16%,var(--surface));--puck-color-interactive-soft:color-mix(in srgb,var(--blue) 9%,var(--surface));--puck-color-interactive-soft-hover:color-mix(in srgb,var(--blue) 13%,var(--surface));
  --puck-color-interactive-neutral-hover:color-mix(in srgb,var(--ink) 8%,var(--surface));
  --puck-color-focus-ring:var(--blue);--puck-color-selection-border:var(--blue);--puck-color-highlight:var(--blue);--puck-color-line-placeholder:var(--blue);
  --puck-color-bg-disabled:var(--line);
  --puck-field-color-bg:var(--field);--puck-field-color-bg-hover:var(--field);--puck-field-color-text:var(--ink);--puck-field-color-text-hover:var(--ink);
  --puck-field-color-border:var(--line);--puck-field-color-border-hover:var(--muted);--puck-field-color-border-focus:var(--blue);
  --puck-field-color-bg-disabled:var(--bg);--puck-field-color-border-disabled:var(--line);--puck-field-color-text-disabled:var(--muted)}
.ed button,.ed input,.ed select,.ed textarea{font-family:inherit}
.ed-bar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;padding:12px 16px;background:var(--surface);border-bottom:1px solid var(--line);min-height:60px}
.ed-group{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.ed-title{font-size:15px;font-weight:700;letter-spacing:-.01em;margin-right:4px}
.ed-icon,.ed-btn{display:inline-flex;align-items:center;gap:7px;height:36px;border:1px solid var(--line);border-radius:8px;background:var(--field);color:var(--ink);cursor:pointer;font:600 13.5px var(--display)}
.ed-icon{width:36px;justify-content:center;padding:0}
.ed-btn{padding:0 12px;max-width:15rem}
.ed-btn-text{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ed-icon:disabled{opacity:.4;cursor:default}
.ed-icon:hover:not(:disabled),.ed-btn:hover{border-color:var(--muted)}
.ed-btn[aria-expanded=true]{border-color:var(--blue);color:var(--blue)}
.ed-seg{display:inline-flex;border:1px solid var(--line);border-radius:8px;overflow:hidden;background:var(--field)}
.ed-seg button{display:inline-flex;align-items:center;justify-content:center;width:40px;height:34px;border:0;background:none;color:var(--muted);cursor:pointer}
.ed-seg button[aria-pressed=true]{background:color-mix(in srgb,var(--blue) 14%,var(--field));color:var(--blue)}
.ed-cost{flex:none;display:flex;flex-direction:column;align-items:flex-end;font-size:12px;line-height:1.25;color:var(--muted);white-space:nowrap;min-width:7.5rem}
.ed-cost b{color:var(--ink);font-size:13.5px;font-weight:650}
.ed-add{height:36px;font:600 13.5px var(--display);color:var(--blue);background:var(--wash);border:1px solid var(--line);border-radius:8px;padding:0 8px;cursor:pointer;max-width:10rem}
.ed-done{height:36px;font:650 14px var(--display);color:var(--blue-ink);background:var(--blue);border:0;border-radius:8px;padding:0 18px;cursor:pointer}
.ed-panel{position:fixed;z-index:60;width:min(22rem,calc(100vw - 20px));max-height:min(74vh,640px);overflow:auto;padding:14px;background:var(--surface);border:1px solid var(--line);border-radius:12px;box-shadow:0 18px 50px -18px rgb(0 0 0 / .45);display:grid;gap:10px}
.ed-panel-wide{width:min(24rem,calc(100vw - 20px))}
.ed-head{margin:4px 0 0;font:700 11.5px var(--display);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.ed-panel>*{min-width:0}
.ed-list{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:minmax(0,1fr);gap:2px}
.ed-list li{display:flex;align-items:center;gap:4px;border-radius:8px;min-width:0}
.ed-list li.on{background:color-mix(in srgb,var(--blue) 12%,var(--surface))}
.ed-row-main{flex:1;min-width:0;display:flex;align-items:center;gap:8px;padding:8px;border:0;background:none;color:var(--ink);font:600 14px var(--display);text-align:left;cursor:pointer;border-radius:8px}
.ed-row-main span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ed-row-main svg{flex:none}
.ed-row-main small{margin-left:auto;flex:0 1 auto;min-width:0;color:var(--muted);font:400 12px var(--mono);max-width:9rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ed-row-main:hover{background:color-mix(in srgb,var(--ink) 6%,transparent)}
.ed-row-tools{display:flex;flex:none}
.ed-row-tools button,.ed-linkrow button{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;border:0;border-radius:6px;background:none;color:var(--muted);cursor:pointer}
.ed-row-tools button:hover:not(:disabled),.ed-linkrow button:hover{color:var(--ink);background:color-mix(in srgb,var(--ink) 8%,transparent)}
.ed-row-tools button:disabled{opacity:.3;cursor:default}
.ed-new{display:inline-flex;align-items:center;gap:6px;justify-self:start;border:1px dashed var(--line);border-radius:8px;background:none;color:var(--blue);font:600 13.5px var(--display);padding:7px 12px;cursor:pointer}
.ed-new:disabled{opacity:.45;cursor:default}
.ed-looks{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
.ed-looks button{display:grid;gap:6px;justify-items:center;padding:8px 4px 6px;border:1.5px solid var(--line);border-radius:10px;background:var(--field);color:var(--ink);font:600 12.5px var(--display);cursor:pointer}
.ed-looks button[aria-pressed=true]{border-color:var(--blue);box-shadow:0 0 0 1px var(--blue)}
.ed-swatch{display:flex;width:100%;height:34px;border-radius:6px;overflow:hidden;border:1px solid var(--line)}
.ed-swatch span{flex:1;display:flex;align-items:center;justify-content:center;gap:5px;font:700 14px Georgia,serif}
.ed-swatch i{width:9px;height:9px;border-radius:50%}
.ed-two{display:grid;grid-template-columns:1fr 1fr;gap:12px}
.ed-color{display:flex;align-items:center;gap:10px}
.ed-color input{width:40px;height:32px;padding:2px;border:1px solid var(--line);border-radius:6px;background:var(--field);cursor:pointer}
.ed-check{display:flex;align-items:center;gap:8px;font-size:13.5px}
.ed-linkrow{display:grid;grid-template-columns:1fr 1.4fr auto;gap:6px;align-items:center}
.ed-panel input[type=text],.ed-panel textarea,.ed-panel select,.ed-size input,.ed-size textarea,.ed-size select{font:inherit;font-size:13.5px;color:var(--ink);background:var(--field);border:1px solid var(--line);border-radius:6px;padding:7px 9px;width:100%;min-width:0}
.ed-size select{font-size:12.5px;letter-spacing:-.01em;padding-left:7px;padding-right:4px;text-overflow:ellipsis}
.ed-panel .ed-image{padding:0}
.ed-image{display:grid;gap:8px;font-size:13px;padding:var(--puck-space-3,12px) var(--puck-space-4,16px)}
.ed-label{font-weight:600;font-size:var(--puck-font-size-xxs,13px)}
.ed-thumb{display:block;max-width:100%;max-height:160px;border-radius:6px;border:1px solid var(--line);background:var(--bg)}
.ed-thumb.round{width:72px;height:72px;object-fit:cover;border-radius:50%}
.ed-size{display:grid;gap:4px;font-size:13px}
.ed-size>span{font-weight:600}
.ed-row{display:flex;gap:12px;align-items:center;flex-wrap:wrap}
.ed-pick{position:relative;display:inline-block;font-weight:600;border:1px solid var(--line);border-radius:6px;padding:6px 12px;cursor:pointer;background:var(--field)}
.ed-pick input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%}
.ed-pick:focus-within{outline:2px solid var(--blue);outline-offset:2px}
.ed-link{background:none;border:0;padding:0;color:var(--blue);font:inherit;font-weight:600;cursor:pointer;text-decoration:none}
.ed-link:disabled{color:var(--muted);cursor:default}
.ed-note{margin:0;color:var(--muted);font-size:12.5px}
.ed-error{margin:0;color:var(--bad);font-size:12.5px}
.ed-modes{display:grid;gap:6px}
.ed-mode{display:flex;align-items:flex-start;gap:9px;padding:9px 10px;border:1px solid var(--line);border-radius:8px;background:var(--field);cursor:pointer;font-size:13.5px}
.ed-mode:has(input:checked){border-color:var(--blue);box-shadow:inset 0 0 0 1px var(--blue)}
.ed-mode input{margin:3px 0 0;flex:none;accent-color:var(--blue)}
.ed-mode>span{display:grid;gap:2px;min-width:0}
.ed-names{display:grid;gap:6px}
.ed-sub{margin:6px 0 0;font-weight:600;font-size:13px}
.ed-chips{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px}
.ed-chips li{display:inline-flex;align-items:center;gap:2px;max-width:100%;padding:2px 2px 2px 10px;border:1px solid var(--line);border-radius:99px;background:var(--field);font-size:13px}
.ed-chips span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;unicode-bidi:isolate}
.ed-chips button{display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;border:0;border-radius:50%;background:none;color:var(--muted);cursor:pointer}
.ed-chips button:hover{color:var(--ink);background:color-mix(in srgb,var(--ink) 8%,transparent)}
.ed-namerow{display:grid;grid-template-columns:1fr auto;gap:6px;align-items:center}
.ed-addname{border:1px solid var(--line);border-radius:6px;background:var(--field);color:var(--blue);font:600 13px var(--display);padding:7px 12px;cursor:pointer}
.ed-addname:disabled{opacity:.45;cursor:default}
.ed-problem{color:var(--bad)}
.ed-tile{display:flex;align-items:center;gap:10px;padding:9px 10px;border:1px solid var(--line);border-radius:10px;background:var(--field);color:var(--ink);cursor:grab}
.ed-tile:hover{border-color:var(--blue)}
.ed-tile-icon{flex:none;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;border-radius:8px;background:color-mix(in srgb,var(--blue) 12%,var(--field));color:var(--blue)}
.ed-tile-text{display:grid;min-width:0}
.ed-tile-text b{font:650 13.5px var(--display)}
.ed-tile-text small{color:var(--muted);font-size:13px;line-height:1.35}
.ed-preview{position:fixed;inset:0;z-index:70;display:flex;flex-direction:column;background:var(--bg)}
.ed-preview-stage{flex:1;min-height:0;display:flex;justify-content:center;padding:16px}
.ed-preview-stage iframe{flex:1;width:100%;height:100%;border:1px solid var(--line);border-radius:12px;background:Canvas;box-shadow:0 18px 50px -24px rgb(12 30 51 / .45)}
.ed-preview-note{text-align:center;padding:0 16px 12px}
.ed .dsp{min-height:100%;width:100%;margin:0 auto;transition:max-width .2s}
.dsp-tablet,.dsp-phone{box-shadow:0 0 0 1px var(--line),0 18px 50px -24px rgb(12 30 51 / .45);min-height:80vh}
.dsp main{min-height:50vh}
.ed-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);z-index:80;max-width:min(32rem,calc(100vw - 32px));padding:11px 16px;border-radius:10px;background:var(--ink);color:var(--bg);font:600 14px var(--display);box-shadow:0 12px 40px -12px rgb(0 0 0 / .5)}
.dsp-chrome a{pointer-events:none}
.dsp .ph{display:flex;align-items:center;justify-content:center;text-align:center;min-height:84px;padding:16px;border:1.5px dashed color-mix(in srgb,currentColor 35%,transparent);border-radius:var(--r);color:color-mix(in srgb,currentColor 65%,transparent);font:500 14px/1.4 system-ui,sans-serif;margin-block:1em}
.dsp .frame.ph{margin-block:0;min-height:0}
.dsp .emb.ph{height:auto;min-height:160px}
@media (max-width:1080px){.ed-btn{max-width:8rem}.ed-bar{gap:8px;padding:8px}.ed-group{gap:6px}.ed-seg button{width:34px}.ed-add{max-width:8rem}}
@media (max-width:970px){.ed-bar>.ed-seg{display:none}}
@media (max-width:860px){.ed-split{display:none}.ed-cost{min-width:0;white-space:normal;overflow-wrap:anywhere}.ed-btn,.ed-done{padding:0 10px}.ed-group{width:100%;display:grid;grid-template-columns:minmax(0,1fr) auto auto auto}.ed-group:last-child{grid-template-columns:auto minmax(0,1fr) auto auto}.ed-group .ed-btn{max-width:none;min-width:0}.ed-btn svg{flex:none}.ed-add{max-width:9rem}.ed-panel{left:8px!important;right:8px!important;width:auto;max-height:calc(100dvh - 120px)}}
@media (max-width:450px){.ed-group:last-child .ed-btn-text{display:none}.ed-cost{align-items:center}.ed-add{max-width:8rem}}
`;
