import { useEffect, useRef, useState } from "react";
import { Images, Plus, X } from "lucide-react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { confirmWrite } from "../utils/writeConfirm";
import {
  asImage, describeTags, emptyTags, message, photoAccept, readReference,
  tagKeys, tagNames, tagOptions, useGalleryApi,
  type GalleryPage, type Photo, type Tags,
} from "../utils/fishGallery";

export const selector = "h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm";
export function TagFields({ values, change, filter = false, disabled = false, counts }:{
  values:Partial<Tags>; change:(tags:Partial<Tags>)=>void; filter?:boolean; disabled?:boolean;
  counts?:GalleryPage["counts"];
}) {
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
    {tagKeys.map(key=><label key={key} className="grid min-w-0 gap-1 text-xs text-muted-foreground">
      {(filter ? "筛选" : "") + tagNames[key]}
      <select className={selector + " text-foreground"} disabled={disabled} value={values[key]||""}
        onChange={e=>{
          const next = {...values,[key]:e.target.value};
          if (!e.target.value) delete next[key];
          change(next);
        }}>
        {filter && <option value="">全部</option>}
        {Object.entries(tagOptions[key]).map(([value,name])=><option key={value} value={value}>
          {name}{counts ? " ("+(counts[key]?.[value]||0)+")" : ""}
        </option>)}
      </select>
    </label>)}
  </div>;
}

