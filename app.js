const API = 'https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU';
const YEARS = 3;
const TIERS = [
  {name:'特價',color:'#27766b'}, {name:'便宜價',color:'#4f9682'},
  {name:'合理價（下緣）',color:'#9aaa72'}, {name:'合理價（上緣）',color:'#d5a64a'},
  {name:'昂貴價',color:'#e17b43'}, {name:'瘋狂價',color:'#bd493e'}
];
const $ = id => document.getElementById(id);
let model = null;

const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function fetchJson(url, attempts=3){
  let lastError;
  for(let attempt=1;attempt<=attempts;attempt++){
    try{
      const response=await fetch(url,{cache:'no-store'});
      if(!response.ok) throw new Error('HTTP '+response.status);
      return await response.json();
    }catch(error){
      lastError=error;
      if(attempt<attempts) await pause(500*attempt);
    }
  }
  throw lastError;
}

function ymd(date){return `${date.getFullYear()}${String(date.getMonth()+1).padStart(2,'0')}01`}
function monthsBack(count){const now=new Date();return Array.from({length:count},(_,i)=>new Date(now.getFullYear(),now.getMonth()-i,1))}
function number(value){const n=Number(String(value??'').replace(/,/g,''));return Number.isFinite(n)?n:null}
function rocDate(value){const parts=String(value).match(/\d+/g)?.map(Number)||[];return parts.length===3?(parts[0]+1911)+'-'+String(parts[1]).padStart(2,'0')+'-'+String(parts[2]).padStart(2,'0'):String(value)}

async function fetchMonth(code,date){
  const url=`${API}?date=${ymd(date)}&stockNo=${encodeURIComponent(code)}&response=json`;
  const json=await fetchJson(url); if(json.stat && json.stat!=='OK') return [];
  const fields=json.fields||[]; const idx=(words)=>fields.findIndex(f=>words.some(w=>f.includes(w)));
  const di=idx(['日期']), yi=idx(['殖利率']), pi=idx(['本益比']), bi=idx(['股價淨值比']), fi=idx(['財報年/季']);
  return (json.data||[]).map(row=>({date:rocDate(row[di]),yield:number(row[yi]),pe:number(row[pi]),pb:number(row[bi]),fiscalPeriod:fi>=0?row[fi]:''})).filter(x=>x.date&&x.pe&&x.pe>0);
}
async function fetchPriceMonth(code,date){
  const url=`https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ymd(date)}&stockNo=${encodeURIComponent(code)}&response=json`;
  const json=await fetchJson(url); if(json.stat && json.stat!=='OK') return [];
  const fields=json.fields||[], di=fields.findIndex(f=>f.includes('日期')), ci=fields.findIndex(f=>f.includes('收盤價'));
  return (json.data||[]).map(row=>({date:rocDate(row[di]),price:number(row[ci])})).filter(x=>x.date&&x.price);
}
async function fetchQuarterlyEps(code){
  const startYear=new Date().getFullYear()-3;
  const url='https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockFinancialStatements&data_id='+encodeURIComponent(code)+'&start_date='+startYear+'-01-01';
  const json=await fetchJson(url);
  return (json.data||[]).filter(x=>x.type==='EPS'&&number(x.value)!=null).map(x=>({date:x.date,eps:number(x.value)})).sort((a,b)=>a.date.localeCompare(b.date)).slice(-12);
}
function quarterLabel(date){const d=new Date(date),quarter=Math.floor(d.getUTCMonth()/3)+1;return (d.getUTCFullYear()-1911)+'Q'+quarter}

