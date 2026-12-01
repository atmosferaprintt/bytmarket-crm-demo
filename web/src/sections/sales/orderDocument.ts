import type { DB, Order } from '../../data/types';
export type DocumentKind = 'invoice' | 'waybill';
export function orderDocument(db: DB, order: Order, kind: DocumentKind) {
  const company = {...db.settings.company};
  const client = db.clients.find(c=>c.id===order.clientId);
  const point = client?.points.find(p=>p.id===order.pointId) ?? client?.points[0];
  const shipped = kind==='waybill' && order.lines.some(l=>l.shipped>0);
  const rows = order.lines.map(l=>({name: db.products.find(p=>p.id===l.productId)?.name ?? l.productId, qty:shipped?l.shipped:l.qty, price:l.price, packSize:l.packSize, pack:l.pack})).filter(l=>l.qty>0).map(l=>({...l,sum:l.qty*l.price}));
  const warnings:string[]=[];
  if(!company.legalName || !company.inn || !company.address) warnings.push('Заполните название получателя, ИНН и адрес в настройках компании.');
  if(kind==='invoice') {
    if(!company.bank || !company.account || !company.bik || !company.correspondentAccount) warnings.push('Банковские реквизиты заполнены не полностью.');
    if(company.correspondentAccount && company.correspondentAccount.replace(/\s/g,'').length!==20) warnings.push('В корреспондентском счёте не 20 цифр. В документ попадёт номер из настроек без исправлений.');
  }
  return {kind,title:kind==='invoice'?'Счёт на оплату':'Расходная накладная',number:order.number,date:db.meta.today,company,buyer:client?.name??'Покупатель',buyerInn:client?.inn??'',buyerAddress:point?.address??'',rows,total:rows.reduce((n,l)=>n+l.sum,0),warnings,planned:kind==='waybill'&&!shipped};
}
export type OrderDocument = ReturnType<typeof orderDocument>;
