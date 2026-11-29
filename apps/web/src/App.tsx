import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import './App.css'
import './UX.css'
import './Dashboard.css'
import { AuthGate } from './AuthGate'
import { useEmployeeAuth } from './employeeAuthContext'
import { EmployeeManager } from './EmployeeManager'

const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? ''

interface Variant { id:number; productId:number; productName:string; brand:string|null; category:string|null; sku:string; barcode:string|null; size:string; color:string; priceCents:number; isActive:boolean; productIsActive:boolean }
interface CartLine { variant:Variant; qty:number }
interface Customer { id:number; name:string; phone:string|null; email:string|null; points:number }
interface Receipt { receiptUuid:string; receiptNo:string; status:string; cashierName:string|null; subtotalCents:number; discountCents:number; taxCents:number; totalCents:number; createdAtDevice:string; items:Array<{variantId:number;sku:string;name:string;size:string;color:string;qty:number;lineTotalCents:number}>; payments:Array<{method:string;amountCents:number}> }
interface SyncOp { opId:string; deviceSeq:number; type:'sale'|'return'; payload:Record<string,unknown> }
interface SyncError { code:string; message:string; retryable:boolean }
type View='home'|'pos'|'products'|'inventory'|'receipts'|'customers'|'reports'|'sync'|'settings'|'employees'

const money=(cents:number,currency='AUD')=>new Intl.NumberFormat('en-LK',{style:'currency',currency}).format(cents/100)
const readStored=<T,>(key:string,fallback:T):T=>{try{const value=localStorage.getItem(key);return value?JSON.parse(value) as T:fallback}catch{return fallback}}

class ApiError extends Error {
 readonly status:number
 constructor(message:string,status:number){super(message);this.name='ApiError';this.status=status}
}

function makeSaleOperation(deviceSeq:number,payload:Record<string,unknown>):SyncOp {
 return {
  opId:crypto.randomUUID(),deviceSeq,type:'sale',
  payload:{
   ...payload,
   receiptUuid:crypto.randomUUID(),
   receiptNo:`REC-${Date.now().toString().slice(-8)}`,
   createdAtDevice:new Date().toISOString(),
  },
 }
}

function queuedQuantity(queue:SyncOp[],variantId:number):number {
 return queue.reduce((sum,op)=>{
  if(op.type!=='sale'||!Array.isArray(op.payload.items))return sum
  const qty=op.payload.items.reduce((lineSum,item)=>{
   if(!item||typeof item!=='object')return lineSum
   const line=item as {variantId?:unknown;qty?:unknown}
   return line.variantId===variantId&&typeof line.qty==='number'?lineSum+line.qty:lineSum
  },0)
  return sum+qty
 },0)
}

function Icon({name,size=20}:{name:string;size?:number}) {
  const paths:Record<string,ReactNode>={
    grid:<><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></>,
    cart:<><circle cx="9" cy="20" r="1"/><circle cx="19" cy="20" r="1"/><path d="M2 3h2l2.4 11.4a2 2 0 0 0 2 1.6h9.8a2 2 0 0 0 2-1.6L22 7H5"/></>,
    box:<><path d="m12 3 9 5-9 5-9-5 9-5Z"/><path d="M3 8v9l9 5 9-5V8M12 13v9"/></>,
    inventory:<><rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h8M8 11h8M8 15h5"/></>,
    chart:<><path d="M3 3v18h18"/><path d="m7 14 4-4 4 3 6-7"/><path d="M17 6h4v4"/></>,
    store:<><path d="M3 10h18l-2-7H5l-2 7Z"/><path d="M5 10v11h14V10M9 21v-7h6v7"/></>,
    home:<><path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-6v-7h-4v7H4a1 1 0 0 1-1-1V10Z"/></>,
    users:<><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/></>,
    receipt:<><path d="M4 2v20l3-2 2 2 3-2 3 2 3-2 2 2V2l-2 2-3-2-3 2-3-2-3 2-2-2Z"/><path d="M8 8h8M8 12h8M8 16h5"/></>,
    sync:<><path d="M20 11a8 8 0 0 0-14.5-4.5L3 9M3 4v5h5M4 13a8 8 0 0 0 14.5 4.5L21 15M16 20h5v-5"/></>,
    settings:<><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.93 4.93l2.12 2.12M16.95 16.95l2.12 2.12M2 12h3M19 12h3M4.93 19.07l2.12-2.12M16.95 7.05l2.12-2.12"/></>,
    search:<><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></>, plus:<path d="M12 5v14M5 12h14"/>, minus:<path d="M5 12h14"/>, trash:<><path d="M3 6h18M8 6V3h8v3M19 6l-1 15H6L5 6M10 10v7M14 10v7"/></>
  }
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>
}

