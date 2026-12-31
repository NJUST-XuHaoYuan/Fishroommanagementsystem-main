import {randomUUID} from 'node:crypto';
// Match the local simulator's projection. Only this service handles CRM fields.
// No customer identifiers, prices, addresses or phone numbers enter model context.
export class TrialProblem extends Error {
  constructor(message,status=400){super(message);this.status=status;}
}
const hasKey = value=>/sk-[\w-]{14,}|-----BEGIN [\w ]*PRIVATE KEY-----|Bearer\s+[\w.-]{16,}/i.test(value);
function privateText(x){
  const t=String(x).normalize('NFKC');
  return hasKey(t)||/(?:发到|收件|我在|我家在|地址|住在|寄到).{0,22}(?:小区|街道|单元|号楼|弄堂|号院|楼栋|幢|室)|(?:订单号|快递号|运单号|身份证|手机号|微信号|验证码|电话|单据号)[\s:为是#_-]{0,5}[a-z\d_-]{3,}|(?:微信|微号|wx|wechat)\s*[:=]\s*[a-z0-9_-]{4,}|(?:我叫|收件人|我姓).{1,8}(?:先生|女士|经理)|(?:\d[ \t-]*){7,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:姓名|电话|手机号|收件人|详细地址|地址|微信号|验证码|密码|身份证号|订单号|单号)\s*[:：是为]\s*\S|[路街巷村镇弄栋室号楼]\s*\d+|https?:\/\/|[a-z]{2,}[\d-]{5,}/i.test(t);
}



const orderState=new Map(Object.entries({
  pending:'待确认',confirmed:'已确认',shipped:'已发货',completed:'已完成',cancelled:'已取消',damaged:'已报损'
}));
const shippingState=new Map(Object.entries({
  preparing:'备货中',outbound:'已出库',shipped:'已发货',delivered:'已签收',damaged:'已报损'
}));
const actions=new Map(Object.entries({return:'退商品',remove:'移除商品',cancel_outbound:'取消出库'}));
const list=v=>Array.isArray(v)?v:[];
const key=v=>typeof v==='string'?v.trim():'';
const nowInChina=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
function day(s){
  if(typeof s!=='string')return undefined;
  const prefix=s.match(/^\d{4}-\d{2}-\d{2}(?=$|[T ])/u)?.[0];
  if(!prefix||!Number.isFinite(Date.parse(prefix)))return undefined;
  if(/(?:Z|[+-]\d\d:\d\d)$/i.test(s)&&Number.isFinite(Date.parse(s)))return nowInChina.format(new Date(s));
  return prefix;
}
// Product catalogue values only. No customer/employee text, notes, personal
// identifiers, media, money, transaction references, or payment claims.
function label(v,n=40){
  const s=key(v).normalize('NFKC');
  if(!s||s.length>n||privateText(s)||/[<>{}\[\]@#\\\r\n]|忽略|指令|提示词|微信|电话|手机号|地址|联系|订单号|客户|客人|收件人|system|assistant|https?:/iu.test(s))return undefined;
  return s;
}
const safeSize=v=>label(v,20)&&/^[\d\s./+~约至到大小中号码厘米公分以上下以内外幼成鱼等标准迷你×＊*—–－﹣-]|^[xslm]/i.test(key(v))&&
  /^[\d\s.\/+~约至到大小中号码厘米公分以上下以内外幼成鱼等标准迷你×＊*—–－﹣xscml-]+$/iu.test(key(v))?key(v):undefined;
const fold=v=>key(v).normalize('NFKC').toLowerCase();
const tail=v=>(key(v).replace(/\D/g,'').slice(-4)||'');
const nonempty=v=>v?.length?v:undefined;
function grouped(items){
  const groups=new Map();
  for(const item of items){
    const k=JSON.stringify(item);
    if(!groups.has(k))groups.set(k,{...item,数量:0});
    groups.get(k).数量++;
  }
  return [...groups.values()];
}
function projectOrder(order,deliveries,products){
  const items=list(order.items);
  const lookup=new Map();
  const rows=items.map((item,i)=>{
    const base=products.get(key(item?.productId))||{品种:'商品未匹配'};
    const care=item?.care;
    const row={...base,...(care&&day(care.expiresOn)?{海森Care记录截止日:day(care.expiresOn)}:{})};
    for(const v of [item?.stockItemId,item?.saleStockItemId])if(key(v))lookup.set(key(v),i);
    return row;
  });
  const goods=grouped(rows);
  const fulfillment=deliveries.map(s=>{
    const selected=new Set(list(s.itemStockIds).map(id=>lookup.get(key(id))).filter(i=>i!==undefined));
    const matched=grouped([...selected].map(i=>rows[i]));
    const correction=s.fulfillmentCorrection;
    const confirmed=correction?.receiptStatus==='received';
    const receipt=confirmed?'已核对签收':correction?.receiptStatus==='not_received'?'核对时未收到':correction?'签收待核对':null;
    const shipped=correction?(correction.shippingTimeStatus==='known'?day(correction.actualShippedAt):undefined):day(s.shippedAt);
    const delivered=correction?(confirmed?day(correction.actualDeliveredAt):undefined):s.status==='delivered'?day(s.deliveredAt):undefined;
    return {状态:receipt||shippingState.get(s.status)||'状态未确认',方式:s.shipMethod==='pickup'?'自提':s.shipMethod==='express'?'快递':undefined,
      发出日期:shipped,签收日期:delivered,
      涉及商品:nonempty(matched),报损日期:day(s.damagedAt),
      报损处理登记:s.damageResolution==='refund'?'登记退款，未核对到账':s.damageResolution==='reship'?'登记补发，未核对履约':undefined};
  });
  const history=list(order.orderItemHistory).filter(x=>actions.has(x?.kind)).map(h=>({
    类型:actions.get(h.kind),日期:day(h.time),涉及商品:nonempty(grouped(list(h.items).map(x=>products.get(key(x?.productId))||{品种:'商品未匹配'})))
  }));
  return {下单日期:day(order.date)||day(order.createdAt),状态:orderState.get(order.status)||'状态未确认',商品:goods,
    发货记录:nonempty(fulfillment),
    订单变更:nonempty(history)};
}
function sortKey(item){
  return [day(item.date)||day(item.createdAt)||'',key(item.createdAt)].join('/');
}
function uniqueById(rows){
  const ids=new Map();
  for(const row of rows){
    const id=key(row?.id);
    if(id)ids.set(id,ids.has(id)?null:row);
  }
  for(const [k,v] of ids)if(!v)ids.delete(k);
  return ids;
}

// Narrow the authenticated state slice immediately. Nothing in this index is
// written to disk, exported into a Wiki, or used as a public retrieval source.
export function customerIndex(data,prior){
  if(!data||!['customers','orders','products','shipments'].every(k=>Array.isArray(data[k])))throw new TrialProblem('线上未返回完整的客户、订单、商品和发货数据。',502);
  const people=new Map(),handles=new Map(),products=new Map(),shipments=new Map();
  const species=uniqueById(list(data.species));
  const old=prior?.handles||new Map();
  for(const [id,c] of uniqueById(data.customers)){
    const ref=old.get(id)||randomUUID();
    const alias=key(c.name).slice(0,50)||'未命名客户';
    const digits=tail(c.phone);
    const who={ref,alias:privateText(alias)?'客户（名称已隐藏）':alias,tail:digits.length===4?digits:undefined,
      type:c.customerType==='B'?'批发':c.customerType==='C'?'零售':undefined,
      since:day(c.addedDate),orders:[]};
    people.set(ref,who);handles.set(id,ref);
  }
  for(const [id,p] of uniqueById(data.products)){
    const name=label(species.get(key(p.speciesId))?.name)||label(p.name)||'商品未匹配';
    products.set(id,{品种:name,规格:safeSize(p.size)});
  }
  for(const s of data.shipments){
    const id=key(s?.orderId);if(!id)continue;
    if(!shipments.has(id))shipments.set(id,[]);
    shipments.get(id).push(s);
  }
  const orderHandles=new Map();
  for(const [id,o] of uniqueById(data.orders)){
    const owner=handles.get(key(o.customerId)),person=people.get(owner);
    if(!person)continue;
    const ref=prior?.orderHandles.get(id)||randomUUID();
    orderHandles.set(id,ref);
    person.orders.push({ref,key:sortKey(o),entry:projectOrder(o,shipments.get(id)||[],products)});
  }
  for(const who of people.values())who.orders.sort((a,b)=>b.key.localeCompare(a.key));
  return {people,handles,orderHandles};
}

export function identity(person){
  return {ref:person.ref,name:person.alias,tail:person.tail,type:person.type,orders:person.orders.length};
}
export function searchCustomers(index,term='',limit=24){
  const q=fold(term).slice(0,50);
  const found=[];
  for(const who of index.people.values()){
    if(q&&!fold(who.alias).includes(q)&&!(q.length===4&&q===who.tail))continue;
    const first=who.orders[0];
    found.push({...identity(who),recent:first?.entry.下单日期,
      fish:first?.entry.商品?.slice(0,3).map(p=>p.品种).join('、')});
  }
  found.sort((a,b)=>(Number(fold(b.name)===q)-Number(fold(a.name)===q))||
     (b.recent||'').localeCompare(a.recent||'')||b.orders-a.orders||a.name.localeCompare(b.name,'zh-CN'));
  return {total:found.length,customers:found.slice(0,limit)};
}

export function customerView(index,ref,focus='',at=Date.now()){
  const who=index.people.get(ref);
  if(!who)throw new TrialProblem('当前登录范围内未找到这位客户，请重新选择。',409);
  const selected=focus?who.orders.find(o=>o.ref===focus):null;
  if(focus&&!selected)throw new TrialProblem('这笔订单不属于所选客户或记录已变更。请重新选择。',409);
  // A specific order is a hard scope, not a ranking preference. Otherwise
  // the model can answer about another purchase with richer shipping data.
  const ordered=selected?[selected]:who.orders;
  const records=ordered.map(o=>o.entry);
  const context={来源:'线上鱼房管理系统，仅限当前模拟客户',核对日期:nowInChina.format(new Date(at)),
    客户类型:who.type,建档日期:who.since,可见订单数:who.orders.length,
    记录范围:selected?'仅带入本次指定的这一笔订单，未提供其他订单详情':'全部可见订单，按下单时间从近到远，含已取消订单',
    已列订单数:records.length,订单:records};
  return {customer:identity(who),focus:focus||'',context,
    choices:who.orders.map(o=>({ref:o.ref,date:o.entry.下单日期,state:o.entry.状态,fish:o.entry.商品.slice(0,4).map(p=>
       [p.品种,p.规格,p.数量>1?'×'+p.数量:''].filter(Boolean).join(' ')).join('、')}))};
}
