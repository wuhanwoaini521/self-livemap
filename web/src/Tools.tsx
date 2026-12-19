import {useState, useSyncExternalStore} from "react";
import {snapshot, subscribe} from "./usage";
import type {LocationRef} from "./types";

export type Quotes = Record<string,string>;

export function rentLabel(value: string | undefined, budget: string) {
  if (!value) return null;
  const delta = Number(value) - Number(budget);
  return <small className="rent-label" data-over={!!budget && delta > 0}>
    自填月租 {value} 元{budget && (delta > 0 ? " · 超预算 " + delta + " 元" : " · 预算内")}
  </small>;
}

function Amount({label, value, change}: {label:string; value:string; change:(n:string)=>void}) {
  return <label>{label}<input inputMode="numeric" placeholder="未填写" value={value}
    onChange={e => { if (/^([1-9]\d{0,6})?$/.test(e.target.value)) change(e.target.value); }} /></label>;
}

export function Budget({homes, quotes, setQuotes, budget, setBudget, eligible, select}: {
  homes: LocationRef[]; quotes: Quotes; setQuotes: (q: Quotes)=>void;
  budget:string; setBudget:(n:string)=>void; eligible:string[]; select:(id:string)=>void;
}) {
  const [pasted,setPasted] = useState("");
  const [notice,setNotice] = useState("");
  function importQuotes() {
    const next = new Map<string,string>();
    for (const line of pasted.trim().split(/\r?\n/)) {
      const parts = line.split(/[，,\t]/).map(part => part.trim());
      const matches = homes.filter(h => h.label === parts[0]);
      if (parts.length !== 2 || matches.length !== 1 || !/^[1-9]\d{0,6}$/.test(parts[1]) || next.has(matches[0].id)) {
        setNotice("未导入。请逐行核对小区全名和正整数月租，重名或重复报价请手动填写。");
        return;
      }
      next.set(matches[0].id,parts[1]);
    }
    setQuotes({...quotes,...Object.fromEntries(next)});
    setPasted("");
    setNotice("已更新 " + next.size + " 个报价。");
  }
  const candidates = homes.filter(h => eligible.includes(h.id));
  const affordable = candidates.filter(h => quotes[h.id] && Number(quotes[h.id]) <= Number(budget))
    .sort((a,b) => Number(quotes[a.id]) - Number(quotes[b.id]));
  return <details className="quick-input decision tool-panel tool-card">
    <summary>租金预算{budget && " · " + affordable.length + " 个预算内"}</summary>
    <p>按你找到的房源报价比较，仅本次有效。每个小区填一套同口径月租，不计入地图评分。</p>
    <Amount label="月租上限（元）" value={budget} change={setBudget}/>
    {budget && <div>
      <p>符合路线条件且预算内 {affordable.length} 个 · {candidates.filter(h => !quotes[h.id]).length} 个待询价</p>
      {affordable.map(h => <button key={h.id} onClick={()=>select(h.id)}>{h.label} · {quotes[h.id]} 元</button>)}
    </div>}
    <details>
      <summary>批量粘贴报价</summary>
      <textarea aria-label="小区报价" maxLength={4000} placeholder="每行填写 小区全名，月租（元）" value={pasted}
        onChange={e=>{setPasted(e.target.value); setNotice("");}} />
      <button disabled={!pasted.trim()} onClick={importQuotes}>按小区名更新报价</button>
      <p role="status">{notice}</p>
    </details>
    {homes.map(h => <Amount key={h.id} label={h.label} value={quotes[h.id] ?? ""}
      change={v=>setQuotes({...quotes,[h.id]:v})}/>)}
    <button onClick={()=>{setQuotes({}); setBudget(""); setPasted(""); setNotice("");}}>清空报价与预算</button>
  </details>;
}

export function Usage({onDemand, change}: {onDemand:boolean; change:(v:boolean)=>void}) {
  const counts = useSyncExternalStore(subscribe,snapshot);
  const kinds = ["search","route","ai"] as const;
  const [prices,setPrices] = useState({search:"",route:"",ai:""});
  const priced = kinds.every(k=>!counts[k] || prices[k] !== "");
  const estimate = kinds.reduce((sum,k)=>sum + counts[k]*Number(prices[k]),0);
  return <details className="tool-panel usage-explanation">
    <summary>本页用量 · 搜索 {counts.search} · 路线 {counts.route} · AI {counts.ai}</summary>
    <p>缓存与合并命中 · 搜索 {counts.savedSearch} · 路线 {counts.savedRoute} · 解读 {counts.savedAI}</p>
    <label><input type="checkbox" checked={onDemand} onChange={e=>change(e.target.checked)}/>下次仅手动查评分配套</label>
    <small>仍会查询工作地、住宅和明确要求的配套。刷新后计数清零，含失败尝试，不含底图，实际扣费以平台为准。</small>
    {kinds.map(k=><label key={k}>{{search:"搜索",route:"路线",ai:"AI"}[k]}均价（元/次）
      <input type="number" min="0" step="any" placeholder="未设置" value={prices[k]}
        onChange={e=>{if(e.target.validity.valid) setPrices({...prices,[k]:e.target.value});}}/></label>)}
    <p>{priced ? "本页估算约 " + estimate.toFixed(4) + " 元" : "填入已调用项目的平均单价后估算成本。"}</p>
  </details>;
}

// Explicit participant action only. No address, query or identifier leaves the browser.
export function Trial({picks}: {picks:number}) {
  const [start,setStart] = useState<number>();
  const [elapsed,setElapsed] = useState<number>();
  const [completed,setCompleted] = useState(false);
  function finish(done:boolean) {
    const seconds = Math.max(1,Math.ceil((performance.now()-start!)/1000));
    setCompleted(done && seconds <= 600);
    setElapsed(Math.min(seconds,600));
  }
  return <aside className="trial" aria-label="匿名试用计时">
    {elapsed != null ? <>
      <span>{completed ? "完成 · " + elapsed + " 秒" : "未完成"} · 本机记录</span>
      <button onClick={()=>{setStart(undefined);setElapsed(undefined);}}>清除</button>
    </> : start == null ? <button onClick={()=>setStart(performance.now())}>同意匿名计时 · 开始找两个小区</button> :
      <><button disabled={picks<2} onClick={()=>finish(true)}>完成对比（已选 {picks} 个）</button>
      <button onClick={()=>finish(false)}>未完成</button></>}
  </aside>;
}