type Pending = { frame:string; requestId:string; error?:string };
export function FishGallery({ speciesId, name, close, readOnly=false }:{
  speciesId:string; name:string; close:()=>void; readOnly?:boolean;
}) {
  const api = useGalleryApi(close);
  const [result,setResult] = useState<GalleryPage|null>(null);
  const [busy,setBusy] = useState("");
  const [info,setInfo] = useState("");
  const [error,setError] = useState("");
  const [page,setPage] = useState(0);
  const [filter,setFilter] = useState<Partial<Tags>>({});
  const [pending,setPending] = useState<Pending[]>([]);
  const [editing,setEditing] = useState<Photo|null>(null);
  const [tags,setTags] = useState<Tags>(emptyTags);
  const upload = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const form = useRef<HTMLDivElement>(null);
  const composing = !!editing || !!pending.length;
  useEffect(()=>{
    void load(0,{});
    return ()=>{ generation.current++; };
  },[speciesId]);

  async function load(next=page,selected=filter) {
    const id = ++generation.current;
    setBusy("读取图库…");
    try {
      const response = await api.post<GalleryPage>({action:"list",speciesId,page:next,filter:selected,includeImages:true});
      if (generation.current!==id) return;
      if (next>0 && !response.items.length) return await load(next-1,selected);
      setResult(response);
      setFilter(selected);
      setPage(next);
    } catch(e) {
      if (generation.current===id && api.valid()) setError(message(e));
    } finally { if (generation.current===id) setBusy(""); }
  }

  function clear() {
    setPending([]); setEditing(null); setTags(emptyTags);
  }
  function dismiss() {
    if (busy && busy!=="读取图库…") return;
    if (!composing || confirmWrite("放弃未保存的图片和标签？")) close();
  }
  async function prepare(files:File[]) {
    if (!files.length || busy) return;
    setError(""); setInfo("");
    if (files.length>12) return setError("每批最多选 12 张，同一标签可以分批添加。");
    setBusy("准备照片…");
    const accepted:Pending[] = [];
    const rejected:string[] = [];
    for (const [i,file] of files.entries()) {
      if (!api.valid()) return;
      try {
        const frame = await readReference(file);
        if (accepted.some(item=>item.frame===frame)) throw Error("与本批照片重复");
        accepted.push({ frame,requestId:crypto.randomUUID() });
      } catch(e) { rejected.push("第 "+(i+1)+" 张"+message(e)); }
    }
    if (!api.valid()) return;
    setPending(accepted); setTags(emptyTags);
    setError(rejected.join("。")); setBusy("");
  }
  async function save() {
    if (busy || !result || !composing) return;
    const label = result.species.name;
    if (!confirmWrite(editing ? "保存图片标签？" : "将这 "+pending.length+" 张加入「"+label+"」图库？",
      "请核实品种和图片使用权限。"+describeTags(tags))) return;
    const ids = { speciesId,binding:result.species.binding };
    setError(""); setInfo("");
    try {
      if (editing) {
        setBusy("保存标签…");
        await api.post({action:"edit",...ids,photoId:editing.photoId,revision:editing.revision,tags,requestId:crypto.randomUUID()});
        clear(); setInfo("标签已更新");
        await load();
      } else {
        const failed:Pending[] = [];
        for (const [i,item] of pending.entries()) {
          if (!api.valid()) return;
          setBusy("建立索引 "+(i+1)+" / "+pending.length);
          try {
            await api.post({action:"add",...ids,file:item.frame,tags,requestId:item.requestId});
          } catch(e) { failed.push({...item,error:message(e)}); }
        }
        if (!api.valid()) return;
        setPending(failed);
        const count = pending.length-failed.length;
        if (count) setInfo("已加入 "+count+" 张，查图时立即生效");
        if (failed.length) setError("有 "+failed.length+" 张未加入，请检查下方提示。");
        if (!failed.length) setTags(emptyTags);
        await load(0,{});
      }
    } catch(e) {
      if (api.valid()) { setError(message(e)); setBusy(""); }
    }
  }
  async function remove(photo:Photo) {
    if (busy || !result || photo.primary || !confirmWrite("移除这张补图？","移除后不再用于查图，品种主图和商品图片不变。")) return;
    setBusy("移除图片…"); setError(""); setInfo("");
    try {
      await api.post({action:"remove",speciesId,binding:result.species.binding,photoId:photo.photoId,
        revision:photo.revision,requestId:crypto.randomUUID()});
      setInfo("已从图库移除");
      await load();
    } catch(e) { if (api.valid()) { setError(message(e)); setBusy(""); } }
  }

  return <Dialog open onOpenChange={next=>{ if (!next) dismiss(); }}>
    <DialogContent aria-describedby={undefined} className="max-h-[90dvh] gap-4 overflow-y-auto sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-6"><Images className="size-5" aria-hidden />
          {result?.species.name || name} · 识鱼图库</DialogTitle>
        <p className="break-words text-left text-sm text-muted-foreground">
          {result?.species.scientific} {result && "　共 "+result.unfiltered+" 张"}
        </p>
      </DialogHeader>
      {error && <div role="alert" className="break-words text-sm text-destructive">{error}</div>}
      {(busy || info) && <div role="status" className="text-sm text-primary">{busy || info}</div>}
      {!busy && !composing && <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="outline" size="sm" onClick={()=>{setError("");setInfo("");void load();}}>刷新图库</Button>
        {!readOnly && result && <>
          <input type="file" ref={upload} hidden multiple aria-label="选择图库补图" accept={photoAccept}
            onChange={e=>{ const files=Array.from(e.target.files||[]); e.target.value=""; void prepare(files); }} />
          <Button onClick={()=>upload.current?.click()}><Plus aria-hidden />添加实拍图</Button>
        </>}
      </div>}
      {result && !composing && <TagFields filter values={filter} disabled={!!busy} counts={result.counts}
        change={v=>{setInfo("");setError("");void load(0,v);}}/>}
      {composing && <div ref={form} className="grid gap-3 rounded-lg border p-3">
        <div className="text-sm font-medium">{editing ? "编辑这张图的标签" : "为本批 "+pending.length+" 张照片标注相同特征"}</div>
        {editing ? <img src={asImage(editing.frame)} className="mx-auto max-h-48 rounded" alt="正在编辑的参考图" />
          : <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{pending.map((item,i)=>
            <div key={item.requestId} className="relative">
              <img src={asImage(item.frame)} className="aspect-[4/3] w-full rounded bg-muted object-contain" alt={"待添加第 "+(i+1)+" 张"}/>
              <Button size="icon" variant="secondary" className="absolute right-1 top-1 size-8" disabled={!!busy}
                aria-label={"取消添加第 "+(i+1)+" 张"} onClick={()=>setPending(pending.filter(p=>p!==item))}><X aria-hidden /></Button>
              {item.error && <p className="text-xs text-destructive">{item.error}</p>}
            </div>)}</div>}
        <TagFields values={tags} change={v=>setTags(v as Tags)} disabled={!!busy}/>
        <p className="text-xs leading-5 text-muted-foreground">不确定的标签留空。优先选完整侧身照，同一阶段可存多张。仅供内部查图，不替换商品主图。</p>
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={!!busy} onClick={()=>{clear();setError("");}}>取消</Button>
          <Button disabled={!!busy} onClick={()=>void save()}>{editing ? "保存标签" : "加入图库"}</Button>
        </div>
      </div>}
      {result && !composing && <>
        {!result.items.length && <p className="py-6 text-center text-sm text-muted-foreground">
          {result.unfiltered ? "暂无符合这些标签的图片，试试放宽筛选。" : "暂时没有本地对照图。"+(readOnly ? "" : "可以添加已确认品种的实拍图。")}
        </p>}
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {result.items.map((p,i)=><div key={p.photoId} className="min-w-0">
            <div className="relative">
              <img className="aspect-[4/3] w-full rounded-md bg-muted object-contain" src={asImage(p.frame)} alt={name+"参考图 "+(i+1)}/>
              {p.primary && <span className="absolute left-1 top-1 rounded bg-black/70 px-2 py-1 text-xs text-white">品种主图</span>}
            </div>
            <p className="mt-1 text-xs leading-5">{describeTags(p.tags)}</p>
            {p.traits && <p className="mb-1 text-xs leading-5 text-muted-foreground">主图特征　{p.traits}</p>}
            {!readOnly && <div className="flex flex-wrap gap-1">
              <Button size="sm" variant="outline" disabled={!!busy} onClick={()=>{
                setEditing(p);setTags(p.tags);setError("");setInfo("");
                requestAnimationFrame(()=>form.current?.scrollIntoView({block:"nearest"}));
              }}>改标签</Button>
              {!p.primary && <Button size="sm" variant="ghost" className="px-2 text-destructive" disabled={!!busy}
                onClick={()=>void remove(p)}>移除</Button>}
            </div>}
          </div>)}
        </div>
        {result.total>result.pageSize && <div className="flex items-center justify-center gap-3 text-sm">
          <Button size="sm" variant="outline" disabled={!!busy || !page} onClick={()=>void load(page-1)}>上一页</Button>
          {page+1} / {Math.ceil(result.total/result.pageSize)}
          <Button size="sm" variant="outline" disabled={!!busy || (page+1)*result.pageSize>=result.total}
            onClick={()=>void load(page+1)}>下一页</Button>
        </div>}
      </>}
    </DialogContent>
  </Dialog>;
}
