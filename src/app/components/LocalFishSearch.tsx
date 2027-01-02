import { useEffect, useRef, useState, type PointerEvent } from "react";
import { Crop as CropIcon, ImagePlus, LoaderCircle, Pause, Play, Search, Video, X } from "lucide-react";
import { Button } from "./ui/button";
import { FishGallery, selector, TagFields } from "./FishGallery";
import {
  asImage,describeTags,extractPhoto,message,photoAccept,useGalleryApi,
  type Crop,type Matches,type GallerySpecies,type Tags,
} from "../utils/fishGallery";

type Frame = { frame:string; at:string };
type Source = { url:string; clip:boolean };
type Point = {x:number;y:number};
const limit = (v:number)=>Math.min(1,Math.max(0,v));
const point = (e:PointerEvent<HTMLDivElement>) => {
  const box=e.currentTarget.getBoundingClientRect();
  return { x:limit((e.clientX-box.left)/box.width),y:limit((e.clientY-box.top)/box.height) };
};
function box(a:Point,b:Point):Crop {
  return {x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(a.x-b.x),height:Math.abs(a.y-b.y)};
}
const seconds = (n:number)=>n.toFixed(2)+" 秒";
const mediaClass = "block h-auto max-h-[39dvh] max-w-full select-none";

// This manual lookup never changes visual ranking or re-submits the query.
function NameLookup({open,onLostAccess}:{open:(species:GallerySpecies)=>void;onLostAccess:()=>void}) {
  const api=useGalleryApi(onLostAccess);
  const [query,setQuery]=useState("");
  const [result,setResult]=useState<{items:GallerySpecies[];total:number;pageSize:number}|null>(null);
  const [pending,setPending]=useState(false);
  const [page,setPage]=useState(0);
  const [error,setError]=useState("");
  async function find(n=0) {
    if (pending || !query.trim()) return;
    setPending(true);setError("");
    try {
      const next=await api.post<{items:GallerySpecies[];total:number;pageSize:number}>({action:"find",query:query.trim(),page:n});
      setResult(next);setPage(n);
    } catch(e) { if (api.valid()) setError(message(e)); }
    finally {if (api.valid()) setPending(false);}
  }
  return <details className="rounded-lg border p-3 text-sm">
    <summary className="cursor-pointer font-medium">有怀疑的品种？按名称找图核对</summary>
    <div className="mt-3 flex gap-2">
      <input className={selector+" min-w-0 flex-1"} value={query} aria-label="查找参考品种"
        placeholder="中文名、俗名或学名" maxLength={60} disabled={pending}
        onKeyDown={e=>{if(e.key==="Enter" && !e.nativeEvent.isComposing) void find();}}
        onChange={e=>{setResult(null);setQuery(e.target.value);}}/>
      <Button disabled={pending||!query.trim()} variant="outline" onClick={()=>void find()}>查名称</Button>
    </div>
    {error && <p role="alert" className="mt-2 text-destructive">{error}</p>}
    {result && <div className="mt-2 grid gap-1">
      {!result.total && <p className="text-muted-foreground">品种库没有匹配的名称</p>}
      {result.items.map(item=><button key={item.id} className="rounded border-b py-2 text-left hover:bg-muted"
        onClick={()=>open(item)}>{item.name} {item.aliases.slice(0,2).join("、")}
        <span className="ml-2 text-xs italic text-muted-foreground">{item.scientific}</span></button>)}
      {result.total>result.pageSize && <div className="flex gap-2">
        <Button size="sm" variant="outline" disabled={pending||!page} onClick={()=>void find(page-1)}>上一页</Button>
        <Button size="sm" variant="outline" disabled={pending||(page+1)*result.pageSize>=result.total}
          onClick={()=>void find(page+1)}>下一页</Button>
      </div>}
    </div>}
  </details>;
}