async function fetchFinMindHistory(code){
  const start=new Date();start.setFullYear(start.getFullYear()-YEARS);
  const startDate=start.toISOString().slice(0,10),base='https://api.finmindtrade.com/api/v4/data?data_id='+encodeURIComponent(code)+'&start_date='+startDate+'&dataset=';
  $('status').textContent='正在取得上櫃股票歷史資料…';
  const [perJson,priceJson]=await Promise.all([fetchJson(base+'TaiwanStockPER'),fetchJson(base+'TaiwanStockPrice')]);
  const priceByDate=new Map((priceJson.data||[]).map(x=>[x.date,number(x.close)]));
  return (perJson.data||[]).map(x=>({date:x.date,pe:number(x.PER),pb:number(x.PBR),yield:number(x.dividend_yield),price:priceByDate.get(x.date)||null,fiscalPeriod:''})).filter(x=>x.date&&x.pe&&x.pe>0&&x.price).sort((a,b)=>a.date.localeCompare(b.date));
}
async function fetchHistory(code){
  const dates=monthsBack(YEARS*12+1), chunks=[];
  const probe=await fetchMonth(code,dates[0]).catch(()=>[]);
  if(!probe.length) return fetchFinMindHistory(code);
  chunks.push(...probe);
  for(let i=1;i<dates.length;i+=4){
    $('status').textContent='正在取得歷史本益比… '+Math.min(i+4,dates.length)+'/'+dates.length+' 個月';
    const settled=await Promise.allSettled(dates.slice(i,i+4).map(d=>fetchMonth(code,d)));
    settled.forEach(result=>{if(result.status==='fulfilled') chunks.push(...result.value)});
    if(i+4<dates.length) await pause(180);
  }
  const base=[...new Map(chunks.map(x=>[x.date,x])).values()].sort((a,b)=>a.date.localeCompare(b.date));
  if(!base.length) return [];
  const periodLast=new Map();
  base.filter(x=>x.fiscalPeriod).forEach(x=>periodLast.set(x.fiscalPeriod,x.date));
  const monthDates=[...new Set([...periodLast.values()].map(x=>new Date(x)))];
  const quotes=[];
  for(let i=0;i<monthDates.length;i++){
    $('status').textContent='正在整理 EPS 歷史… '+(i+1)+'/'+monthDates.length+' 個財報期';
    quotes.push(...await fetchPriceMonth(code,monthDates[i]).catch(()=>[]));
    if(i+1<monthDates.length) await pause(250);
  }
  const priceByDate=new Map(quotes.map(x=>[x.date,x.price])), periodEps=new Map();
  base.forEach(x=>{const price=priceByDate.get(x.date);if(price&&x.fiscalPeriod)periodEps.set(x.fiscalPeriod,price/x.pe)});
  return base.map(x=>({...x,price:periodEps.has(x.fiscalPeriod)?x.pe*periodEps.get(x.fiscalPeriod):null}));
}
function compute(history){
  const valid=history.filter(x=>x.pe>0); if(!valid.length) throw new Error('找不到有效本益比資料');
  const pes=valid.map(x=>x.pe), low=Math.min(...pes), high=Math.max(...pes), step=(high-low)/5;
  const lowRow=valid.find(x=>x.pe===low),highRow=valid.find(x=>x.pe===high);
  return {history:valid,low,high,lowDate:lowRow?.date,highDate:highRow?.date,multiples:Array.from({length:6},(_,i)=>low+step*i)};
}
function inferReference(history){
  const latest=history.at(-1); return {latest,eps:null,price:null};
}
async function fetchLatestPrice(code, date){
  const d=new Date(date); const url=`https://www.twse.com.tw/rwd/zh/afterTrading/STOCK_DAY?date=${ymd(d)}&stockNo=${encodeURIComponent(code)}&response=json`;
  const res=await fetch(url); const json=await res.json(); const fields=json.fields||[];
  const di=fields.findIndex(f=>f.includes('日期')), ci=fields.findIndex(f=>f.includes('收盤價'));
  const rows=(json.data||[]).map(r=>({date:rocDate(r[di]),price:number(r[ci])})).filter(x=>x.price);
  return rows.at(-1)||null;
}
function fmt(n,d=2){return n==null?'—':n.toLocaleString('zh-TW',{minimumFractionDigits:d,maximumFractionDigits:d})}
function prices(){const eps=number($('custom-eps').value)||model.referenceEps;return model.multiples.map(pe=>pe*eps)}
function valuationText(pe,m){if(pe<=m[1])return '位於便宜區間';if(pe<=m[3])return '位於合理區間';if(pe<=m[4])return '位於偏高區間';return '位於歷史高檔區間'}

