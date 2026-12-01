import { Button, Field, Select, Checkbox } from '../../ui';
import { DEFAULT_DOCUMENT_STYLE, type DocumentStyle } from './documentStyle';
export function DocumentStyleEditor({value,onChange,onSave,busy,dirty}:{value:DocumentStyle;onChange:(s:DocumentStyle)=>void;onSave:()=>void;busy:boolean;dirty:boolean}) {
 const set=<K extends keyof DocumentStyle>(key:K,v:DocumentStyle[K])=>onChange({...value,[key]:v});
 return <details className="doc-style-editor"><summary>Шрифт и рамки</summary><p className="muted t-13">Изменения сразу видны в документе и PDF. Сохраните оформление, чтобы использовать его в следующих счетах и накладных.</p><div className="doc-style-grid">
 <Field label="Шрифт"><Select aria-label="Шрифт документа" value={value.font} onChange={e=>set('font',e.target.value as DocumentStyle['font'])} options={[{value:'serif',label:'Классический (Liberation Serif)'},{value:'sans',label:'Простой (Liberation Sans)'}]}/></Field>
 <Field label="Размер текста"><Select aria-label="Размер текста документа" value={String(value.fontSize)} onChange={e=>set('fontSize',Number(e.target.value))} options={[9,10,11,12,13,14].map(n=>({value:String(n),label:n+' пт'}))}/></Field>
 <Field label="Размер заголовка"><Select aria-label="Размер заголовка документа" value={String(value.titleSize)} onChange={e=>set('titleSize',Number(e.target.value))} options={[14,15,16,17,18,20,22,24].map(n=>({value:String(n),label:n+' пт'}))}/></Field>
 <Field label="Толщина рамок"><Select aria-label="Толщина рамок" disabled={!value.borders} value={String(value.borderWidth)} onChange={e=>set('borderWidth',Number(e.target.value))} options={[0.1,0.2,0.3,0.5,0.8,1].map(n=>({value:String(n),label:n+' мм'}))}/></Field>
 <Field label="Цвет рамок"><input aria-label="Цвет рамок" type="color" disabled={!value.borders} value={value.borderColor} onChange={e=>set('borderColor',e.target.value)}/></Field>
 <Checkbox checked={value.borders} onChange={v=>set('borders',v)}>Показывать рамки</Checkbox>
 </div><div className="doc-style-buttons"><Button onClick={()=>onChange({...DEFAULT_DOCUMENT_STYLE})}>Стандартное оформление</Button><Button variant="primary" disabled={busy||!dirty} onClick={onSave}>{busy?'Сохраняем…':'Сохранить оформление'}</Button></div></details>;
}
