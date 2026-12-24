import { basicSetup, EditorView } from 'codemirror';
import { Compartment } from '@codemirror/state';
import { keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { openSearchPanel } from '@codemirror/search';
import { syntaxHighlighting, defaultHighlightStyle } from '@codemirror/language';
import { oneDark } from '@codemirror/theme-one-dark';

async function languageFor(path = '') {
  const ext = path.split('.').pop()?.toLowerCase() || '';
  if (['js','jsx','mjs','cjs','ts','tsx','mts','cts'].includes(ext)) { const {javascript}=await import('@codemirror/lang-javascript');return {name:ext.includes('ts')?'TypeScript':'JavaScript',extension:javascript({typescript:ext.includes('ts'),jsx:['jsx','tsx'].includes(ext)})}; }
  if (['json','jsonc'].includes(ext)) { const {json}=await import('@codemirror/lang-json');return {name:'JSON',extension:json()}; }
  if (['html','htm','vue','svelte','svg'].includes(ext)) { const {html}=await import('@codemirror/lang-html');return {name:ext==='svg'?'HTML / SVG':'HTML',extension:html()}; }
  if (['css','scss','less'].includes(ext)) { const {css}=await import('@codemirror/lang-css');return {name:'CSS',extension:css()}; }
  if (['md','markdown','mdx'].includes(ext)) { const {markdown}=await import('@codemirror/lang-markdown');return {name:'Markdown',extension:markdown()}; }
  if (['py','pyw'].includes(ext)) { const {python}=await import('@codemirror/lang-python');return {name:'Python',extension:python()}; }
  return {name:'Plain text',extension:[]};
}

export function mountCodeEditor(parent) {
  const languageSlot = new Compartment();
  const wrapSlot = new Compartment();
  const themeSlot = new Compartment();
  let path = '';
  let languageName='Plain text';
  let cleanText = '';let dirty=false;let currentLength=0;let documentRequest=0;
  let wrapping = true;
  let themeName = document.documentElement.dataset.theme || 'light';
  const makeTheme = () => [...(themeName==='dark'?[oneDark]:[]),EditorView.theme({
    '&': {height:'100%', color:themeName==='dark'?'#e6e9f0':'#1d2433', backgroundColor:themeName==='dark'?'#10141c':'#fbfcff', fontSize:'13px'},
    '.cm-scroller': {overflow:'auto', fontFamily:'var(--mono, ui-monospace, monospace)', lineHeight:'1.65'},
    '.cm-gutters': {backgroundColor:themeName==='dark'?'#141922':'#f4f6fa', color:themeName==='dark'?'#8993a6':'#778196', borderRight:`1px solid ${themeName==='dark'?'#283142':'#e1e6ef'}`},
    '.cm-activeLine': {backgroundColor:themeName==='dark'?'#ffffff0a':'#315bd10a'},
    '.cm-activeLineGutter': {backgroundColor:themeName==='dark'?'#ffffff0d':'#315bd10d'},
    '.cm-cursor, .cm-dropCursor': {borderLeftColor:themeName==='dark'?'#aac0ff':'#244bd0'},
    '.cm-selectionBackground, ::selection': {backgroundColor:themeName==='dark'?'#344a78':'#cbd8ff'},
    '.cm-focused .cm-selectionBackground': {backgroundColor:themeName==='dark'?'#344a78':'#cbd8ff'},
    '.cm-searchMatch': {backgroundColor:themeName==='dark'?'#755b1d':'#ffeb9b'},
    '.cm-searchMatch-selected': {backgroundColor:themeName==='dark'?'#976e18':'#ffd760'}
  },{dark:themeName==='dark'})];
  const announce = (view,includeDocument=false) => {
    if(includeDocument){const value=view.state.doc.toString();dirty=value!==cleanText;currentLength=value.length;window.dispatchEvent(new CustomEvent('ghpm:editor-state',{detail:{dirty,value,charLength:currentLength,path,language:languageName,...cursor(view)}}));return;}
    window.dispatchEvent(new CustomEvent('ghpm:editor-state',{detail:{dirty,charLength:currentLength,path,language:languageName,...cursor(view)}}));
  };
  const cursor = view => {const head=view.state.selection.main.head;const line=view.state.doc.lineAt(head);return {line:line.number,column:head-line.from+1};};
  const editor = new EditorView({
    parent,
    doc:'',
    extensions:[basicSetup,keymap.of([indentWithTab,{key:'Mod-s',run:()=>{window.dispatchEvent(new CustomEvent('ghpm:editor-save'));return true;}}]),syntaxHighlighting(defaultHighlightStyle,{fallback:true}),languageSlot.of([]),wrapSlot.of(EditorView.lineWrapping),themeSlot.of(makeTheme()),EditorView.updateListener.of(update=>{if(update.docChanged)announce(update.view,true);else if(update.selectionSet)announce(update.view);})]
  });
  const observer=new MutationObserver(()=>{const next=document.documentElement.dataset.theme||'light';if(next===themeName)return;themeName=next;editor.dispatch({effects:themeSlot.reconfigure(makeTheme())});});
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  const api={
    async setDocument(value,nextPath='',markClean=true){const request=++documentRequest;const lang=await languageFor(nextPath);if(request!==documentRequest)return;path=nextPath;languageName=lang.name;const next=value||'';if(markClean){cleanText=next;dirty=false;currentLength=next.length;}editor.dispatch({changes:{from:0,to:editor.state.doc.length,insert:next},effects:languageSlot.reconfigure(lang.extension)});announce(editor);return editor.state.doc.toString();},
    getValue(){return editor.state.doc.toString();},
    markClean(savedText){cleanText=savedText??editor.state.doc.toString();dirty=editor.state.doc.toString()!==cleanText;currentLength=editor.state.doc.length;announce(editor);},
    isDirty(){return dirty||editor.state.doc.toString()!==cleanText;},
    focus(){editor.focus();},
    findReplace(){openSearchPanel(editor);editor.focus();},
    setWrapping(value){wrapping=Boolean(value);editor.dispatch({effects:wrapSlot.reconfigure(wrapping?EditorView.lineWrapping:[])});},
    toggleTheme(){themeName=document.documentElement.dataset.theme||'light';editor.dispatch({effects:themeSlot.reconfigure(makeTheme())});},
    destroy(){observer.disconnect();editor.destroy();}
  };
  return api;
}