function renderTable(){
  const vals=prices(), current=model.latestPrice;
  $('valuation-table').innerHTML=TIERS.map((t,i)=>{const gap=(vals[i]/current-1)*100;return `<tr><td><span class="tier"><i style="background:${t.color}"></i>${t.name}</span></td><td>${fmt(model.multiples[i])} 倍</td><td><strong>${fmt(vals[i],1)} 元</strong></td><td class="${gap>=0?'up':'down'}">${gap>=0?'+':''}${fmt(gap,1)}%</td></tr>`}).join('');
  const eps=number($('custom-eps').value)||model.referenceEps;$('formula-note').textContent=`價格 = ${fmt(eps)} EPS × 本益比`;
}
function drawChart(hoverIndex=null){
  const canvas=$('river-chart'), rect=canvas.getBoundingClientRect(), dpr=devicePixelRatio||1;canvas.width=rect.width*dpr;canvas.height=rect.height*dpr;
  const c=canvas.getContext('2d');c.scale(dpr,dpr);const W=rect.width,H=rect.height,p={l:55,r:18,t:18,b:58};
  const vals=prices(), series=model.history.filter(x=>x.price).map(x=>({date:x.date,price:x.price}));
  const all=[...series.map(x=>x.price),...vals],min=Math.max(0,Math.min(...all)*.85),max=Math.max(...all)*1.1;
  const x=i=>p.l+i/(Math.max(1,series.length-1))*(W-p.l-p.r), y=v=>p.t+(max-v)/(max-min)*(H-p.t-p.b);
  c.font='11px sans-serif';c.fillStyle='#71807c';c.strokeStyle='#e2ded4';c.lineWidth=1;
  for(let i=0;i<=4;i++){const v=min+(max-min)*i/4,yy=y(v);c.beginPath();c.moveTo(p.l,yy);c.lineTo(W-p.r,yy);c.stroke();c.fillText(fmt(v,0),4,yy+4)}
  vals.forEach((v,i)=>{c.strokeStyle=TIERS[i].color;c.globalAlpha=.68;c.setLineDash([5,5]);c.beginPath();c.moveTo(p.l,y(v));c.lineTo(W-p.r,y(v));c.stroke();c.setLineDash([]);c.fillStyle=TIERS[i].color;c.fillText(TIERS[i].name.replace(/價|（.*）/g,''),W-p.r-42,y(v)-5)});c.globalAlpha=1;
  c.strokeStyle='#172b28';c.lineWidth=2.3;c.beginPath();series.forEach((d,i)=>i?c.lineTo(x(i),y(d.price)):c.moveTo(x(i),y(d.price)));c.stroke();
  if(series.length){
    const ticks=[];let lastQuarter='';
    series.forEach((item,i)=>{const d=new Date(item.date),key=d.getFullYear()+'-'+Math.floor(d.getMonth()/3);if(key!==lastQuarter){ticks.push(i);lastQuarter=key}});
    ticks.forEach(i=>{const xx=x(i);c.strokeStyle='#d9d5cb';c.lineWidth=.7;c.beginPath();c.moveTo(xx,p.t);c.lineTo(xx,H-p.b);c.stroke()});
    $('chart-axis').innerHTML=ticks.map(i=>{const left=(i/Math.max(1,series.length-1))*100;return '<span style="left:'+left+'%">'+series[i].date.slice(0,7)+'</span>'}).join('');
  }
  if(Number.isInteger(hoverIndex)&&series[hoverIndex]){
    const point=series[hoverIndex],xx=x(hoverIndex),yy=y(point.price);
    c.save();
    c.setLineDash([4,4]);c.strokeStyle='#0c6257';c.lineWidth=1;
    c.beginPath();c.moveTo(p.l,yy);c.lineTo(W-p.r,yy);c.stroke();
    c.beginPath();c.moveTo(xx,p.t);c.lineTo(xx,H-p.b);c.stroke();
    c.setLineDash([]);
    c.fillStyle='#0c6257';c.beginPath();c.arc(xx,yy,4,0,Math.PI*2);c.fill();
    const priceText=fmt(point.price,1);
    c.font='bold 11px sans-serif';
    const badgeWidth=Math.max(48,c.measureText(priceText).width+12),badgeY=Math.max(p.t,Math.min(yy-11,H-p.b-22));
    c.fillStyle='#0c6257';c.fillRect(1,badgeY,badgeWidth,22);
    c.fillStyle='#fff';c.fillText(priceText,7,badgeY+15);
    const lines=[point.date,'股價 '+fmt(point.price,1)+' 元'];
    c.font='12px sans-serif';
    const boxWidth=Math.max(...lines.map(line=>c.measureText(line).width))+22,boxHeight=48;
    let boxX=xx+12;if(boxX+boxWidth>W-p.r)boxX=xx-boxWidth-12;
    let boxY=yy-boxHeight-12;if(boxY<p.t)boxY=yy+12;
    c.fillStyle='rgba(21,40,38,.94)';c.fillRect(boxX,boxY,boxWidth,boxHeight);
    c.fillStyle='#fff';c.fillText(lines[0],boxX+11,boxY+18);c.fillText(lines[1],boxX+11,boxY+37);
    c.restore();
  }
}
function renderEpsHistory(){
  $('eps-history-body').innerHTML=model.epsHistory.map((x,i,all)=>{
    const previous=i?all[i-1].eps:null, yearAgo=i>=4?all[i-4].eps:null;
    const qoq=previous?((x.eps/previous)-1)*100:null, yoy=yearAgo?((x.eps/yearAgo)-1)*100:null;
    const change=value=>value==null?'—':(value>=0?'+':'')+fmt(value,1)+'%';
    return '<tr><td>'+quarterLabel(x.date)+'</td><td><strong>'+fmt(x.eps)+' 元</strong></td><td>'+change(qoq)+'</td><td>'+change(yoy)+'</td></tr>';
  }).reverse().join('');
}
function render(){
  $('results').hidden=false;$('latest-price').textContent=`${fmt(model.latestPrice,1)} 元`;$('latest-date').textContent=model.latestDate;
  $('reference-eps').textContent=`${fmt(model.referenceEps)} 元`;$('latest-pe').textContent=`${fmt(model.latestPe)} 倍`;
  $('valuation-position').textContent=valuationText(model.latestPe,model.multiples);$('sample-count').textContent=`${model.history.length} 日`;
  $('company-title').textContent=`${model.code} 本益比河流圖`;
  $('method-copy').textContent=`採用 ${model.history[0].date} 至 ${model.history.at(-1).date} 的有效本益比資料；最低 ${fmt(model.low)} 倍（${model.lowDate}）、最高 ${fmt(model.high)} 倍（${model.highDate}），兩者差距五等分。特價與瘋狂價直接採期間極值，可能受短期極端行情影響。近四季 EPS 由最新收盤價 ÷ 參考本益比回推。`;
  renderTable();renderEpsHistory();drawChart();
}
async function analyze(){
  const code=$('stock-code').value.trim();if(!/^\d{4,6}$/.test(code)){showError('請輸入 4 至 6 位數字股票代碼。');return}
  const button=$('analyze-button');button.disabled=true;$('status').classList.remove('error');
  try{
    const [history,epsHistory]=await Promise.all([fetchHistory(code),fetchQuarterlyEps(code)]);
    const calc=compute(history);const latestPeRow=calc.history.filter(x=>x.price).at(-1);
    if(!latestPeRow)throw new Error('找不到可與本益比配對的收盤價');const eps=latestPeRow.price/latestPeRow.pe;
    model={code,...calc,latestPe:latestPeRow.pe,latestPrice:latestPeRow.price,latestDate:latestPeRow.date,referenceEps:eps,epsHistory};
    $('custom-eps').value='';render();$('status').textContent='分析完成；資料截至 '+latestPeRow.date+'。';
  }catch(error){showError(`無法完成分析：${error.message}。可能是代碼非上市股票、公開介面暫時忙碌或瀏覽器限制跨網域存取。`)}finally{button.disabled=false}
}
function showError(message){$('status').textContent=message;$('status').classList.add('error')}
$('analyze-button').addEventListener('click',analyze);$('stock-code').addEventListener('keydown',e=>{if(e.key==='Enter')analyze()});
$('custom-eps').addEventListener('input',()=>{if(model){renderTable();drawChart()}});$('reset-eps').addEventListener('click',()=>{if(model){$('custom-eps').value='';renderTable();drawChart()}});
addEventListener('resize',()=>{if(model)drawChart()});
let chartFrame=null;
$('river-chart').addEventListener('mousemove',event=>{
  if(!model)return;
  const canvas=event.currentTarget,rect=canvas.getBoundingClientRect(),count=model.history.filter(x=>x.price).length;
  const ratio=Math.max(0,Math.min(1,(event.clientX-rect.left-55)/(rect.width-55-18)));
  const index=Math.round(ratio*Math.max(0,count-1));
  if(chartFrame)cancelAnimationFrame(chartFrame);
  chartFrame=requestAnimationFrame(()=>drawChart(index));
});
$('river-chart').addEventListener('mouseleave',()=>{
  if(chartFrame)cancelAnimationFrame(chartFrame);
  chartFrame=requestAnimationFrame(()=>drawChart());
});
