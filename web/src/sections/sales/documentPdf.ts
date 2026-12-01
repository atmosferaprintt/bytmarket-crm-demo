import { jsPDF } from 'jspdf';
import type { OrderDocument } from './orderDocument';
import { rublesInWords } from './lib';
let fonts:Promise<string[]>|undefined;
function loadFonts(){return fonts??=Promise.all(['Regular','Bold'].map(async weight=>{const r=await fetch(`${import.meta.env.BASE_URL}fonts/LiberationSerif-${weight}.ttf`);if(!r.ok)throw new Error('Не удалось загрузить шрифт документа');const bytes=new Uint8Array(await r.arrayBuffer());let str='';for(let i=0;i<bytes.length;i+=8192)str+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(str);})).catch(e=>{fonts=undefined;throw e;});}
const money=(n:number)=>n.toLocaleString('ru-RU',{minimumFractionDigits:2,maximumFractionDigits:2}).replace(/\u00a0/g,' ');
export async function documentPdf(d:OrderDocument):Promise<Blob>{
 const [regular,bold]=await loadFonts();const pdf=new jsPDF({unit:'mm',format:'a4',compress:true});
 pdf.addFileToVFS('regular.ttf',regular);pdf.addFont('regular.ttf','Doc','normal');pdf.addFileToVFS('bold.ttf',bold);pdf.addFont('bold.ttf','Doc','bold');pdf.setFont('Doc');pdf.setFontSize(11);pdf.setLineWidth(.2);
 const left=14,width=182;let y=16;
 const page=()=>{pdf.addPage();y=16;};
 const text=(s:string,size=11,strong=false)=>{pdf.setFont('Doc',strong?'bold':'normal');pdf.setFontSize(size);const lines=pdf.splitTextToSize(s,width);const h=lines.length*5;if(y+h>278)page();pdf.text(lines,left,y);y+=h+2;};
 const cell=(s:string,x:number,top:number,w:number,h:number,strong=false)=>{pdf.rect(x,top,w,h);pdf.setFont('Doc',strong?'bold':'normal');pdf.setFontSize(10);pdf.text(pdf.splitTextToSize(s,w-4),x+2,top+5);};
 const c=d.company;
 if(d.kind==='invoice'){
 cell(`${c.bank}\nБанк получателя`,left,y,100,18);cell('БИК',left+100,y,22,9);cell(c.bik??'',left+122,y,60,9);cell('Корр. счёт',left+100,y+9,22,9);cell(c.correspondentAccount??'',left+122,y+9,60,9);y+=18;
 cell(`ИНН ${c.inn}${c.kpp?'   КПП '+c.kpp:''}\n${c.legalName||c.name}\nПолучатель`,left,y,100,30);cell('Р/с',left+100,y,22,30);cell(c.account,left+122,y,60,30);y+=38;
 }
 text(`${d.title} № ${d.number} от ${d.date.split('-').reverse().join('.')}`,17,true);pdf.line(left,y-2,left+width,y-2);y+=3;
 text(`Поставщик: ${c.legalName||c.name}${c.inn?', ИНН '+c.inn:''}${c.address?', '+c.address:''}`);
 text(`Покупатель: ${d.buyer}${d.buyerInn?', ИНН '+d.buyerInn:''}${d.buyerAddress?', '+d.buyerAddress:''}`);
 if(d.planned)text('По заказу. Передача товара ещё не подтверждена.',10);
 y+=2;
 const widths=[9,81,12,22,26,32],heads=['№','Наименование товара','Ед.','Кол-во','Цена, руб.','Сумма, руб.'];
 const header=()=>{let x=left;heads.forEach((v,i)=>{cell(v,x,y,widths[i],10,true);x+=widths[i];});y+=10;};header();
 d.rows.forEach((r,i)=>{pdf.setFont('Doc','normal');pdf.setFontSize(10);const name=r.name+(r.packSize>1?`\nУпаковка: ${r.packSize} шт.`:'');const h=Math.max(10,pdf.splitTextToSize(name,77).length*4.2+5);if(y+h>265){page();header();}let x=left;[String(i+1),name,'шт.',String(r.qty),money(r.price),money(r.sum)].forEach((s,j)=>{cell(s,x,y,widths[j],h);x+=widths[j];});y+=h;});
 if(y+45>278)page();y+=7;text(`Итого: ${money(d.total)} руб.`,13,true);text(`Всего наименований ${d.rows.length}, на сумму ${money(d.total)} руб.`);text(rublesInWords(d.total),11,true);y+=9;
 text(d.kind==='invoice'?'Подпись ____________________    Расшифровка ____________________':'Отпустил ____________________    Получил ____________________');
 pdf.setProperties({title:`${d.title} № ${d.number}`,author:c.legalName||c.name});return pdf.output('blob');
}
