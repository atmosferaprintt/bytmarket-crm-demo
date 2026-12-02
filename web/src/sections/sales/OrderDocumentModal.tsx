import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Copy, Download, Printer, Share2 } from 'lucide-react';
import type { Order } from '../../data/types';
import { dispatchAsync, useDB, useDBVersion } from '../../data/store';
import { Button, Modal, Notice, fmt } from '../../ui';
import { orderDocument, type DocumentKind } from './orderDocument';
import { rublesInWords } from './lib';
import './order-document.css';
import { resolvedDocumentStyle, type DocumentStyle } from './documentStyle';
import { DocumentStyleEditor } from './DocumentStyleEditor';
import { printElement } from '../../ui/printElement';
import { useSession } from '../../roles/session';

export function OrderDocumentModal({kind,order,onDone}:{kind:DocumentKind;order:Order;onDone:()=>void}){
 const paper=useRef<HTMLElement>(null);
 const [printing,setPrinting]=useState(false);
 const print=async()=>{if(!paper.current||printing)return;setPrinting(true);setError('');try{await printElement(paper.current,kind==='invoice'?'Счёт на оплату':'Расходная накладная','@page{size:A4;margin:12mm}.order-doc-paper{min-width:0!important;width:100%;padding:0!important}.order-doc-paper table{table-layout:fixed}.order-doc-paper th:nth-child(1){width:4%}.order-doc-paper th:nth-child(2){width:48%}.order-doc-paper th:nth-child(3){width:7%}.order-doc-paper th:nth-child(4){width:9%}.order-doc-paper th:nth-child(5){width:14%}.order-doc-paper th:nth-child(6){width:18%}.order-doc-paper td:last-child{white-space:normal}.order-doc-paper td{overflow-wrap:anywhere}.order-doc-paper tr{break-inside:avoid}.order-doc-paper thead{display:table-header-group}.order-doc-sign{break-inside:avoid}');}catch(e){setError((e as Error).message);}finally{setPrinting(false);}};
 const db=useDB(),version=useDBVersion();
 const {me,role}=useSession();
 const [style,setStyle]=useState<DocumentStyle>(()=>resolvedDocumentStyle(db.settings.documentStyle));
 const [saving,setSaving]=useState(false);
 const dirty=JSON.stringify(style)!==JSON.stringify(resolvedDocumentStyle(db.settings.documentStyle));
 const doc=useMemo(()=>orderDocument(db,order,kind),[db,version,order,kind]);
 const [file,setFile]=useState<File|null>(null),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [generation,setGeneration]=useState(0);
 useEffect(()=>{let active=true;setFile(null);setError('');import('./documentPdf').then(m=>m.documentPdf(doc,style)).then(blob=>{if(active)setFile(new File([blob],`${kind==='invoice'?'Счёт':'Накладная'}-${doc.number}.pdf`,{type:'application/pdf'}));}).catch(()=>{if(active)setError('Не удалось сформировать PDF. Проверьте соединение и повторите.');});return()=>{active=false;};},[doc,kind,generation,style]);
 const download=()=>{if(!file)return;const url=URL.createObjectURL(file);const a=document.createElement('a');a.href=url;a.download=file.name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);setMessage('PDF скачан. Его можно прикрепить в мессенджере или письме.');};
 const shareable=!!file&&!!navigator.canShare?.({files:[file]});
 const share=async()=>{if(!file)return;try{await navigator.share({files:[file],title:`${doc.title} № ${doc.number}`});setMessage('Документ передан в меню отправки устройства.');}catch(e){if((e as Error).name!=='AbortError')setError('Не удалось открыть отправку. Скачайте PDF и прикрепите его вручную.');}};
 const updateStyle=(s:DocumentStyle)=>{setFile(null);setStyle(s);setMessage('');};
 const saveStyle=async()=>{if(saving)return;setSaving(true);const r=await dispatchAsync('settings.update',{patch:{documentStyle:style}},me.id);setSaving(false);if(r.ok)setMessage('Оформление сохранено для следующих счетов и накладных.');else setError(r.error);};
 const paperStyle={'--doc-font':style.font==='sans'?'DocumentSans':'DocumentSerif','--doc-size':style.fontSize+'pt','--doc-title':style.titleSize+'pt','--doc-border':style.borders?style.borderWidth+'mm solid '+style.borderColor:'none'} as CSSProperties;
 const c=doc.company;
 const copy=async()=>{try{await navigator.clipboard.writeText([c.legalName||c.name,`ИНН ${c.inn}`,c.address,c.bank,`БИК ${c.bik??''}`,`Корр. счёт ${c.correspondentAccount??''}`,`Р/с ${c.account}`,`Назначение: оплата по счёту № ${doc.number}`].join('\n'));setMessage('Реквизиты скопированы. Вставьте их в сообщение клиенту.');}catch{setError('Копирование недоступно. Реквизиты можно скопировать из предпросмотра.');}};
 return <Modal wide title={`${doc.title} № ${doc.number}`} sub={`Получатель документа: ${doc.buyer}`} onClose={onDone} footer={<div className="order-doc-footer"><Button onClick={onDone}>Закрыть</Button>{kind==='invoice'?<Button icon={<Copy/>} onClick={copy}>Копировать реквизиты</Button>:null}{shareable?<Button icon={<Share2/>} onClick={share}>Отправить PDF</Button>:null}<Button icon={<Printer/>} onClick={print} disabled={printing}>{printing?'Готовим…':'Печать'}</Button><Button variant="primary" icon={<Download/>} onClick={download} disabled={!file}>{file?'Скачать PDF':'Готовим PDF…'}</Button></div>}>
 {role==='owner'?<DocumentStyleEditor value={style} onChange={updateStyle} onSave={saveStyle} busy={saving} dirty={dirty}/>:null}
 {doc.warnings.map(w=><Notice key={w} tone="warn">{w}</Notice>)}
 {error?<Notice tone="bad">{error} <Button size="sm" onClick={()=>setGeneration(v=>v+1)}>Повторить</Button></Notice>:null}
 {message?<div role="status"><Notice tone="ok">{message}</Notice></div>:null}
 <p className="muted t-13">{shareable?'Отправьте файл через меню устройства или скачайте его.':'Скачайте PDF и прикрепите его в WhatsApp, MAX или письме. Прямая отправка из CRM пока не подключена.'} Создание документа не отмечает оплату и не списывает товар.</p>
 <div className="order-doc-scroll"><article ref={paper} className="order-doc-paper" style={paperStyle}>
 {kind==='invoice'?<table className="order-doc-bank"><tbody><tr><td rowSpan={2}>{c.bank}<small>Банк получателя</small></td><td>БИК</td><td>{c.bik}</td></tr><tr><td>Корр. счёт</td><td>{c.correspondentAccount}</td></tr><tr><td>ИНН {c.inn}{c.kpp?` · КПП ${c.kpp}`:''}<br/>{c.legalName||c.name}<small>Получатель</small></td><td>Р/с</td><td>{c.account}</td></tr></tbody></table>:null}
 <h2>{doc.title} № {doc.number} от {fmt.date(doc.date,{year:true})}</h2>
 <p><b>Поставщик:</b> {c.legalName||c.name}{c.inn?`, ИНН ${c.inn}`:''}{c.address?`, ${c.address}`:''}</p>
 <p><b>Покупатель:</b> {doc.buyer}{doc.buyerInn?`, ИНН ${doc.buyerInn}`:''}{doc.buyerAddress?`, ${doc.buyerAddress}`:''}</p>
 {doc.planned?<p>По заказу. Передача товара ещё не подтверждена.</p>:null}
 <table><thead><tr><th>№</th><th>Наименование товара</th><th>Ед.</th><th>Кол-во</th><th>Цена</th><th>Сумма</th></tr></thead><tbody>{doc.rows.map((r,i)=><tr key={i}><td>{i+1}</td><td>{r.name}{r.packSize>1?<small>Упаковка: {r.packSize} шт.</small>:null}</td><td>шт.</td><td>{r.qty}</td><td>{fmt.money(r.price)}</td><td>{fmt.money(r.sum)}</td></tr>)}</tbody></table>
 <p className="order-doc-total"><b>Итого: {fmt.money(doc.total)}</b></p><p>Всего наименований {doc.rows.length}, на сумму {fmt.money(doc.total)}.<br/><b>{rublesInWords(doc.total)}</b></p>
 <p className="order-doc-sign">{kind==='invoice'?'Подпись ____________________     Расшифровка ____________________':'Отпустил ____________________     Получил ____________________'}</p>
 </article></div></Modal>;
}