function PosApp(){
 const {employee,sessionToken,logout}=useEmployeeAuth()
 const [token]=useState(()=>localStorage.getItem('darimac_token')??'')
 const [tempToken,setTempToken]=useState(token)
 const [apiUrl,setApiUrl]=useState(()=>localStorage.getItem('darimac_api')??API_URL)
 const [apiUrlInput,setApiUrlInput]=useState(apiUrl)
 const [tab,setTabState]=useState<View>('home')
 const [catalog,setCatalog]=useState<Variant[]>(()=>readStored('darimac_catalog',[]))
 const [stock,setStock]=useState<Record<number,number>>(()=>readStored('darimac_stock',{}))
 const [store,setStore]=useState(()=>readStored('darimac_store',{id:0,code:'MAIN',name:'Darimac Boutique',currency:'AUD',taxRateBp:0}))
 const [device,setDevice]=useState(()=>readStored('darimac_device',{id:0,code:'01'}))
 const [cart,setCart]=useState<CartLine[]>(()=>readStored('darimac_cart',[]))
 const [search,setSearch]=useState(''); const [category,setCategory]=useState('All')
 const [customers,setCustomers]=useState<Customer[]>(()=>readStored('darimac_customers',[])); const [customerId,setCustomerId]=useState<number|null>(null)
 const [cashier,setCashier]=useState(()=>employee.displayName)
 const [discountType,setDiscountType]=useState<'none'|'percent'|'fixed'>('none'); const [discountInput,setDiscountInput]=useState('')
 const [paymentMethod,setPaymentMethod]=useState<'cash'|'card'>('cash'); const [tendered,setTendered]=useState('')
 const [receipts,setReceipts]=useState<Receipt[]>(()=>readStored('darimac_receipts',[])); const [receiptSearch,setReceiptSearch]=useState('')
 const [queue,setQueue]=useState<SyncOp[]>(()=>readStored('darimac_queue',[]))
 const [online,setOnline]=useState(navigator.onLine); const [serverAvailable,setServerAvailable]=useState(false)
 const [loading,setLoading]=useState(false); const [busy,setBusy]=useState(false); const [toast,setToast]=useState(''); const [apiMessage,setApiMessage]=useState('')
 const [syncErrors,setSyncErrors]=useState<Record<string,SyncError>>(()=>readStored('darimac_sync_errors',{}))

 const headers=useMemo(()=>({'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})}),[token])
 const employeeHeaders=useMemo(()=>({...headers,'X-Employee-Session':sessionToken}),[headers,sessionToken])
 const setTab=(next:View)=>{
  const allowed=employee.role==='admin'||['home','pos','receipts','customers','sync'].includes(next)
  if(!allowed){setToast('This area is available to administrators only');return}
  setTabState(next)
 }
 const handleEmployeeError=useCallback((message:string)=>{setApiMessage(message);setToast(message)},[])

 useEffect(()=>{localStorage.setItem('darimac_queue',JSON.stringify(queue))},[queue])
 useEffect(()=>{localStorage.setItem('darimac_sync_errors',JSON.stringify(syncErrors))},[syncErrors])
 useEffect(()=>{localStorage.setItem('darimac_cart',JSON.stringify(cart))},[cart])
 useEffect(()=>{const on=()=>setOnline(true),off=()=>setOnline(false);window.addEventListener('online',on);window.addEventListener('offline',off);return()=>{window.removeEventListener('online',on);window.removeEventListener('offline',off)}},[])
 useEffect(()=>{if(toast){const t=setTimeout(()=>setToast(''),3000);return()=>clearTimeout(t)}},[toast])

 const authFetch=useCallback(async(path:string,init?:RequestInit)=>{
  const base=apiUrl.trim().replace(/\/+$/,'')
  const r=await fetch(`${base}${path}`,{...init,headers:{...employeeHeaders,...init?.headers}})
  const data=await r.json().catch(()=>({error:`Request failed (${r.status})`}))
  if(!r.ok){
   const detail=Array.isArray(data.details)?data.details.map((i:{path?:unknown[];message?:string})=>`${Array.isArray(i.path)&&i.path.length?`${i.path.join('.')}: `:''}${i.message??'Invalid value'}`).join('; '):''
   throw new ApiError(`${data.message??data.error??`Request failed (${r.status})`}${detail?`: ${detail}`:''}`,r.status)
  }
  return data
 },[apiUrl,employeeHeaders])
 const loadCatalog=useCallback(async()=>{
  const d=await authFetch('/api/catalog')
  const active=d.variants.filter((v:Variant)=>v.isActive&&v.productIsActive)
  const levels=Object.fromEntries(d.stock.map((x:{variantId:number;qtyOnHand:number})=>[x.variantId,x.qtyOnHand]))
  setCatalog(active);setStock(levels);setStore(d.store);setDevice(d.device)
  localStorage.setItem('darimac_catalog',JSON.stringify(active));localStorage.setItem('darimac_stock',JSON.stringify(levels));localStorage.setItem('darimac_store',JSON.stringify(d.store));localStorage.setItem('darimac_device',JSON.stringify(d.device))
 },[authFetch])
 const loadCustomers=useCallback(async()=>{
  const d=await authFetch('/api/customers')
  setCustomers(d.customers);localStorage.setItem('darimac_customers',JSON.stringify(d.customers))
 },[authFetch])
 const loadReceipts=useCallback(async()=>{
  const d=await authFetch('/api/receipts')
  setReceipts(d.receipts);localStorage.setItem('darimac_receipts',JSON.stringify(d.receipts))
 },[authFetch])
 const refreshData=useCallback(async()=>{
  let reachedServer=false
  setLoading(true);setApiMessage('')
  try{
   const base=apiUrl.trim().replace(/\/+$/,'')
   const health=await fetch(`${base}/api/health`)
   if(!health.ok)throw new Error(`API health check failed (${health.status})`)
   reachedServer=true
   setServerAvailable(true)
   if(token){
    const results=await Promise.allSettled([loadCatalog(),loadCustomers(),loadReceipts()])
    const failed=results.find((r):r is PromiseRejectedResult=>r.status==='rejected')
    if(failed)throw failed.reason
   }
  }catch(e){
   if(!reachedServer)setServerAvailable(false)
   setApiMessage(e instanceof Error?e.message:'Cannot reach the API. Check the server address and network.')
  }finally{setLoading(false)}
 },[apiUrl,token,loadCatalog,loadCustomers,loadReceipts])
 useEffect(()=>{
  const timer=window.setTimeout(()=>{void refreshData()},0)
  return()=>window.clearTimeout(timer)
 },[refreshData])

 const categories=useMemo(()=>['All',...Array.from(new Set(catalog.map(v=>v.category).filter((c):c is string=>Boolean(c))))],[catalog])
 const visible=useMemo(()=>catalog.filter(v=>{const text=`${v.productName} ${v.brand??''} ${v.sku} ${v.barcode??''} ${v.color} ${v.size}`.toLowerCase();return(category==='All'||v.category===category)&&text.includes(search.trim().toLowerCase())}),[catalog,category,search])
 const subtotal=cart.reduce((s,l)=>s+l.variant.priceCents*l.qty,0)
 const discountValue=Number(discountInput)||0
 const discountBasisPoints=Math.round(discountValue*100)
 const discountAmountCents=Math.round(discountValue*100)
 const discountCents=discountType==='percent'?Math.round(subtotal*discountBasisPoints/10000):discountType==='fixed'?Math.min(discountAmountCents,subtotal):0
 const taxable=Math.max(0,subtotal-discountCents); const taxCents=Math.round(taxable*store.taxRateBp/10000); const total=taxable+taxCents
 const availableStock=(variantId:number)=>Math.max(0,(stock[variantId]??0)-queuedQuantity(queue,variantId))

 const addToCart=(v:Variant)=>{
  const available=availableStock(v.id)
  const existing=cart.find(l=>l.variant.id===v.id)
  if(available<=0||(existing&&existing.qty>=available)){setToast('This item is out of stock');return}
  setCart(p=>{const line=p.find(l=>l.variant.id===v.id);return line?p.map(l=>l.variant.id===v.id?{...l,qty:l.qty+1}:l):[...p,{variant:v,qty:1}]})
 }
 const changeQty=(id:number,delta:number)=>{
  const line=cart.find(l=>l.variant.id===id)
  if(delta>0&&line&&line.qty>=availableStock(id)){setToast('No more stock is available for this item');return}
  setCart(p=>p.flatMap(l=>{if(l.variant.id!==id)return[l];const qty=l.qty+delta;return qty<1?[]:[{...l,qty}]}))
 }
 const saveSettings=()=>{
  const normalizedUrl=apiUrlInput.trim().replace(/\/+$/,'')
  if(tempToken.trim()!==token){setToast('Sign out before switching this register to another device token.');return}
  localStorage.setItem('darimac_api',normalizedUrl)
  setApiUrl(normalizedUrl);setApiUrlInput(normalizedUrl);setToast('Settings saved. Checking connection…')
 }
 const testConnection=async()=>{
  setLoading(true);setApiMessage('')
  try{
   const base=apiUrlInput.trim().replace(/\/+$/,'')
   const r=await fetch(`${base}/api/health`)
   if(!r.ok)throw new Error(`API health check failed (${r.status})`)
   setServerAvailable(true);setToast('API is reachable')
  }catch(e){setServerAvailable(false);setApiMessage(e instanceof Error?e.message:'Cannot reach the API server')}
  finally{setLoading(false)}
 }

 const checkout=async()=>{
  if(busy)return
  if(!token){setToast('Set up this terminal with its device token before taking a sale');setTab('settings');return}
  if(!cart.length){setToast('Add at least one product to the sale');return}
  if(discountType==='percent'&&(discountValue<0||discountValue>100)){setToast('Discount percentage must be between 0 and 100');return}
  if(discountValue<0){setToast('Discount cannot be negative');return}
  const tenderedCents=tendered===''?null:Math.round(Number(tendered)*100)
  if(paymentMethod==='cash'&&tenderedCents!==null&&tenderedCents<total){setToast('Cash received cannot be less than the amount due');return}
  if(paymentMethod==='cash'&&tendered!==''&&!Number.isFinite(tenderedCents)){setToast('Enter a valid cash amount');return}
  const op=makeSaleOperation(Number(localStorage.getItem('darimac_seq')??0)+1,{
    customerId,cashierName:employee.displayName,
    subtotalCents:subtotal,discountType,discountValue:discountType==='none'?0:discountType==='percent'?discountBasisPoints:discountAmountCents,
    discountCents,taxRateBp:store.taxRateBp,taxCents,totalCents:total,
    items:cart.map(l=>({variantId:l.variant.id,skuSnapshot:l.variant.sku,nameSnapshot:l.variant.productName,sizeSnapshot:l.variant.size,colorSnapshot:l.variant.color,qty:l.qty,unitPriceCents:l.variant.priceCents,lineDiscountCents:0,promotionId:null,lineTotalCents:l.variant.priceCents*l.qty})),
    payments:[{method:paymentMethod,amountCents:total,tenderedCents:paymentMethod==='cash'?tenderedCents:null,changeCents:paymentMethod==='cash'&&tenderedCents!==null?Math.max(0,tenderedCents-total):null}],
   })
  localStorage.setItem('darimac_seq',String(op.deviceSeq))
  const queueSale=(message:string)=>{setQueue(p=>[...p,op]);setCart([]);setTendered('');setToast(message)}
  if(!online||!serverAvailable){queueSale('Sale saved on this device. It will sync when the server is available.');return}
  setBusy(true)
  try{
   const d=await authFetch('/api/sync',{method:'POST',body:JSON.stringify({ops:[op]})})
   const result=d.results.find((r:{opId:string})=>r.opId===op.opId)
   if(!result){setApiMessage('The server did not confirm this sale. Check Sync Queue before trying again.');setToast('Sale needs confirmation');return}
   if(result.status==='error'){
    if(result.retryable)queueSale(`Sale saved for retry: ${result.message}`)
    else{setApiMessage(result.message);setToast(`Sale not completed: ${result.message}`)}
    return
   }
   setCart([]);setTendered('');setDiscountInput('');setDiscountType('none')
   setToast(`Sale complete · ${result.receiptNo??'Receipt saved'}`)
   await Promise.allSettled([loadCatalog(),loadReceipts()])
  }catch(e){
   if(e instanceof TypeError||(e instanceof ApiError&&e.status>=500))queueSale('Connection lost. Sale saved on this device for syncing.')
   else{const message=e instanceof Error?e.message:'Sale could not be completed';setApiMessage(message);setToast(message)}
  }finally{setBusy(false)}
 }
 const syncQueue=async()=>{
  if(busy||!token||!queue.length||!online||!serverAvailable)return
  setBusy(true)
  const resultsById=new Map<string,{status:'accepted'|'duplicate'|'error';code?:string;message?:string;retryable?:boolean}>()
  try{
   for(let start=0;start<queue.length;start+=100){
    const batch=queue.slice(start,start+100)
    const response=await authFetch('/api/sync',{method:'POST',body:JSON.stringify({ops:batch})})
    for(const result of response.results)resultsById.set(result.opId,result)
   }
   const succeeded=new Set<string>()
   const errors:Record<string,SyncError>={}
   for(const op of queue){
    const result=resultsById.get(op.opId)
    if(result?.status==='accepted'||result?.status==='duplicate')succeeded.add(op.opId)
    else if(result?.status==='error')errors[op.opId]={code:result.code??'sync_error',message:result.message??'Sync failed',retryable:Boolean(result.retryable)}
    else errors[op.opId]={code:'no_response',message:'No result received. Retry sync.',retryable:true}
   }
   setQueue(p=>p.filter(op=>!succeeded.has(op.opId)))
   setSyncErrors(p=>{const next={...p};for(const id of succeeded)delete next[id];return{...next,...errors}})
   const errorCount=Object.keys(errors).length
   setToast(errorCount?`${succeeded.size} synced; ${errorCount} need attention`:`${succeeded.size} sale${succeeded.size===1?'':'s'} synced`)
   if(succeeded.size)await Promise.allSettled([loadCatalog(),loadReceipts()])
  }catch(e){const message=e instanceof Error?e.message:'Sync failed';setApiMessage(message);setToast(`Sync failed: ${message}`)}
  finally{setBusy(false)}
 }
 const discardQueued=(opId:string)=>{
  setQueue(p=>p.filter(op=>op.opId!==opId))
  setSyncErrors(p=>{const next={...p};delete next[opId];return next})
 }

 const filteredReceipts=receipts.filter(r=>`${r.receiptNo} ${r.cashierName??''}`.toLowerCase().includes(receiptSearch.toLowerCase()))
 const connectionLabel=!online?'Browser offline':serverAvailable?'Connected':'API unavailable'
 const todayKey=new Date().toLocaleDateString()
 const todayReceipts=receipts.filter(r=>new Date(r.createdAtDevice).toLocaleDateString()===todayKey)
 const todaySales=todayReceipts.reduce((sum,r)=>sum+r.totalCents,0)
 const todayUnits=todayReceipts.reduce((sum,r)=>sum+r.items.reduce((qty,item)=>qty+item.qty,0),0)
 const dashboardSyncStatus=!token?'Device setup required':!online||!serverAvailable?'Waiting for connection':queue.length?`${queue.length} sale${queue.length===1?'':'s'} pending`:'All changes synced'
 const dashboardTiles:Array<{title:string;description:string;icon:string;view:View}>= [
  {title:'New Sale',description:'Scan and sell products',icon:'cart',view:'pos'},
  {title:'Products',description:'Manage clothing items',icon:'box',view:'products'},
  {title:'Inventory',description:'Stock and adjustments',icon:'inventory',view:'inventory'},
  {title:'Sales History',description:'Receipts and returns',icon:'receipt',view:'receipts'},
  {title:'Customers',description:'Customer and loyalty records',icon:'users',view:'customers'},
  {title:'Reports',description:'Sales and business reports',icon:'chart',view:'reports'},
  {title:'Employees',description:'Manage staff accounts and access',icon:'users',view:'employees'},
 ]

 return <div className={`app-shell ${tab==='home'?'home-shell':''} ${employee.role==='cashier'?'cashier-shell':''}`}>
  <aside className="sidebar"><div className="brand"><div className="brand-mark">D</div><div><strong>DARIMAC</strong><span>POS System</span></div></div>
   <nav><button className={tab==='home'?'active':''} onClick={()=>setTab('home')}><Icon name="home"/><span>Dashboard</span></button><button className={tab==='pos'?'active':''} onClick={()=>setTab('pos')}><Icon name="cart"/><span>New Sale</span></button><button className={tab==='products'?'active':''} onClick={()=>setTab('products')}><Icon name="box"/><span>Products</span></button><button className={tab==='inventory'?'active':''} onClick={()=>setTab('inventory')}><Icon name="inventory"/><span>Inventory</span></button><button className={tab==='receipts'?'active':''} onClick={()=>setTab('receipts')}><Icon name="receipt"/><span>Sales History</span></button><button className={tab==='customers'?'active':''} onClick={()=>setTab('customers')}><Icon name="users"/><span>Customers</span></button><button className={tab==='reports'?'active':''} onClick={()=>setTab('reports')}><Icon name="chart"/><span>Reports</span></button><button className={tab==='sync'?'active':''} onClick={()=>setTab('sync')}><Icon name="sync"/><span>Sync Queue</span>{queue.length>0&&<b>{queue.length}</b>}</button><button className={tab==='settings'?'active':''} onClick={()=>setTab('settings')}><Icon name="settings"/><span>Settings</span></button></nav>
   <div className="sidebar-bottom"><div className="device"><span className={online&&serverAvailable?'dot':'dot offline'}/><div><strong>{connectionLabel}</strong><small>{store.name}</small></div></div></div>
  </aside>

  <main>
   <div className="employee-bar"><span><strong>{employee.displayName}</strong><small>{employee.role==='admin'?'Administrator':'Cashier'}</small></span><button onClick={()=>void logout().catch((error)=>setToast(error instanceof Error?error.message:'Could not end session'))}>Sign out</button></div>
   {tab==='home'&&<section className="dashboard-shell"><div className="dashboard-card">
    <header className="dashboard-header"><div><h1>Darimac POS</h1><p><Icon name="store" size={15}/><span>{store.name} · POS Device {device.code}</span></p></div><span className={`dashboard-status ${catalog.length?'ready':'setup'}`}><i/>{catalog.length?(online&&serverAvailable?'Connected':'Offline ready'):'Setup needed'}</span></header>
    {!token&&<button className="dashboard-setup" onClick={()=>setTab('settings')}>Connect this register with a device token <span>Open setup →</span></button>}
    <div className="dashboard-grid">{dashboardTiles.filter(tile=>employee.role==='admin'||['pos','receipts','customers'].includes(tile.view)).map(tile=><button type="button" className="dashboard-tile" key={tile.title} onClick={()=>setTab(tile.view)}><Icon name={tile.icon} size={19}/><strong>{tile.title}</strong><span>{tile.description}</span></button>)}</div>
    <footer className="dashboard-footer"><div><span>Sync status</span><button onClick={()=>setTab('sync')}>{queue.length?`${queue.length} sale${queue.length===1?'':'s'} waiting to sync`:'View sync queue'} <span>→</span></button></div><strong className={token&&serverAvailable&&online&&!queue.length?'sync-ok':'sync-wait'}><i/>{dashboardSyncStatus}</strong></footer>
    <div className="dashboard-note">Dashboard overview for your register.</div>
   </div></section>}
   {tab!=='home'&&<>
   <div className={`connection-banner ${serverAvailable&&online?'connected':'disconnected'}`} role="status">
    <span><i/>{!online?'Browser is offline':serverAvailable?'API connected':loading?'Checking API connection':'API unavailable'}{!token?' · Terminal setup required':''}</span>
    <button onClick={()=>void refreshData()} disabled={loading}>{loading?'Checking…':'Refresh'}</button>
   </div>
   {apiMessage&&<div className="error-banner" role="alert"><span>{apiMessage}</span><button onClick={()=>setTab('settings')}>Check settings</button></div>}
   {!token&&<section className="setup-notice"><div><strong>Connect this register to get started</strong><p>Enter the API address and the device token issued for this terminal. Your catalog and sales are protected by that token.</p></div><button className="primary" onClick={()=>setTab('settings')}>Open terminal setup</button></section>}
   {tab==='pos'&&<div className="pos-layout"><section className="catalog-panel"><header className="topbar"><div><p className="eyebrow">{store.name}</p><h1>Point of Sale</h1></div><div className="top-actions"><span className="status-pill"><i/> Register {store.code}</span></div></header>
    <div className="search-row"><label className="search"><Icon name="search"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search name, SKU or barcode"/></label></div>
    <div className="category-tabs">{categories.map(c=><button key={c} className={category===c?'active':''} onClick={()=>setCategory(c)}>{c}</button>)}</div>
    {catalog.length>0&&visible.length===0?<div className="empty-state"><strong>No matching products</strong><span>Try a different product name, SKU, barcode, size, or category.</span><button onClick={()=>{setSearch('');setCategory('All')}}>Clear search</button></div>:null}
    {catalog.length===0&&!loading?<div className="empty-state"><strong>{token?'No products are available':'Your catalog will appear here after setup'}</strong><span>{token?'Check the API connection or confirm that products have been added to the store.':'Use the setup panel to connect this terminal to your backend.'}</span>{!token&&<button onClick={()=>setTab('settings')}>Configure terminal</button>}</div>:null}
    <div className="product-grid">{visible.map(v=>{const available=availableStock(v.id);const cartQty=cart.find(l=>l.variant.id===v.id)?.qty??0;const soldOut=available<=cartQty;const label=available<=0?'Out of stock':soldOut?'All available added':`${available} in stock`;return <button className="product-card" key={v.id} onClick={()=>addToCart(v)} disabled={soldOut}><div className="product-art"><span>{v.productName.split(' ').map(w=>w[0]).join('').slice(0,2)}</span><small>{v.category}</small></div><div className="product-info"><div><strong>{v.productName}</strong><small>{v.size} · {v.color} · {v.sku}</small></div><b>{money(v.priceCents,store.currency)}</b></div><div className={`stock ${soldOut?'out-of-stock':''}`}>{label}</div></button>})}</div>
   </section>
   <aside className="cart-panel"><header><div><p className="eyebrow">Current sale</p><h2>Order</h2></div><button className="clear" onClick={()=>setCart([])} disabled={!cart.length}>Clear</button></header>
    <div className="customer-select"><span>Customer</span><select value={customerId??''} onChange={e=>setCustomerId(e.target.value?Number(e.target.value):null)}><option value="">Walk-in customer</option>{customers.map(c=><option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
    <div className="cart-lines">{cart.length===0?<div className="empty-cart"><div>0</div><strong>No items yet</strong><span>Choose products to start a sale</span></div>:cart.map(l=><div className="cart-line" key={l.variant.id}><div className="line-thumb">{l.variant.productName[0]}</div><div className="line-main"><strong>{l.variant.productName}</strong><small>{l.variant.size} · {l.variant.color}</small><b>{money(l.variant.priceCents*l.qty,store.currency)}</b></div><div className="qty"><button aria-label={`Remove one ${l.variant.productName}`} onClick={()=>changeQty(l.variant.id,-1)}><Icon name="minus" size={14}/></button><span>{l.qty}</span><button aria-label={`Add one ${l.variant.productName}`} disabled={l.qty>=(stock[l.variant.id]??0)} onClick={()=>changeQty(l.variant.id,1)}><Icon name="plus" size={14}/></button></div></div>)}</div>
    <div className="totals"><div className="discount-control"><div><span>Discount</span><select aria-label="Discount type" value={discountType} onChange={e=>{setDiscountType(e.target.value as 'none'|'percent'|'fixed');setDiscountInput('')}}><option value="none">None</option><option value="percent">Percent</option><option value="fixed">Amount</option></select></div>{discountType!=='none'&&<label className="discount-input"><input aria-label={discountType==='percent'?'Discount percent':'Discount amount'} type="number" min="0" max={discountType==='percent'?100:undefined} step={discountType==='percent'?'0.1':'0.01'} value={discountInput} onChange={e=>setDiscountInput(e.target.value)} placeholder={discountType==='percent'?'0–100%':`0.00 ${store.currency}`}/>{discountType==='percent'?'%':store.currency}</label>}</div><dl><div><dt>Subtotal</dt><dd>{money(subtotal,store.currency)}</dd></div>{discountCents>0&&<div><dt>Discount</dt><dd>−{money(discountCents,store.currency)}</dd></div>}<div><dt>Tax</dt><dd>{money(taxCents,store.currency)}</dd></div><div className="grand"><dt>Total due</dt><dd>{money(total,store.currency)}</dd></div></dl></div>
    <div className="payment"><div className="pay-method"><button className={paymentMethod==='cash'?'active':''} onClick={()=>setPaymentMethod('cash')}>Cash</button><button className={paymentMethod==='card'?'active':''} onClick={()=>setPaymentMethod('card')}>Card</button></div>{paymentMethod==='cash'&&<div className="cash-entry"><label>Cash received<input type="number" min="0" step="0.01" value={tendered} onChange={e=>setTendered(e.target.value)} placeholder={(total/100).toFixed(2)}/></label><button onClick={()=>setTendered((total/100).toFixed(2))}>Exact</button>{tendered!==''&&Number(tendered)*100>=total&&<small>Change {money(Math.round(Number(tendered)*100)-total,store.currency)}</small>}</div>}</div>
    <button className="checkout" onClick={checkout} disabled={!cart.length||busy}>{busy?'Processing…':`Charge ${money(total,store.currency)}`}</button>
   </aside></div>}

   {tab==='products'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Store catalog</p><h1>Products</h1><p className="page-description">{catalog.length} active variants available at this register.</p></div><button className="primary" onClick={()=>setTab('pos')}>Start a sale</button></header><label className="search product-search"><Icon name="search"/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search product, SKU, barcode, size or color"/></label>{visible.length===0?<div className="table-empty">{token?'No products found. Refresh the catalog or check the search.':'Connect this register in Settings to load products.'}</div>:<div className="product-admin-grid">{visible.map(v=><article key={v.id}><div className="product-admin-icon"><Icon name="box" size={20}/></div><div className="product-admin-name"><strong>{v.productName}</strong><span>{v.category||'Uncategorized'} · {v.size} · {v.color}</span><small>SKU {v.sku}{v.barcode?` · Barcode ${v.barcode}`:''}</small></div><strong>{money(v.priceCents,store.currency)}</strong></article>)}</div>}</section>}
   {tab==='employees'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Store access</p><h1>Employees</h1><p className="page-description">Create, deactivate, and reset employee accounts for this store.</p></div></header><EmployeeManager authFetch={authFetch} onError={handleEmployeeError}/></section>}

   {tab==='inventory'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Stock overview</p><h1>Inventory</h1><p className="page-description">Current on-hand quantities for this register. Adjustments are managed by an administrator.</p></div><button className="secondary" onClick={()=>void refreshData()} disabled={loading}>{loading?'Refreshing…':'Refresh stock'}</button></header><div className="table-card"><table><thead><tr><th>Product</th><th>SKU</th><th>Size / color</th><th className="right">On hand</th></tr></thead><tbody>{catalog.map(v=><tr key={v.id}><td><strong>{v.productName}</strong><div className="table-subtext">{v.category||'Uncategorized'}</div></td><td>{v.sku}</td><td>{v.size} · {v.color}</td><td className="right"><span className={`stock-count ${(stock[v.id]??0)<=0?'empty':(stock[v.id]??0)<4?'low':''}`}>{stock[v.id]??0}</span></td></tr>)}</tbody></table>{catalog.length===0&&<div className="table-empty">{token?'No inventory data available.':'Connect this register to view inventory.'}</div>}</div></section>}

   {tab==='receipts'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Sales history</p><h1>Receipts</h1></div><label className="search small"><Icon name="search"/><input value={receiptSearch} onChange={e=>setReceiptSearch(e.target.value)} placeholder="Search receipt"/></label></header><div className="table-card"><table><thead><tr><th>Receipt</th><th>Time</th><th>Cashier</th><th>Items</th><th>Status</th><th className="right">Total</th></tr></thead><tbody>{filteredReceipts.map(r=><tr key={r.receiptUuid}><td><strong>{r.receiptNo}</strong></td><td>{new Date(r.createdAtDevice).toLocaleString()}</td><td>{r.cashierName||'—'}</td><td>{r.items.reduce((n,i)=>n+i.qty,0)}</td><td><span className="status-badge">{r.status}</span></td><td className="right"><strong>{money(r.totalCents,store.currency)}</strong></td></tr>)}</tbody></table>{filteredReceipts.length===0&&<div className="table-empty">No receipts found</div>}</div></section>}

   {tab==='customers'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Loyalty directory</p><h1>Customers</h1></div><CustomerCreate onCreate={async data=>{try{await authFetch('/api/customers',{method:'POST',body:JSON.stringify(data)});await loadCustomers();setToast('Customer created');return true}catch(e){const message=e instanceof Error?e.message:'Unable to create customer';setApiMessage(message);setToast(message);return false}}}/></header>{customers.length===0?<div className="empty-state"><strong>No customers yet</strong><span>Create a customer to add them to a sale and track loyalty points.</span></div>:<div className="customer-grid">{customers.map(c=><article key={c.id}><div className="avatar">{c.name.split(' ').map(w=>w[0]).join('').slice(0,2)}</div><div><strong>{c.name}</strong><span>{c.phone||c.email||'No contact details'}</span></div><b>{c.points} pts</b></article>)}</div>}</section>}

   {tab==='reports'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Business overview</p><h1>Reports</h1><p className="page-description">Summary calculated from receipts cached by this register.</p></div><button className="secondary" onClick={()=>void refreshData()} disabled={loading}>{loading?'Refreshing…':'Refresh data'}</button></header><div className="report-stats"><article><span>Sales today</span><strong>{money(todaySales,store.currency)}</strong><small>{todayReceipts.length} completed receipt{todayReceipts.length===1?'':'s'}</small></article><article><span>Items sold today</span><strong>{todayUnits}</strong><small>Units in completed receipts</small></article><article><span>Average receipt</span><strong>{money(todayReceipts.length?Math.round(todaySales/todayReceipts.length):0,store.currency)}</strong><small>Today</small></article><article><span>Pending sync</span><strong>{queue.length}</strong><small>Sale{queue.length===1?'':'s'} stored on this device</small></article></div><div className="report-note">Reports are based on the receipts currently cached for this register. Connect and refresh to load the latest store activity.</div></section>}

   {tab==='sync'&&<section className="page"><header className="page-header"><div><p className="eyebrow">Offline operations</p><h1>Sync Queue</h1><p className="page-description">{queue.length} sale{queue.length===1?'':'s'} waiting. Failed items stay here until they sync or are removed.</p></div><button className="primary" onClick={syncQueue} disabled={!queue.length||busy||!online||!serverAvailable||!token}><Icon name="sync"/> {busy?'Syncing…':'Sync now'}</button></header>{!token&&<div className="inline-notice">Add a device token in Settings before syncing queued sales. <button onClick={()=>setTab('settings')}>Open settings</button></div>}<div className="sync-list">{queue.length?queue.map(op=>{const error=syncErrors[op.opId];return <div className="sync-row" key={op.opId}><div className="sync-icon"><Icon name="receipt"/></div><div><strong>{op.type==='sale'?'Sale transaction':'Return'}</strong><span>Operation {op.opId.slice(0,8)} · Sequence {op.deviceSeq}</span>{error&&<span className="sync-error">{error.code}: {error.message}</span>}</div><div className="sync-actions"><span className={`status-badge ${error?'warning':''}`}>{error?(error.retryable?'Retry needed':'Needs attention'):'Pending'}</span>{error&&!error.retryable&&<button className="text-button" onClick={()=>discardQueued(op.opId)}>Remove</button>}</div></div>}) :<div className="table-empty">Everything is synced. New offline sales will appear here.</div>}</div></section>}

   {tab==='settings'&&<section className="page narrow"><header className="page-header"><div><p className="eyebrow">Terminal setup</p><h1>Settings</h1><p className="page-description">Connect this register to the backend and identify the cashier.</p></div></header><div className="settings-card"><label>API server address<input value={apiUrlInput} onChange={e=>setApiUrlInput(e.target.value)} placeholder="Leave blank to use the current host"/><small>For local development, the web app forwards /api requests to localhost:8787.</small></label><label>Device token<input type="password" autoComplete="off" value={tempToken} onChange={e=>setTempToken(e.target.value)} placeholder="Paste the token issued for this register"/><small>Required for protected catalog, customer, receipt, and sync endpoints.</small></label><label>Cashier name<input value={cashier} onChange={e=>setCashier(e.target.value)} placeholder="e.g. A. Perera"/></label><div className="settings-actions"><button className="primary" onClick={saveSettings} disabled={!tempToken.trim()}>Save and connect</button><button className="secondary" onClick={testConnection} disabled={loading}>{loading?'Testing…':'Test connection'}</button></div></div><p className="setup-help">Need a device token? Ask the administrator to register this terminal. The token is shown only once when created.</p></section>}
   </>}
  </main>{toast&&<div className="toast">{toast}</div>}</div>
}

function CustomerCreate({onCreate}:{onCreate:(v:{name:string;phone?:string;email?:string})=>Promise<boolean>}){
 const [open,setOpen]=useState(false);const [name,setName]=useState('');const [phone,setPhone]=useState('');const [email,setEmail]=useState('');const [saving,setSaving]=useState(false)
 if(!open)return <button className="primary" onClick={()=>setOpen(true)}>New customer</button>
 const save=async()=>{
  if(!name.trim())return
  setSaving(true)
  try{
   const created=await onCreate({name:name.trim(),phone:phone.trim()||undefined,email:email.trim()||undefined})
   if(created){setName('');setPhone('');setEmail('');setOpen(false)}
  }finally{setSaving(false)}
 }
 return <div className="inline-form"><input maxLength={120} value={name} onChange={e=>setName(e.target.value)} placeholder="Full name" aria-label="Customer name" required/><input maxLength={30} type="tel" value={phone} onChange={e=>setPhone(e.target.value)} placeholder="Phone (optional)" aria-label="Customer phone"/><input maxLength={254} type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="Email (optional)" aria-label="Customer email"/><button className="primary" onClick={()=>void save()} disabled={saving||!name.trim()}>{saving?'Saving…':'Save'}</button><button className="icon-button" onClick={()=>setOpen(false)} disabled={saving} aria-label="Cancel customer creation">×</button></div>
}

export default function App(){
 return <AuthGate><PosApp/></AuthGate>
}
