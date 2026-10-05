import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { build } from 'esbuild';
const code = (await build({entryPoints:['src/content.js'],bundle:true,write:false,format:'iife'})).outputFiles[0].text;
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
for (const mode of ["rejection", "throw", "storage failure"]) test(`page script lifecycle: ${mode}`, async () => {
 const dom = new JSDOM('<body><p>Hello world</p></body>', {url:'https://example.com/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window;
 let ui, changed, invalid=false, calls=0, disconnected=false;
 const attach=w.Element.prototype.attachShadow;
 w.Element.prototype.attachShadow=function(options){return ui=attach.call(this,options);};
 const observers=[];
 const Observer=w.MutationObserver;
 w.MutationObserver=class extends Observer { constructor(callback){super(callback);observers.push(this);} disconnect(){disconnected=true;super.disconnect();} };
 w.CSS={highlights:new Map()};w.Highlight=class extends Set {constructor(...ranges){super(ranges);}};
 w.Range.prototype.getBoundingClientRect=()=>({left:10,bottom:30});
 w.Range.prototype.getClientRects=()=>[];
 const rows=[{id:'saved',conversation:'web:https://example.com/',scope:'page',color:'yellow',anchor:{exact:'Hello world',prefix:'',suffix:'',start:0,end:11}}];
 w.browser={storage:{onChanged:{addListener(fn){changed=fn;}}},runtime:{onMessage:{addListener(){}},sendMessage(msg){
 calls++;
 if(invalid){const error=new Error(mode === 'storage failure' ? 'Could not load highlights: storage unavailable.' : 'Extension context invalidated.');if(mode === 'throw')throw error;return Promise.reject(error);}
 return Promise.resolve(msg.type==='load'?{ok:true,rows:structuredClone(rows)}:{ok:true,colors:[]});
 }}};
 try {
 w.eval(code);await settle();assert.equal(w.CSS.highlights.get('ph-yellow').size,1);
 invalid=true;changed({'annotations:web:https://example.com/':{}},'local');await settle();
 if (mode === 'storage failure') {
 assert.equal(disconnected,false);
 assert.match(ui.querySelector('.status').textContent,/storage unavailable/);
 invalid=false;changed({'annotations:web:https://example.com/':{}},'local');await settle();
 assert.equal(w.CSS.highlights.get('ph-yellow').size,1);
 const range=w.document.createRange();range.selectNodeContents(w.document.querySelector('p'));w.getSelection().addRange(range);
 w.document.querySelector('p').dispatchEvent(new w.MouseEvent('mouseup',{bubbles:true}));await settle();
 assert.equal(ui.querySelector('.palette').hidden,false);
 return;
 }
 assert.equal(disconnected,true);assert.equal(w.CSS.highlights.size,0);
 assert.equal(ui.querySelector('.palette').hidden,true);
 assert.match(ui.querySelector('.status').textContent,/Refresh this page/);
 assert.equal(ui.querySelector('.status').hidden,false);
 const count=calls;
 changed({'annotations:web:https://example.com/':{}},'local');
 w.dispatchEvent(new w.PopStateEvent('popstate'));
 const range=w.document.createRange();range.selectNodeContents(w.document.querySelector('p'));w.getSelection().addRange(range);
 w.document.querySelector('p').dispatchEvent(new w.MouseEvent('mouseup',{bubbles:true}));
 w.document.querySelector('p').append(' More text');await settle();
 assert.equal(calls,count);assert.equal(rows[0].anchor.exact,'Hello world');assert.equal(rows.length,1);
 } finally {for(const observer of observers)observer.disconnect();w.close();}
});
