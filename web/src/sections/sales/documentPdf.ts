import { jsPDF } from 'jspdf';
import type { OrderDocument } from './orderDocument';
import { rublesInWords } from './lib';
import { resolvedDocumentStyle, type DocumentStyle } from './documentStyle';
const fonts = new Map<string,Promise<string[]>>();
function loadFonts(family:string){
 if(!fonts.has(family))fonts.set(family,Promise.all(['Regular','Bold'].map(async weight=>{const r=await fetch(`${import.meta.env.BASE_URL}fonts/${family}-${weight}.ttf`);if(!r.ok)throw new Error('Не удалось загрузить шрифт документа');const bytes=new Uint8Array(await r.arrayBuffer());let str='';for(let i=0;i<bytes.length;i+=8192)str+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(str);})).catch(e=>{fonts.delete(family);throw e;}));
 return fonts.get(family)!;
}
const money=(n:number)=>n.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}).replace(/\u00a0/g,' ');
export async function documentPdf(d:OrderDocument,settings?:DocumentStyle):Promise<Blob>{
 const style=resolvedDocumentStyle(settings);
 const [regular,bold]=await loadFonts(style.font==='sans'?'LiberationSans':'LiberationSerif');const pdf=new jsPDF({unit:'mm',format:'a4',compress:true});
 pdf.addFileToVFS('regular.ttf',regular);pdf.addFont('regular.ttf','Doc','normal');pdf.addFileToVFS('bold.ttf',bold);pdf.addFont('bold.ttf','Doc','bold');pdf.setFont('Doc');pdf.setFontSize(style.fontSize);pdf.setLineWidth(style.borderWidth);pdf.setDrawColor(style.borderColor);
 const left=14,width=182;let y=16;
 const lineHeight=(size:number)=>size*0.3528*1.15;
 const page=()=>{pdf.addPage();y=16;};
 const text=(s:string,size=style.fontSize,strong=false)=>{pdf.setFont('Doc',strong?'bold':'normal');pdf.setFontSize(size);const lines=pdf.splitTextToSize(s,width);const h=lines.length*lineHeight(size);if(y+h>278)page();pdf.text(lines,left,y,{lineHeightFactor:1.15});y+=h+3;};
 const cellHeight=(s:string,w:number,strong=false)=>{pdf.setFont('Doc',strong?'bold':'normal');pdf.setFontSize(style.fontSize);return Math.max(9,pdf.splitTextToSize(s,w-4).length*lineHeight(style.fontSize)+4);};
 const cell=(s:string,x:number,top:number,w:number,h:number,strong=false)=>{if(style.borders)pdf.rect(x,top,w,h);pdf.setFont('Doc',strong?'bold':'normal');pdf.setFontSize(style.fontSize);pdf.text(pdf.splitTextToSize(s,w-4),x+2,top+2+style.fontSize*0.3528,{lineHeightFactor:1.15});};
 const c=d.company;
 if(d.kind==='invoice'){
 const bank=`${c.bank}\nБанк получателя`,recipient=`ИНН ${c.inn}${c.kpp?'   КПП '+c.kpp:''}\n${c.legalName||c.name}\nПолучатель`;
 const h1=Math.max(cellHeight('БИК',28),cellHeight(c.bik??'',60),cellHeight(bank,94)/2);
 const h2=Math.max(cellHeight('Корр. счёт',28),cellHeight(c.correspondentAccount??'',60),cellHeight(bank,94)-h1);
 cell(bank,left,y,94,h1+h2);cell('БИК',left+94,y,28,h1);cell(c.bik??'',left+122,y,60,h1);cell('Корр. счёт',left+94,y+h1,28,h2);cell(c.correspondentAccount??'',left+122,y+h1,60,h2);y+=h1+h2;
 const h3=Math.max(cellHeight(recipient,94),cellHeight(c.account,60));cell(recipient,left,y,94,h3);cell('Р/с',left+94,y,28,h3);cell(c.account,left+122,y,60,h3);y+=h3+10;
 }
 text(`${d.title} № ${d.number} от ${d.date.split('-').reverse().join('.')}`,style.titleSize,true);if(style.borders)pdf.line(left,y-2,left+width,y-2);y+=3;
 text(`Поставщик: ${c.legalName||c.name}${c.inn?', ИНН '+c.inn:''}${c.address?', '+c.address:''}`);
 text(`Покупатель: ${d.buyer}${d.buyerInn?', ИНН '+d.buyerInn:''}${d.buyerAddress?', '+d.buyerAddress:''}`);
 if(d.planned)text('По заказу. Передача товара ещё не подтверждена.');
 y+=2;
 const widths=[12,72,13,21,30,34],heads=['№','Наименование товара','Ед.','Кол-во','Цена, руб.','Сумма, руб.'];
 const headerHeight=Math.max(...heads.map((v,i)=>cellHeight(v,widths[i],true)));
 const header=()=>{let x=left;heads.forEach((v,i)=>{cell(v,x,y,widths[i],headerHeight,true);x+=widths[i];});y+=headerHeight;};if(y+headerHeight+25>270)page();header();
 d.rows.forEach((r,i)=>{const name=r.name+(r.packSize>1?`\nУпаковка: ${r.packSize} шт.`:'');const values=[String(i+1),name,'шт.',String(r.qty),money(r.price),money(r.sum)];const h=Math.max(...values.map((s,j)=>cellHeight(s,widths[j])));if(y+h>265){page();header();}let x=left;values.forEach((s,j)=>{cell(s,x,y,widths[j],h);x+=widths[j];});y+=h;});
 if(y+60>278)page();y+=7;text(`Итого: ${money(d.total)} руб.`,style.fontSize+2,true);text(`Всего наименований ${d.rows.length}, на сумму ${money(d.total)} руб.`);text(rublesInWords(d.total),style.fontSize,true);y+=9;
 text(d.kind==='invoice'?'Подпись ____________________    Расшифровка ____________________':'Отпустил ____________________    Получил ____________________');
 pdf.setProperties({title:`${d.title} № ${d.number}`,author:c.legalName||c.name});return pdf.output('blob');
}