export function LocalFishSearch({active,onLostAccess}:{active:boolean;onLostAccess:()=>void}) {
  const api=useGalleryApi(onLostAccess);
  const input=useRef<HTMLInputElement>(null);
  const movie=useRef<HTMLInputElement>(null);
  const photo=useRef<HTMLImageElement>(null);
  const video=useRef<HTMLVideoElement>(null);
  const start=useRef<{point:Point;id:number}|null>(null);
  const results=useRef<HTMLDivElement>(null);
  const [source,setSource]=useState<Source|null>(null);
  const [crop,setCrop]=useState<Crop|null>(null);
  const [ready,setReady]=useState(false);
  const [playing,setPlaying]=useState(false);
  const [duration,setDuration]=useState(0);
  const [time,setTime]=useState(0);
  const [frames,setFrames]=useState<Frame[]>([]);
  const [filter,setFilter]=useState<Partial<Tags>>({});
  const [family,setFamily]=useState("");
  const [families,setFamilies]=useState<string[]>([]);
  const [expanded,setExpanded]=useState(false);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [answer,setAnswer]=useState<Matches|null>(null);
  const [gallery,setGallery]=useState<GallerySpecies|null>(null);
  const [showMore,setShowMore]=useState(false);

  useEffect(()=>()=>{ if(source) URL.revokeObjectURL(source.url); },[source]);
  useEffect(()=>{ if(!active) { video.current?.pause(); setGallery(null); } },[active]);

  function choose(file?:File) {
    if (!file || busy) return;
    const clip=file.type.startsWith("video/") || /\.(mov|mp4|m4v|webm)$/i.test(file.name);
    if (!clip && !photoAccept.split(",").includes(file.type)) return setError("请选择 JPG、PNG、WebP 或浏览器可播放的视频");
    if (!clip && file.size>20*1024*1024) return setError("请使用 20 MB 以内的照片");
    setSource({url:URL.createObjectURL(file),clip}); setReady(false);
    setError("");setPlaying(false);setTime(0);setDuration(0);setCrop(null);
    setAnswer(null);start.current=null;
  }
  function clear() {
    setSource(null);setFrames([]);setCrop(null);setError("");setAnswer(null);setFilter({});
    setFamily("");setPlaying(false);setReady(false);setShowMore(false);setExpanded(false);
    start.current=null;
  }
  function atFrame():Frame {
    const media = source?.clip ? video.current : photo.current;
    if (!media || !ready) throw Error("请先选择清晰的画面");
    video.current?.pause();
    return {frame:extractPhoto(media,crop),at:source?.clip ? seconds(video.current!.currentTime) : "照片"};
  }
  function include() {
    try {
      const item=atFrame();
      if (frames.some(f=>f.frame===item.frame)) throw Error("这个画面已经选过了，请换一个角度");
      if (frames.length>=3) throw Error("同一条鱼最多选 3 张，请先移除一张");
      setFrames([...frames,item]);setError("");setAnswer(null);setCrop(null);
    } catch(e) { setError(message(e)); }
  }
  function seek(t:number) {
    const el=video.current;
    if (!el || !duration) return;
    el.pause(); setCrop(null);
    el.currentTime=Math.max(0,Math.min(duration-0.001,t));
    setTime(el.currentTime);
  }
  async function search() {
    if (busy) return;
    setBusy(true);setAnswer(null);setShowMore(false);setError("");
    try {
      const selection=frames.length ? frames : [atFrame()];
      const data=await api.post<Matches>({action:"match",files:selection.map(f=>f.frame),filter,includeImages:true,
        limit:12,...(family?{family}:{})});
      setAnswer(data);setFamilies(data.families);
      requestAnimationFrame(()=>results.current?.scrollIntoView({block:"start"}));
    } catch(e) { if (api.valid()) setError(message(e)); }
    finally { if (api.valid()) setBusy(false); }
  }
  const stopped=()=>{setReady(false);setError("当前浏览器无法读取这份影像。可换成 JPG 或 MP4，或者截图后查图。");};
  function begin(e:PointerEvent<HTMLDivElement>) {
    if (!ready || busy || !e.isPrimary || e.button!==0) return;
    video.current?.pause();
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current={point:point(e),id:e.pointerId};setCrop(null);setError("");
  }
  function draw(e:PointerEvent<HTMLDivElement>,end=false) {
    if (start.current?.id!==e.pointerId) return;
    const r=box(start.current.point,point(e));
    setCrop(r.width>.01 && r.height>.01?r:null);
    if (end) start.current=null;
  }
  const selected = !!Object.keys(filter).length || !!family;
  const title = frames.length ? "比对已选 "+frames.length+" 张" : crop?"比对选区":"比对当前画面";
  return <div className="h-full min-w-0 overflow-y-auto overscroll-contain rounded-xl border bg-card p-3 sm:p-5">
    <div className="mx-auto grid min-w-0 max-w-4xl gap-4">
      <div>
        <h3 className="text-base font-semibold">用海森图库找相似鱼</h3>
        <p className="mt-1 text-sm leading-6 text-muted-foreground">
          只把选中的画面发到管理系统，不保存查询图，不上传整段视频，不调用付费模型。
        </p>
      </div>
      <input hidden type="file" ref={input} accept={photoAccept} aria-label="本地查图照片"
        onChange={e=>{choose(e.target.files?.[0]);e.target.value="";}}/>
      <input hidden type="file" ref={movie} accept="video/*,.mov,.mp4" aria-label="本地查图视频"
        onChange={e=>{choose(e.target.files?.[0]);e.target.value="";}}/>
      <div className={source?"flex flex-wrap items-center gap-2":"flex flex-col items-center gap-4 rounded-xl border border-dashed bg-muted/30 px-3 py-9 sm:py-14"}>
        <div className="flex flex-wrap justify-center gap-2">
          <Button disabled={busy} onClick={()=>input.current?.click()} variant={source?"outline":"default"}>
            <ImagePlus aria-hidden />{source ? "换照片":"选择照片"}</Button>
          <Button disabled={busy} variant="outline" onClick={()=>movie.current?.click()}>
            <Video aria-hidden />{source ? "换视频":"选择视频"}</Button>
        </div>
        {source ? <Button disabled={busy} variant="ghost" className="sm:ml-auto" onClick={clear}>清空重选</Button>
          : <p className="text-center text-sm leading-6 text-muted-foreground">一次看一条鱼。优先选白光下的完整侧面，保留头、体纹和尾鳍。</p>}
      </div>
      {source && <>
        <div className="grid min-w-0 gap-3">
          <div className="flex min-w-0 justify-center overflow-hidden rounded-lg bg-slate-950">
            <div className="relative min-w-0 max-w-full">
              {source.clip ? <video key={source.url} ref={video} src={source.url} preload="auto" muted playsInline
                onLoadedMetadata={e=>{const d=e.currentTarget.duration;if (Number.isFinite(d))setDuration(d);}}
                onLoadedData={()=>setReady(true)} onSeeked={e=>{setReady(true);setTime(e.currentTarget.currentTime);}}
                onTimeUpdate={e=>setTime(e.currentTarget.currentTime)} onPlay={()=>{setPlaying(true);setCrop(null);}}
                onPause={()=>setPlaying(false)} onError={stopped} className={mediaClass}/>
                : <img key={source.url} ref={photo} src={source.url} alt="本次查图原片" draggable={false}
                  onLoad={()=>setReady(true)} onError={stopped} className={mediaClass}/>}
              <div className="absolute inset-0 touch-none cursor-crosshair overflow-hidden" data-testid="fish-crop"
                onPointerDown={begin} onPointerMove={e=>draw(e)} onPointerUp={e=>draw(e,true)}
                onPointerCancel={()=>{start.current=null;setCrop(null);}}>
                {crop && <div className="pointer-events-none absolute border-2 border-white bg-transparent shadow-[0_0_0_2000px_rgb(0_0_0/0.56)]"
                  style={{left:crop.x*100+"%",top:crop.y*100+"%",width:crop.width*100+"%",height:crop.height*100+"%"}}/>}
              </div>
            </div>
          </div>
          {source.clip && <div className="flex flex-wrap items-center gap-2">
            <Button disabled={!ready||busy} variant="outline" size="icon" aria-label={playing?"暂停视频":"播放视频"}
              onClick={()=>playing ? video.current?.pause() : void video.current?.play().catch(stopped)}>
              {playing ? <Pause aria-hidden/>:<Play aria-hidden/>}
            </Button>
            <input className="min-w-16 flex-1 accent-primary" type="range" step="0.01" min={0} max={duration||1} value={time}
              disabled={busy||!duration} aria-label="定位画面" onChange={e=>seek(Number(e.target.value))}/>
            <span className="text-xs tabular-nums">{seconds(time)} / {seconds(duration)}</span>
            <div className="flex gap-1">
              <Button variant="outline" size="sm" disabled={busy||!duration} onClick={()=>seek(time-.1)}>退 0.1 秒</Button>
              <Button variant="outline" size="sm" disabled={busy||!duration} onClick={()=>seek(time+.1)}>进 0.1 秒</Button>
            </div>
          </div>}
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
            <CropIcon className="size-4 shrink-0" aria-hidden />
            <span className="min-w-36 flex-1">{source.clip?"暂停后拖动框住一条鱼。":"拖动框住一条鱼，单鱼照可直接比对。"}
              选多张时请保持同一条鱼。</span>
            {crop && <Button variant="ghost" size="sm" disabled={busy} onClick={()=>setCrop(null)}>取消框选</Button>}
            <Button variant="outline" size="sm" disabled={busy||!ready||frames.length>=3} onClick={include}>加入对比（{frames.length}/3）</Button>
          </div>
        </div>
        {!!frames.length && <div>
          <div className="flex flex-wrap gap-3">
            {frames.map((f,i)=><div className="relative w-20 text-xs" key={i}>
              <img className="h-16 w-full rounded-md bg-muted object-contain" alt={"已选画面 "+(i+1)} src={asImage(f.frame)}/>
              <span>{f.at}</span><button className="absolute -right-1 -top-1 grid size-7 place-items-center rounded-full bg-black/75 text-white"
                disabled={busy} aria-label={"移除画面 "+(i+1)} onClick={()=>{setFrames(frames.filter((_,j)=>j!==i));setAnswer(null);}}>
                <X aria-hidden className="size-4"/></button>
            </div>)}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">只比对上方已选的画面。查看下一条鱼前请先移除这些画面。</p>
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button disabled={busy} variant="ghost" size="sm" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
            {expanded?"收起筛选":selected?"已限定参考图":"筛选参考图"}</Button>
          <Button disabled={busy||(!ready&&!frames.length)} onClick={()=>void search()}>
            {busy ? <LoaderCircle className="animate-spin motion-reduce:animate-none" aria-hidden/>:<Search aria-hidden/>}
            {busy?"本地比对中…":title}
          </Button>
        </div>
        {expanded && <div className="grid gap-2 rounded-md border p-3">
          <p className="text-xs leading-5 text-muted-foreground">只查已标注且符合全部条件的参考图。拿不准时保留“全部”，以免漏掉未标注的图片。</p>
          {!!families.length && <label className="text-xs text-muted-foreground">品种小类
            <select disabled={busy} className={selector+" mt-1 text-foreground"} value={family}
              onChange={e=>{setFamily(e.target.value);setAnswer(null);}}>
              <option value="">全部</option>{families.map(f=><option key={f} value={f}>{f}</option>)}
            </select>
          </label>}
          <TagFields filter disabled={busy} values={filter} change={v=>{setFilter(v);setAnswer(null);}}/>
          {selected && <Button variant="outline" size="sm" disabled={busy}
            onClick={()=>{setFilter({});setFamily("");setAnswer(null);}}>清除筛选</Button>}
        </div>}
      </>}
      {error && <p role="alert" className="break-words text-sm text-destructive">{error}</p>}
      {answer && <div ref={results} className="grid min-w-0 scroll-mt-2 gap-3 border-t pt-4">
        <div role="status">
          <h4 className="font-medium">{!answer.items.length ? "没有符合条件的对照图" : answer.reviewFirst ?
            "优先核对　"+(answer.items[0].species.aliases[0] || answer.items[0].species.name) : "相似候选，暂不定种"}</h4>
          {answer.reviewFirst && <p className="mt-1 text-sm">原始和校正后的排序一致，首选领先明显。请再对照可见特征确认。</p>}
          <p className="mt-1 text-sm text-muted-foreground">{answer.items.length ?
            "已比对 "+answer.compared+" 张参考图，覆盖 "+answer.speciesCount+" 个品种。下方标签只描述参考图。"
            : selected ? "请放宽筛选后重新比对。":"请在物种管理中补充已确认品种的照片。"}</p>
          {answer.frameCount>1 && <p className="mt-1 text-xs text-muted-foreground">入选次数表示这个品种在几张画面的前六名中出现。</p>}
        </div>
        <div className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3">
          {answer.items.slice(0,showMore?12:6).map(({species,frame,tags,weak,support,traits},i)=>
            <button key={species.id} type="button" className="min-w-0 self-start rounded-lg text-left focus-visible:ring-2"
              aria-label={"查看图库 "+species.name} onClick={()=>setGallery(species)}>
              {frame ? <img src={asImage(frame)} alt={species.name+"参考图"} className="aspect-[4/3] w-full rounded-lg bg-muted object-contain"/>
                : <div className="grid aspect-[4/3] place-items-center rounded-lg bg-muted text-xs">参考图暂缺</div>}
              <div className="mt-2 break-words text-sm font-semibold">{i+1}. {species.aliases[0] || species.name}</div>
              {species.name!==species.aliases[0] && species.aliases.length>0 && <span className="break-words text-xs">{species.name}</span>}
              <div className="break-words text-xs italic leading-5 text-muted-foreground">{species.scientific||species.family}</div>
              <div className="break-words text-xs leading-5 text-muted-foreground">{describeTags(tags)}</div>
              {traits && <div className="text-xs leading-5">参考图特征　{traits}</div>}
              {weak && <span className="text-xs text-amber-700">相似度低　</span>}
              {answer.frameCount>1 && <span className="text-xs">入选 {support}/{answer.frameCount} 张</span>}
              <div className="mt-1 text-xs text-primary">查看同种照片</div>
            </button>)}
        </div>
        {answer.items.length>6 && <Button variant="outline" onClick={()=>setShowMore(!showMore)}>{showMore?"收起更多候选":"查看更多候选"}</Button>}
        {!!answer.items.length && <p className="text-xs leading-5 text-muted-foreground">先对照尾鳍、眼带和身体条纹的位置。关键部位被遮挡时，换一个角度再查，先别定种。</p>}
      </div>}
      <NameLookup open={setGallery} onLostAccess={onLostAccess}/>
    </div>
    {gallery && <FishGallery readOnly speciesId={gallery.id} name={gallery.name} close={()=>setGallery(null)}/>}
  </div>;
}
